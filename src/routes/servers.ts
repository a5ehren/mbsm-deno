import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { HealthcheckConfigSchema } from "../bedrock/healthcheck.ts";
import { ContainerConfigSchema } from "../docker/spec.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";

const createSchema = z.object({
  name: z.string().min(1).max(64),
  version: z.string().min(1).optional(),
  memoryMb: z.number().int().min(256).max(65536).optional(),
  gamePort: z.number().int().min(1024).max(65535).optional(),
  udpStart: z.number().int().min(1024).max(65520).optional(),
  transport: z.enum(["nethernet", "raknet"]).optional(),
  healthcheck: HealthcheckConfigSchema.optional(),
  autoStart: z.boolean().optional(),
  applyDefaultAllowlist: z.boolean().optional(),
  applyDefaultAddons: z.boolean().optional(),
  libraryAddonIds: z.array(z.string().min(1)).max(100).optional(),
  libraryWorldId: z.string().min(1).optional(),
  containerConfig: ContainerConfigSchema.partial().optional(),
  properties: z.record(
    z.string().min(1).max(128).regex(
      /^[a-z0-9._-]+$/,
      "Invalid server.properties key",
    ),
    z.string().max(1024).refine(
      (v) => !/[\r\n\0]/.test(v),
      "Property value cannot contain newlines",
    ),
  ).optional(),
});

const importSchema = z.object({
  container: z.string().min(1),
  name: z.string().min(1).max(64).optional(),
  copyData: z.boolean().optional(),
});

const nameSchema = z.object({ name: z.string().min(1).max(64) });
const versionSchema = z.object({ version: z.string().min(1) });
const memorySchema = z.object({
  memoryMb: z.number().int().min(256).max(65536),
});
const portSchema = z.object({
  gamePort: z.number().int().min(1024).max(65535),
});
const transportSchema = z.object({
  transport: z.enum(["nethernet", "raknet"]),
});
const configSchema = z.object({ properties: z.record(z.string(), z.string()) });
const deleteQuerySchema = z.object({ deleteData: z.string().optional() });

function validationErrorHook(
  result: { success: boolean; error?: { issues: { message: string }[] } },
  c: import("hono").Context,
) {
  if (!result.success) {
    const message = result.error?.issues.map((i) => i.message).join("; ") ??
      "Invalid request";
    return c.json({ error: message, code: "VALIDATION_ERROR" }, 400);
  }
}

export function createServerRoutes(lifecycle: ServerLifecycleService) {
  return new Hono()
    .get("/", async (c) => c.json({ servers: await lifecycle.listServers() }))
    .post(
      "/",
      zValidator("json", createSchema, validationErrorHook),
      async (c) => {
        const server = await lifecycle.createServer(c.req.valid("json"));
        return c.json({ server }, 201);
      },
    )
    .post(
      "/import",
      zValidator("json", importSchema, validationErrorHook),
      async (c) => {
        const { container, ...opts } = c.req.valid("json");
        const server = await lifecycle.importContainer(container, opts);
        return c.json({ server }, 201);
      },
    )
    .post(
      "/:id/start",
      async (c) =>
        c.json({ server: await lifecycle.startServer(c.req.param("id")) }),
    )
    .post(
      "/:id/stop",
      async (c) =>
        c.json({ server: await lifecycle.stopServer(c.req.param("id")) }),
    )
    .put(
      "/:id/container-config",
      zValidator("json", ContainerConfigSchema.partial(), validationErrorHook),
      async (c) => {
        const server = await lifecycle.updateContainerConfig(
          c.req.param("id"),
          c.req.valid("json"),
        );
        return c.json({ server });
      },
    )
    .post(
      "/:id/restart",
      async (c) =>
        c.json({ server: await lifecycle.restartServer(c.req.param("id")) }),
    )
    .post(
      "/:id/rename",
      zValidator("json", nameSchema, validationErrorHook),
      async (c) => {
        return c.json({
          server: await lifecycle.renameServer(
            c.req.param("id"),
            c.req.valid("json").name,
          ),
        });
      },
    )
    .post(
      "/:id/version",
      zValidator("json", versionSchema, validationErrorHook),
      async (c) => {
        return c.json({
          server: await lifecycle.updateVersion(
            c.req.param("id"),
            c.req.valid("json").version,
          ),
        });
      },
    )
    .put(
      "/:id/memory",
      zValidator("json", memorySchema, validationErrorHook),
      async (c) => {
        return c.json({
          server: await lifecycle.updateMemory(
            c.req.param("id"),
            c.req.valid("json").memoryMb,
          ),
        });
      },
    )
    .put(
      "/:id/port",
      zValidator("json", portSchema, validationErrorHook),
      async (c) => {
        return c.json({
          server: await lifecycle.updatePort(
            c.req.param("id"),
            c.req.valid("json").gamePort,
          ),
        });
      },
    )
    .put(
      "/:id/transport",
      zValidator("json", transportSchema, validationErrorHook),
      async (c) => {
        return c.json({
          server: await lifecycle.updateTransport(
            c.req.param("id"),
            c.req.valid("json").transport,
          ),
        });
      },
    )
    .put(
      "/:id/healthcheck",
      zValidator("json", HealthcheckConfigSchema, validationErrorHook),
      async (c) => {
        return c.json({
          server: await lifecycle.updateHealthcheck(
            c.req.param("id"),
            c.req.valid("json"),
          ),
        });
      },
    )
    .put(
      "/:id/config",
      zValidator("json", configSchema, validationErrorHook),
      async (c) => {
        return c.json(
          await lifecycle.updateConfig(
            c.req.param("id"),
            c.req.valid("json").properties,
          ),
        );
      },
    )
    .get(
      "/:id/config",
      async (c) => c.json(await lifecycle.getConfig(c.req.param("id"))),
    )
    .get("/:id/healthcheck", async (c) => {
      const server = await lifecycle.getServer(c.req.param("id"));
      return c.json({ healthcheck: server.healthcheck });
    })
    .get("/:id/logs", async (c) => {
      const rawTail = c.req.query("tail");
      let tail = 200;
      if (rawTail !== undefined) {
        tail = Number(rawTail);
        if (!Number.isInteger(tail) || tail < 1) {
          return c.json({
            error: "tail must be a positive integer",
            code: "VALIDATION_ERROR",
          }, 400);
        }
        if (tail > 5000) tail = 5000;
      }
      return c.json({ logs: await lifecycle.getLogs(c.req.param("id"), tail) });
    })
    .delete(
      "/:id",
      zValidator("query", deleteQuerySchema, validationErrorHook),
      async (c) => {
        const deleteData = c.req.valid("query").deleteData === "true";
        await lifecycle.deleteServer(c.req.param("id"), { deleteData });
        return c.json({ ok: true });
      },
    );
}
