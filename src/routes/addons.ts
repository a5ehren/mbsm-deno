import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import type { AppConfig } from "../config.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import type { RealtimeHub } from "../realtime/hub.ts";
import {
  deleteAddon,
  installUploadedArchive,
  listAddons,
  toggleAddon,
} from "../bedrock/addons.ts";
import { getActiveWorldName } from "../bedrock/worlds.ts";
import { cleanupTempFiles, streamMultipartUploads } from "../files/upload.ts";

const toggleSchema = z.object({ enabled: z.boolean().optional() }).strict();

export function createAddonRoutes(
  lifecycle: ServerLifecycleService,
  config: AppConfig,
  hub: RealtimeHub,
) {
  return new Hono()
    .get("/:id/addons", async (c) => {
      const serverDir = await lifecycle.getServerDir(c.req.param("id"));
      const activeWorld = await getActiveWorldName(serverDir);
      const addons = await listAddons(serverDir, activeWorld);
      return c.json({ activeWorld, addons });
    })
    .post("/:id/addons/upload", async (c) => {
      const id = c.req.param("id");
      const serverDir = await lifecycle.getServerDir(id);
      const tmpDir = path.join(config.dataDir, ".tmp");
      const maxBytes = config.maxUploadMb * 1024 * 1024;
      const result = await streamMultipartUploads(c.req.raw, tmpDir, maxBytes);
      try {
        const results = [];
        for (const file of result.files) {
          const installed = await installUploadedArchive(
            serverDir,
            tmpDir,
            file.tmpPath,
            file.fileName,
          );
          results.push({ fileName: file.fileName, ...installed });
        }
        hub.emit({ type: "server:updated", serverId: id });
        return c.json({ results }, 201);
      } finally {
        await cleanupTempFiles(result.files);
      }
    })
    .post("/:id/addons/:addonId/toggle", async (c) => {
      const serverDir = await lifecycle.getServerDir(c.req.param("id"));
      const activeWorld = await getActiveWorldName(serverDir);
      // body is optional: accept empty body or {}
      let enabled: boolean | undefined;
      const text = await c.req.text();
      if (text.trim()) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return c.json({
            error: "Invalid JSON body",
            code: "VALIDATION_ERROR",
          }, 400);
        }
        const result = toggleSchema.safeParse(parsed);
        if (!result.success) {
          const message = result.error.issues.map((i) => i.message).join("; ");
          return c.json({ error: message, code: "VALIDATION_ERROR" }, 400);
        }
        enabled = result.data.enabled;
      }
      const addon = await toggleAddon(
        serverDir,
        activeWorld,
        c.req.param("addonId"),
        enabled,
      );
      hub.emit({ type: "server:updated", serverId: c.req.param("id") });
      return c.json({ addon });
    })
    .delete("/:id/addons/:addonId", async (c) => {
      const id = c.req.param("id");
      const serverDir = await lifecycle.getServerDir(id);
      const activeWorld = await getActiveWorldName(serverDir);
      await deleteAddon(serverDir, activeWorld, c.req.param("addonId"));
      hub.emit({ type: "server:updated", serverId: id });
      return c.json({ ok: true });
    });
}
