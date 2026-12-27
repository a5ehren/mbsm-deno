import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import path from "node:path";
import type { AppConfig } from "../config.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import type { DockerClient } from "../docker/client.ts";
import type { RealtimeHub } from "../realtime/hub.ts";
import type { LibraryService } from "../bedrock/library.ts";
import { deleteWorld, enableWorld, listWorlds } from "../bedrock/worlds.ts";
import { assertSafeName, resolveSafePath } from "../files/sandbox.ts";
import { zipPaths } from "../files/archive.ts";
import { AppError } from "../errors.ts";

export function createWorldRoutes(
  lifecycle: ServerLifecycleService,
  docker: DockerClient,
  hub: RealtimeHub,
  config: AppConfig,
  library: LibraryService,
) {
  return new Hono()
    .get("/:id/worlds", async (c) => {
      const serverDir = await lifecycle.getServerDir(c.req.param("id"));
      return c.json(await listWorlds(serverDir));
    })
    .post("/:id/worlds/:name/enable", async (c) => {
      const result = await enableWorld(
        lifecycle,
        docker,
        hub,
        c.req.param("id"),
        c.req.param("name"),
      );
      return c.json(result);
    })
    .get("/:id/worlds/:name/download", async (c) => {
      const serverId = c.req.param("id");
      const worldName = c.req.param("name");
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
      const tmpZip = path.join(
        config.dataDir,
        ".tmp",
        `world-${crypto.randomUUID()}.mcworld`,
      );
      const entries: string[] = [];
      for await (const entry of Deno.readDir(worldAbs)) {
        entries.push(entry.name);
      }
      await zipPaths(worldAbs, entries, tmpZip);
      const zipStat = await Deno.stat(tmpZip);
      const handle = await Deno.open(tmpZip, { read: true });
      // propagate backpressure/cancellation through a pass-through transform
      // and delete the temp zip once the body is fully sent or cancelled
      const passThrough = new TransformStream<Uint8Array, Uint8Array>();
      handle.readable
        .pipeTo(passThrough.writable)
        .catch(() => {})
        .finally(() => {
          Deno.remove(tmpZip).catch(() => {});
        });
      const stream = passThrough.readable;
      const safeName = worldName.replace(/[^\w.\- ]/g, "_");
      return new Response(stream, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${safeName}.mcworld"`,
          "Content-Length": String(zipStat.size),
        },
      });
    })
    .post("/:id/worlds/:name/save-to-library", async (c) => {
      let name: string | undefined;
      const text = await c.req.text();
      if (text.trim()) {
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed.name === "string") name = parsed.name;
        } catch {
          return c.json({
            error: "Invalid JSON body",
            code: "VALIDATION_ERROR",
          }, 400);
        }
      }
      const item = await library.saveServerWorldToLibrary(
        c.req.param("id"),
        c.req.param("name"),
        name,
      );
      return c.json({ item }, 201);
    })
    .delete(
      "/:id/worlds/:name",
      zValidator("query", z.object({ force: z.string().optional() })),
      async (c) => {
        const force = c.req.query("force") === "true";
        const result = await deleteWorld(
          lifecycle,
          docker,
          hub,
          c.req.param("id"),
          c.req.param("name"),
          { force },
        );
        return c.json(result);
      },
    );
}
