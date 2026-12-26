import { Hono } from "hono";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import type { DockerClient } from "../docker/client.ts";
import type { RealtimeHub } from "../realtime/hub.ts";
import { deleteWorld, enableWorld, listWorlds } from "../bedrock/worlds.ts";

export function createWorldRoutes(
  lifecycle: ServerLifecycleService,
  docker: DockerClient,
  hub: RealtimeHub,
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
    .delete("/:id/worlds/:name", async (c) => {
      await deleteWorld(lifecycle, hub, c.req.param("id"), c.req.param("name"));
      return c.json({ ok: true });
    });
}
