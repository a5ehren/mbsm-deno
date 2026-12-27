import path from "node:path";
import { AppError } from "../errors.ts";
import { assertSafeName, resolveSafePath } from "../files/sandbox.ts";
import {
  parseServerProperties,
  readServerPropertiesFile,
  updateServerProperties,
  writeServerPropertiesFile,
} from "./properties.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import type { DockerClient } from "../docker/client.ts";
import type { RealtimeHub } from "../realtime/hub.ts";

export interface WorldInfo {
  name: string;
  displayName: string;
  sizeBytes: number;
  modifiedAt: number;
  active: boolean;
}

export async function getActiveWorldName(serverDir: string): Promise<string> {
  const props = parseServerProperties(
    await readServerPropertiesFile(path.join(serverDir, "server.properties")),
  );
  return props["level-name"] || "Bedrock level";
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  try {
    for await (const entry of Deno.readDir(dir)) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory) total += await dirSize(p);
      else if (entry.isFile) {
        const st = await Deno.stat(p).catch(() => null);
        total += st?.size ?? 0;
      }
    }
  } catch {
    // unreadable dir
  }
  return total;
}

export async function listWorlds(
  serverDir: string,
): Promise<{ activeWorld: string; worlds: WorldInfo[] }> {
  const activeWorld = await getActiveWorldName(serverDir);
  const worldsDir = path.join(serverDir, "worlds");
  const worlds: WorldInfo[] = [];
  try {
    for await (const entry of Deno.readDir(worldsDir)) {
      if (!entry.isDirectory) continue;
      const dir = path.join(worldsDir, entry.name);
      let displayName = entry.name;
      try {
        const levelname =
          (await Deno.readTextFile(path.join(dir, "levelname.txt"))).trim();
        if (levelname) displayName = levelname;
      } catch {
        // no levelname.txt
      }
      const stat = await Deno.stat(dir).catch(() => null);
      worlds.push({
        name: entry.name,
        displayName,
        sizeBytes: await dirSize(dir),
        modifiedAt: stat?.mtime?.getTime() ?? 0,
        active: entry.name === activeWorld,
      });
    }
  } catch (err) {
    if (!(err instanceof Deno.errors.NotFound)) throw err;
  }
  worlds.sort((a, b) =>
    Number(b.active) - Number(a.active) || a.name.localeCompare(b.name)
  );
  return { activeWorld, worlds };
}

export async function enableWorld(
  lifecycle: ServerLifecycleService,
  docker: DockerClient,
  hub: RealtimeHub,
  serverId: string,
  worldName: string,
): Promise<{ ok: true; world: string; restarted: boolean }> {
  assertSafeName(worldName);
  const serverDir = await lifecycle.getServerDir(serverId);
  const worldAbs = await resolveSafePath(
    serverDir,
    path.posix.join("worlds", worldName),
  );
  const stat = await Deno.stat(worldAbs).catch(() => null);
  if (!stat?.isDirectory) {
    throw new AppError(404, `World not found: ${worldName}`, "NOT_FOUND");
  }

  return lifecycle.withServerLock(serverId, async () => {
    // update level-name atomically
    const propsPath = path.join(serverDir, "server.properties");
    const current = await readServerPropertiesFile(propsPath);
    const updated = updateServerProperties(current, {
      "level-name": worldName,
    });
    await writeServerPropertiesFile(propsPath, updated);

    let restarted = false;
    const server = await lifecycle.getServer(serverId);
    if (server.container_id) {
      try {
        const inspect = await docker.inspectContainer(server.container_id);
        if (inspect.State?.Running === true) {
          await docker.restartContainer(server.container_id);
          restarted = true;
        }
      } catch {
        // container missing — nothing to restart
      }
    }

    hub.emit({ type: "server:updated", serverId });
    return { ok: true as const, world: worldName, restarted };
  });
}

export async function deleteWorld(
  lifecycle: ServerLifecycleService,
  docker: DockerClient,
  hub: RealtimeHub,
  serverId: string,
  worldName: string,
  opts: { force?: boolean } = {},
): Promise<{ ok: true; deletedActive: boolean; restarted: boolean }> {
  assertSafeName(worldName);
  const serverDir = await lifecycle.getServerDir(serverId);
  const worldAbs = await resolveSafePath(
    serverDir,
    path.posix.join("worlds", worldName),
  );

  return lifecycle.withServerLock(serverId, async () => {
    const stat = await Deno.stat(worldAbs).catch(() => null);
    if (!stat?.isDirectory) {
      throw new AppError(404, `World not found: ${worldName}`, "NOT_FOUND");
    }
    const activeWorld = await getActiveWorldName(serverDir);
    const isActive = worldName === activeWorld;
    if (isActive && !opts.force) {
      throw new AppError(
        409,
        "Cannot delete the active world; switch to another world first or pass force=true to delete and reset it",
        "WORLD_ACTIVE",
      );
    }

    let restarted = false;
    if (isActive) {
      // force-deleting the active world: stop, delete, restart so a fresh
      // world is generated cleanly instead of a running server writing into
      // a half-deleted directory
      const server = await lifecycle.getServer(serverId);
      let wasRunning = false;
      if (server.container_id) {
        try {
          const inspect = await docker.inspectContainer(server.container_id);
          wasRunning = inspect.State?.Running === true;
        } catch {
          // container missing — nothing to stop
        }
      }
      if (wasRunning && server.container_id) {
        await docker.stopContainer(server.container_id);
      }
      await Deno.remove(worldAbs, { recursive: true });
      if (wasRunning && server.container_id) {
        await docker.startContainer(server.container_id);
        restarted = true;
      }
    } else {
      await Deno.remove(worldAbs, { recursive: true });
    }

    hub.emit({ type: "server:updated", serverId });
    return { ok: true as const, deletedActive: isActive, restarted };
  });
}
