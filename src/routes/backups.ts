import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { AppError } from "../errors.ts";
import type { AppConfig } from "../config.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import { DockerApiError, type DockerClient } from "../docker/client.ts";
import type { RealtimeHub } from "../realtime/hub.ts";
import { assertSafeName, resolveSafePath } from "../files/sandbox.ts";
import { unzipSafe, zipPaths } from "../files/archive.ts";
import {
  parseServerProperties,
  readServerPropertiesFile,
} from "../bedrock/properties.ts";

const createSchema = z.object({ world: z.string().min(1).max(128).optional() })
  .strict();

function hook(
  result: { success: boolean; error?: { issues: { message: string }[] } },
  c: import("hono").Context,
) {
  if (!result.success) {
    const message = result.error?.issues.map((i) => i.message).join("; ") ??
      "Invalid request";
    return c.json({ error: message, code: "VALIDATION_ERROR" }, 400);
  }
}

export interface BackupInfo {
  id: string;
  fileName: string;
  worldName: string;
  size: number;
  createdAt: number;
}

function backupDirFor(config: AppConfig, serverId: string): string {
  return path.join(config.dataDir, "backups", serverId);
}

function parseBackupFileName(
  fileName: string,
  stat: { mtime: Date | null; size: number },
): BackupInfo | null {
  if (!fileName.endsWith(".zip")) return null;
  const base = fileName.slice(0, -4);
  const dash = base.indexOf("-");
  if (dash < 0) return null;
  const ts = Number(base.slice(0, dash));
  if (!Number.isFinite(ts)) return null;
  const world = base.slice(dash + 1);
  return {
    id: base,
    fileName,
    worldName: world,
    size: stat.size,
    createdAt: ts,
  };
}

