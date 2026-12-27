import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import path from "node:path";
import type { AppConfig } from "../config.ts";
import type { LibraryService } from "../bedrock/library.ts";
import { cleanupTempFiles, streamMultipartUploads } from "../files/upload.ts";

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

const updateSchema = z.object({
  name: z.string().min(1).max(128).optional(),
  description: z.string().max(2048).optional(),
  defaultEnabled: z.boolean().optional(),
});

const deploySchema = z.object({
  serverIds: z.array(z.string().min(1)).max(100).optional(),
  action: z.enum([
    "install_enable",
    "install_only",
    "enable",
    "disable",
    "remove",
  ]).optional(),
  activate: z.boolean().optional(),
});

export function createLibraryRoutes(
  library: LibraryService,
  config: AppConfig,
) {
  return new Hono()
    .get("/", (c) => {
      const kind = c.req.query("kind");
      const items = library.listItems(
        kind === "addon" || kind === "world" ? kind : undefined,
      );
      return c.json({ items });
    })
    .post("/upload", async (c) => {
      const tmpDir = path.join(config.dataDir, ".tmp");
      const maxBytes = config.maxUploadMb * 1024 * 1024;
      const result = await streamMultipartUploads(c.req.raw, tmpDir, maxBytes);
      try {
        const items = [];
        for (const file of result.files) {
          const item = await library.uploadItem(file.tmpPath, file.fileName);
          items.push(item);
          // uploadItem moves the temp file into the library — clear tmpPath
          // so cleanup doesn't double-remove, then continue
          file.tmpPath = `${file.tmpPath}.consumed`;
        }
        return c.json({ items }, 201);
      } finally {
        await cleanupTempFiles(result.files);
      }
    })
    .put("/:id", zValidator("json", updateSchema, hook), (c) => {
      const item = library.updateItem(c.req.param("id"), c.req.valid("json"));
      return c.json({ item });
    })
    .delete("/:id", async (c) => {
      await library.deleteItem(c.req.param("id"));
      return c.json({ deleted: true });
    })
    .get("/:id/download", async (c) => {
      const file = await library.getDownloadFile(c.req.param("id"));
      const handle = await Deno.open(file.absPath, { read: true });
      const safeName = file.fileName.replace(/[^\w.\- ]/g, "_");
      return new Response(handle.readable, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${safeName}"`,
          "Content-Length": String(file.sizeBytes),
        },
      });
    })
    .post("/:id/deploy", zValidator("json", deploySchema, hook), async (c) => {
      const results = await library.deployItemToServers(
        c.req.param("id"),
        c.req.valid("json"),
      );
      return c.json(results);
    });
}
