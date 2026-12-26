import path from "node:path";
import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { AppError } from "../errors.ts";
import type { AppConfig } from "../config.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import { resolveSafePath } from "../files/sandbox.ts";
import {
  cleanupTempFiles,
  moveFileSafe,
  streamMultipartUploads,
} from "../files/upload.ts";
import { unzipSafe, zipPaths } from "../files/archive.ts";

const MAX_EDIT_BYTES = 5 * 1024 * 1024;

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

const contentSchema = z.object({
  path: z.string().min(1),
  content: z.string(),
});
const folderSchema = z.object({ path: z.string().min(1) });
const renameSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
});
const zipSchema = z.object({
  paths: z.array(z.string().min(1)).min(1),
  outputPath: z.string().min(1),
});
const unzipSchema = z.object({
  path: z.string().min(1),
  destination: z.string().optional(),
});

function serverRoot(
  lifecycle: ServerLifecycleService,
  id: string,
): Promise<string> {
  return lifecycle.getServerDir(id);
}

export function createFileRoutes(
  lifecycle: ServerLifecycleService,
  config: AppConfig,
) {
  return new Hono()
    .get("/:id/files", async (c) => {
      const root = await serverRoot(lifecycle, c.req.param("id"));
      const rel = c.req.query("path") ?? "";
      const abs = await resolveSafePath(root, rel);
      const stat = await Deno.lstat(abs).catch(() => null);
      if (!stat?.isDirectory) {
        throw new AppError(404, "Directory not found", "NOT_FOUND");
      }
      const entries = [];
      for await (const entry of Deno.readDir(abs)) {
        const entryAbs = path.join(abs, entry.name);
        const st = await Deno.stat(entryAbs).catch(() => null);
        entries.push({
          name: entry.name,
          path: path.posix.join(
            rel.replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""),
            entry.name,
          ),
          isDirectory: entry.isDirectory,
          size: st?.size ?? 0,
          modifiedAt: st?.mtime?.getTime() ?? 0,
        });
      }
      entries.sort((a, b) =>
        Number(b.isDirectory) - Number(a.isDirectory) ||
        a.name.localeCompare(b.name)
      );
      return c.json({ path: rel, entries });
    })
    .get("/:id/files/content", async (c) => {
      const root = await serverRoot(lifecycle, c.req.param("id"));
      const rel = c.req.query("path") ?? "";
      const abs = await resolveSafePath(root, rel);
      const stat = await Deno.stat(abs).catch(() => null);
      if (!stat?.isFile) throw new AppError(404, "File not found", "NOT_FOUND");
      if (stat.size > MAX_EDIT_BYTES) {
        throw new AppError(
          413,
          "File too large to edit inline",
          "FILE_TOO_LARGE",
        );
      }
      const content = await Deno.readTextFile(abs);
      return c.json({ path: rel, content });
    })
    .put(
      "/:id/files/content",
      zValidator("json", contentSchema, hook),
      async (c) => {
        const root = await serverRoot(lifecycle, c.req.param("id"));
        const { path: rel, content } = c.req.valid("json");
        const abs = await resolveSafePath(root, rel);
        await Deno.mkdir(path.dirname(abs), { recursive: true });
        const tmp = `${abs}.${crypto.randomUUID()}.tmp`;
        await Deno.writeTextFile(tmp, content);
        await Deno.rename(tmp, abs);
        return c.json({ ok: true, path: rel });
      },
    )
    .get("/:id/files/download", async (c) => {
      const root = await serverRoot(lifecycle, c.req.param("id"));
      const rel = c.req.query("path") ?? "";
      const abs = await resolveSafePath(root, rel);
      const stat = await Deno.stat(abs).catch(() => null);
      if (!stat?.isFile) throw new AppError(404, "File not found", "NOT_FOUND");
      const file = await Deno.open(abs, { read: true });
      const name = path.basename(abs).replace(/[^\w.\- ]/g, "_");
      return new Response(file.readable, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${name}"`,
          "Content-Length": String(stat.size),
        },
      });
    })
    .post("/:id/files/upload", async (c) => {
      const root = await serverRoot(lifecycle, c.req.param("id"));
      const rel = c.req.query("path") ?? "";
      const destDir = await resolveSafePath(root, rel || ".");
      await Deno.mkdir(destDir, { recursive: true });
      const tmpDir = path.join(config.dataDir, ".tmp");
      const maxBytes = config.maxUploadMb * 1024 * 1024;
      const result = await streamMultipartUploads(c.req.raw, tmpDir, maxBytes);
      try {
        const written: string[] = [];
        for (const file of result.files) {
          const safeName = path.basename(file.fileName);
          if (!safeName || safeName === "." || safeName === "..") {
            throw new AppError(
              400,
              `Invalid file name: ${file.fileName}`,
              "INVALID_NAME",
            );
          }
          const dest = await resolveSafePath(destDir, safeName);
          await moveFileSafe(file.tmpPath, dest);
          written.push(safeName);
        }
        return c.json({ ok: true, files: written }, 201);
      } finally {
        await cleanupTempFiles(result.files);
      }
    })
    .post(
      "/:id/files/folder",
      zValidator("json", folderSchema, hook),
      async (c) => {
        const root = await serverRoot(lifecycle, c.req.param("id"));
        const abs = await resolveSafePath(root, c.req.valid("json").path);
        await Deno.mkdir(abs, { recursive: true });
        return c.json({ ok: true }, 201);
      },
    )
    .post(
      "/:id/files/rename",
      zValidator("json", renameSchema, hook),
      async (c) => {
        const root = await serverRoot(lifecycle, c.req.param("id"));
        const { from, to } = c.req.valid("json");
        const absFrom = await resolveSafePath(root, from);
        const absTo = await resolveSafePath(root, to);
        await Deno.rename(absFrom, absTo);
        return c.json({ ok: true });
      },
    )
    .post("/:id/files/zip", zValidator("json", zipSchema, hook), async (c) => {
      const root = await serverRoot(lifecycle, c.req.param("id"));
      const { paths, outputPath } = c.req.valid("json");
      const absOut = await resolveSafePath(root, outputPath);
      await Deno.mkdir(path.dirname(absOut), { recursive: true });
      await zipPaths(root, paths, absOut);
      return c.json({ ok: true, path: outputPath }, 201);
    })
    .post(
      "/:id/files/unzip",
      zValidator("json", unzipSchema, hook),
      async (c) => {
        const root = await serverRoot(lifecycle, c.req.param("id"));
        const { path: zipRel, destination } = c.req.valid("json");
        const absZip = await resolveSafePath(root, zipRel);
        const stat = await Deno.stat(absZip).catch(() => null);
        if (!stat?.isFile) {
          throw new AppError(
            404,
            "Archive not found",
            "NOT_FOUND",
          );
        }
        const destRel = destination ?? path.posix.dirname(zipRel);
        const result = await unzipSafe(
          absZip,
          await resolveSafePath(root, destRel === "." ? "" : destRel),
        );
        return c.json({ ok: true, ...result });
      },
    )
    .delete("/:id/files", async (c) => {
      const root = await serverRoot(lifecycle, c.req.param("id"));
      const rel = c.req.query("path") ?? "";
      if (!rel || rel === "/" || rel === ".") {
        throw new AppError(
          400,
          "Cannot delete the server root directory",
          "INVALID_PATH",
        );
      }
      const abs = await resolveSafePath(root, rel);
      const canonicalRoot = await Deno.realPath(root);
      if (abs === canonicalRoot) {
        throw new AppError(
          400,
          "Cannot delete the server root directory",
          "INVALID_PATH",
        );
      }
      await Deno.remove(abs, { recursive: true });
      return c.json({ ok: true });
    });
}
