import path from "node:path";
import Busboy from "busboy";
import { AppError } from "../errors.ts";

export interface UploadedTempFile {
  fieldName: string;
  fileName: string;
  tmpPath: string;
  size: number;
}

export async function cleanupTempFiles(
  files: UploadedTempFile[],
): Promise<void> {
  for (const file of files) {
    await Deno.remove(file.tmpPath).catch(() => {});
  }
}

export async function moveFileSafe(src: string, dest: string): Promise<void> {
  try {
    await Deno.rename(src, dest);
  } catch (err) {
    // EXDEV: cross-device move — copy then remove
    if (
      err instanceof Error &&
      ("code" in err && (err as { code?: string }).code === "EXDEV" ||
        err.message.includes("cross-device"))
    ) {
      await Deno.copyFile(src, dest);
      await Deno.remove(src);
      return;
    }
    throw err;
  }
}

export async function streamMultipartUploads(
  req: Request,
  tmpDir: string,
  maxBytes: number,
): Promise<{ fields: Record<string, string>; files: UploadedTempFile[] }> {
  const contentType = req.headers.get("content-type") ?? "";
  if (!contentType.includes("multipart/form-data")) {
    throw new AppError(400, "Expected multipart/form-data", "VALIDATION_ERROR");
  }
  await Deno.mkdir(tmpDir, { recursive: true });

  const files: UploadedTempFile[] = [];
  const fields: Record<string, string> = {};
  let totalBytes = 0;
  let overflow = false;

  const tooLarge = () =>
    new AppError(413, "Upload exceeds maximum size", "UPLOAD_TOO_LARGE");

  try {
    await new Promise<void>((resolve, reject) => {
      const bb = Busboy({ headers: { "content-type": contentType } });
      const pending: Promise<void>[] = [];

      bb.on("field", (name: string, value: string) => {
        fields[name] = value;
      });

      bb.on("file", (fieldName: string, stream, info) => {
        const tmpPath = path.join(tmpDir, `${crypto.randomUUID()}.upload`);
        const record: UploadedTempFile = {
          fieldName,
          fileName: info.filename || "unnamed",
          tmpPath,
          size: 0,
        };
        files.push(record);

        pending.push((async () => {
          const out = await Deno.open(tmpPath, {
            create: true,
            write: true,
            truncate: true,
          });
          const writer = out.writable.getWriter();
          try {
            for await (
              const chunk of stream as unknown as AsyncIterable<Uint8Array>
            ) {
              totalBytes += chunk.length;
              record.size += chunk.length;
              if (totalBytes > maxBytes) {
                overflow = true;
                stream.destroy();
                await writer.close().catch(() => {});
                throw tooLarge();
              }
              await writer.write(chunk);
            }
            await writer.close();
          } catch (err) {
            try {
              out.close();
            } catch {
              // already closed
            }
            throw err;
          }
        })());
      });

      bb.on("error", (err: Error) => reject(err));
      bb.on("finish", () => {
        Promise.all(pending).then(() => {
          if (overflow) reject(tooLarge());
          else resolve();
        }, reject);
      });

      (async () => {
        try {
          if (!req.body) {
            bb.end();
            return;
          }
          for await (
            const chunk of req.body as unknown as AsyncIterable<Uint8Array>
          ) {
            if (overflow) break;
            if (!bb.write(chunk)) {
              await new Promise((r) => bb.once("drain", r));
            }
          }
          bb.end();
        } catch (err) {
          bb.destroy(err as Error);
        }
      })();
    });
  } catch (err) {
    await cleanupTempFiles(files);
    files.length = 0;
    throw err;
  }

  return { fields, files };
}
