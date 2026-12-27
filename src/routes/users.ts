import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import type { UserService } from "../bedrock/users.ts";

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

const permissionSchema = z.enum(["visitor", "member", "operator"]);

const userFieldsSchema = z.object({
  gamertag: z.string().min(1).max(64),
  xuid: z.string().regex(/^\d{1,32}$/).nullish(),
  resolveXuid: z.boolean().optional(),
  defaultAllowlist: z.boolean().optional(),
  ignoresPlayerLimit: z.boolean().optional(),
  defaultPermission: permissionSchema.optional(),
  notes: z.string().max(1024).optional(),
});

const bulkSchema = z.object({
  entries: z.array(userFieldsSchema.omit({ resolveXuid: true })).min(1).max(
    500,
  ),
  resolveXuid: z.boolean().optional(),
});

const lookupSchema = z.object({ gamertag: z.string().min(1).max(64) });

const syncSchema = z.object({
  mode: z.enum(["replace", "merge"]).optional(),
  syncPermissions: z.boolean().optional(),
  enableAllowList: z.boolean().optional(),
  serverIds: z.array(z.string()).optional(),
});

const updateSchema = z.object({
  gamertag: z.string().min(1).max(64).optional(),
  xuid: z.string().regex(/^\d{1,32}$/).nullish(),
  defaultAllowlist: z.boolean().optional(),
  ignoresPlayerLimit: z.boolean().optional(),
  defaultPermission: permissionSchema.optional(),
  notes: z.string().max(1024).optional(),
});

export function createUserRoutes(users: UserService) {
  return new Hono()
    .get("/", (c) => c.json({ users: users.listUsers() }))
    .post("/", zValidator("json", userFieldsSchema, hook), async (c) => {
      const user = await users.createUser(c.req.valid("json"));
      return c.json({ user }, 201);
    })
    .post("/bulk", zValidator("json", bulkSchema, hook), async (c) => {
      const { entries, resolveXuid } = c.req.valid("json");
      const result = await users.bulkCreateUsers(entries, resolveXuid ?? true);
      return c.json(result, 201);
    })
    .post("/lookup", zValidator("json", lookupSchema, hook), async (c) => {
      const result = await users.lookupXuid(c.req.valid("json").gamertag);
      return c.json(result);
    })
    .post("/sync", zValidator("json", syncSchema, hook), async (c) => {
      const result = await users.syncDefaultAllowlistToServers(
        c.req.valid("json"),
      );
      return c.json(result);
    })
    .put("/:id", zValidator("json", updateSchema, hook), (c) => {
      const user = users.updateUser(c.req.param("id"), c.req.valid("json"));
      return c.json({ user });
    })
    .delete("/:id", (c) => {
      users.deleteUser(c.req.param("id"));
      return c.json({ deleted: true });
    })
    .post("/:id/resolve-xuid", async (c) => {
      const user = await users.resolveUserXuid(c.req.param("id"));
      return c.json({ user });
    });
}

const allowlistEntrySchema = z.object({
  name: z.string().min(1).max(64),
  xuid: z.string().regex(/^\d{1,32}$/).optional(),
  ignoresPlayerLimit: z.boolean().optional(),
});

const allowlistPutSchema = z.object({
  entries: z.array(allowlistEntrySchema).max(1000),
});

const serverSyncSchema = z.object({
  mode: z.enum(["replace", "merge"]).optional(),
  syncPermissions: z.boolean().optional(),
  enableAllowList: z.boolean().optional(),
});

export function createServerAllowlistRoutes(users: UserService) {
  return new Hono()
    .get("/:id/allowlist", async (c) => {
      return c.json(await users.getServerAllowlist(c.req.param("id")));
    })
    .put(
      "/:id/allowlist",
      zValidator("json", allowlistPutSchema, hook),
      async (c) => {
        const result = await users.updateServerAllowlist(
          c.req.param("id"),
          c.req.valid("json").entries.map((e) => ({
            name: e.name,
            ...(e.xuid ? { xuid: e.xuid } : {}),
            ignoresPlayerLimit: e.ignoresPlayerLimit === true,
          })),
        );
        return c.json(result);
      },
    )
    .post("/:id/allowlist/sync", async (c) => {
      let body: z.infer<typeof serverSyncSchema> = {};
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
        const result = serverSyncSchema.safeParse(parsed);
        if (!result.success) {
          const message = result.error.issues.map((i) => i.message).join("; ");
          return c.json({ error: message, code: "VALIDATION_ERROR" }, 400);
        }
        body = result.data;
      }
      const result = await users.syncDefaultAllowlistToServer(
        c.req.param("id"),
        body,
      );
      return c.json({ result });
    });
}