export function createBackupRoutes(
  lifecycle: ServerLifecycleService,
  config: AppConfig,
  docker: DockerClient,
  hub: RealtimeHub,
) {
  async function resolveWorld(
    serverId: string,
    explicit?: string,
  ): Promise<string> {
    if (explicit) {
      // world names are directory names — no path separators
      if (
        explicit.includes("/") || explicit.includes("\\") ||
        explicit.includes("\0")
      ) {
        throw new AppError(400, "Invalid world name", "INVALID_NAME");
      }
      return explicit;
    }
    const serverDir = await lifecycle.getServerDir(serverId);
    const props = parseServerProperties(
      await readServerPropertiesFile(path.join(serverDir, "server.properties")),
    );
    return props["level-name"] || "Bedrock level";
  }

  return new Hono()
    .get("/:id/backups", async (c) => {
      const id = c.req.param("id");
      await lifecycle.getServer(id);
      const dir = backupDirFor(config, id);
      const backups: BackupInfo[] = [];
      try {
        for await (const entry of Deno.readDir(dir)) {
          if (!entry.isFile) continue;
          const stat = await Deno.stat(path.join(dir, entry.name)).catch(() =>
            null
          );
          if (!stat) continue;
          const parsed = parseBackupFileName(entry.name, {
            mtime: stat.mtime,
            size: stat.size,
          });
          if (parsed) backups.push(parsed);
        }
      } catch (err) {
        if (!(err instanceof Deno.errors.NotFound)) throw err;
      }
      backups.sort((a, b) => b.createdAt - a.createdAt);
      return c.json({ backups });
    })
    .post("/:id/backups", zValidator("json", createSchema, hook), async (c) => {
      const id = c.req.param("id");
      const serverDir = await lifecycle.getServerDir(id);
      const world = await resolveWorld(id, c.req.valid("json").world);
      const worldRel = path.posix.join("worlds", world);
      // verify the world exists inside the sandbox
      const worldAbs = await resolveSafePath(serverDir, worldRel);
      const stat = await Deno.stat(worldAbs).catch(() => null);
      if (!stat?.isDirectory) {
        throw new AppError(404, `World not found: ${world}`, "NOT_FOUND");
      }
      const safeWorld = world.replace(/[^\w.\- ]/g, "_");
      const ts = Date.now();
      const dir = backupDirFor(config, id);
      await Deno.mkdir(dir, { recursive: true });
      const fileName = `${ts}-${safeWorld}.zip`;
      const destZip = path.join(dir, fileName);
      await zipPaths(serverDir, [worldRel], destZip);
      const zipStat = await Deno.stat(destZip);
      const backup: BackupInfo = {
        id: `${ts}-${safeWorld}`,
        fileName,
        worldName: world,
        size: zipStat.size,
        createdAt: ts,
      };
      return c.json({ backup }, 201);
    })
    .post("/:id/backups/:backupId/restore", async (c) => {
      const id = c.req.param("id");
      const backupId = assertSafeName(c.req.param("backupId"));
      const serverDir = await lifecycle.getServerDir(id);
      const zipPath = path.join(backupDirFor(config, id), `${backupId}.zip`);
      const zipStat = await Deno.stat(zipPath).catch(() => null);
      if (!zipStat?.isFile) {
        throw new AppError(404, "Backup not found", "NOT_FOUND");
      }

      const result = await lifecycle.withServerLock(id, async () => {
        const server = await lifecycle.getServer(id);
        const containerId = server.container_id;
        let wasRunning = false;
        if (containerId) {
          try {
            const inspect = await docker.inspectContainer(containerId);
            wasRunning = inspect.State?.Running === true;
          } catch {
            wasRunning = false;
          }
        }
        const staging = path.join(
          config.dataDir,
          ".tmp",
          `restore-${crypto.randomUUID()}`,
        );
        let world = "";
        try {
          if (wasRunning && containerId) {
            await docker.stopContainer(containerId).catch((err) => {
              if (!(err instanceof DockerApiError && err.statusCode === 404)) {
                throw err;
              }
            });
          }
          await Deno.mkdir(staging, { recursive: true });
          await unzipSafe(zipPath, staging);

          // locate the extracted world directory (worlds/<world>)
          const stagingWorlds = path.join(staging, "worlds");
          const stagingWorldsStat = await Deno.stat(stagingWorlds).catch(() =>
            null
          );
          if (!stagingWorldsStat?.isDirectory) {
            throw new AppError(
              400,
              "Backup contains no world directory",
              "INVALID_BACKUP",
            );
          }
          let worldName = "";
          for await (const entry of Deno.readDir(stagingWorlds)) {
            if (entry.isDirectory) {
              worldName = entry.name;
              break;
            }
          }
          if (!worldName) {
            throw new AppError(
              400,
              "Backup contains no world directory",
              "INVALID_BACKUP",
            );
          }
          world = worldName;

          const targetWorld = await resolveSafePath(
            serverDir,
            path.posix.join("worlds", worldName),
          );
          const backupOld = path.join(
            config.dataDir,
            ".tmp",
            `old-world-${crypto.randomUUID()}`,
          );
          const exists = await Deno.stat(targetWorld).then(() => true).catch(
            () => false,
          );
          if (exists) await Deno.rename(targetWorld, backupOld);
          await Deno.mkdir(path.dirname(targetWorld), { recursive: true });
          try {
            await Deno.rename(path.join(stagingWorlds, worldName), targetWorld);
          } catch (err) {
            // restore the old world if the swap failed
            if (exists) {
              await Deno.rename(backupOld, targetWorld).catch(() => {});
            }
            throw err;
          }
          await Deno.remove(backupOld, { recursive: true }).catch(() => {});
        } finally {
          await Deno.remove(staging, { recursive: true }).catch(() => {});
          if (wasRunning && containerId) {
            await docker.startContainer(containerId).catch((err) => {
              if (!(err instanceof DockerApiError && err.statusCode === 404)) {
                throw err;
              }
            });
          }
        }
        return { world };
      });

      hub.emit({ type: "server:updated", serverId: id });
      return c.json({ ok: true, world: result.world });
    })
    .delete("/:id/backups/:backupId", async (c) => {
      const id = c.req.param("id");
      await lifecycle.getServer(id);
      const backupId = assertSafeName(c.req.param("backupId"));
      const zipPath = path.join(backupDirFor(config, id), `${backupId}.zip`);
      await Deno.remove(zipPath).catch((err) => {
        if (err instanceof Deno.errors.NotFound) {
          throw new AppError(404, "Backup not found", "NOT_FOUND");
        }
        throw err;
      });
      return c.json({ ok: true });
    });
}
