import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import type { PlayerService } from "../bedrock/players.ts";

const commandSchema = z.object({ command: z.string().min(1).max(512) });
const actionSchema = z.object({ reason: z.string().max(256).optional() })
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

export function createPlayerRoutes(players: PlayerService) {
  return new Hono()
    .post(
      "/:id/command",
      zValidator("json", commandSchema, hook),
      async (c) => {
        const result = await players.sendCommand(
          c.req.param("id"),
          c.req.valid("json").command,
        );
        return c.json(result);
      },
    )
    .get("/:id/players", async (c) => {
      return c.json(await players.listPlayers(c.req.param("id")));
    })
    .post(
      "/:id/players/:name/kick",
      zValidator("json", actionSchema, hook),
      async (c) => {
        const result = await players.kickPlayer(
          c.req.param("id"),
          c.req.param("name"),
          c.req.valid("json").reason,
        );
        return c.json(result);
      },
    )
    .post(
      "/:id/players/:name/ban",
      zValidator("json", actionSchema, hook),
      async (c) => {
        const result = await players.banPlayer(
          c.req.param("id"),
          c.req.param("name"),
          c.req.valid("json").reason,
        );
        return c.json(result);
      },
    )
    .post("/:id/players/:name/op", async (c) => {
      return c.json(
        await players.opPlayer(c.req.param("id"), c.req.param("name")),
      );
    })
    .post("/:id/players/:name/deop", async (c) => {
      return c.json(
        await players.deopPlayer(c.req.param("id"), c.req.param("name")),
      );
    });
}
