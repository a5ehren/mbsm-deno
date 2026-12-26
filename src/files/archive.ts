import path from "node:path";
import { configure, Reader, ZipReader, ZipWriter } from "@zip.js/zip.js";
import { AppError } from "../errors.ts";
import { resolveSafePath } from "./sandbox.ts";

configure({ useWebWorkers: false });

export class DenoFileReader extends Reader<Deno.FsFile> {
  override size = 0;
  private file: Deno.FsFile;

  constructor(file: Deno.FsFile) {
    super(file);
    this.file = file;
  }

  override async init(): Promise<void> {
    this.size = (await this.file.stat()).size;
  }

  override async readUint8Array(
    index: number,
    length: number,
  ): Promise<Uint8Array> {
    await this.file.seek(index, Deno.SeekMode.Start);
    const buf = new Uint8Array(length);
    let read = 0;
    while (read < length) {
      const n = await this.file.read(buf.subarray(read));
      if (n === null) break;
      read += n;
    }
    return buf.slice(0, read);
  }
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join("/");
}

async function* walkFiles(
  rootAbs: string,
  rel: string,
): AsyncGenerator<{ abs: string; rel: string; isDir: boolean }> {
  const abs = path.join(rootAbs, rel);
  const stat = await Deno.lstat(abs);
  if (stat.isSymlink) return; // never archive symlinks
  if (stat.isDirectory) {
    for await (const entry of Deno.readDir(abs)) {
      yield* walkFiles(rootAbs, path.join(rel, entry.name));
    }
  } else if (stat.isFile) {
    yield { abs, rel, isDir: false };
  }
}

export async function zipPaths(
  rootDir: string,
  relPaths: string[],
  destZipPath: string,
): Promise<void> {
  const canonicalRoot = await Deno.realPath(rootDir);
  const tmpZip = `${destZipPath}.${crypto.randomUUID()}.tmp`;
  let outFile: Deno.FsFile | null = null;
  try {
    outFile = await Deno.open(tmpZip, {
      create: true,
      write: true,
      truncate: true,
    });
    const zipWriter = new ZipWriter(outFile.writable);
    for (const relPath of relPaths) {
      const abs = await resolveSafePath(canonicalRoot, relPath);
      const baseRel = relPath.replace(/^\.?\//, "").replace(/\/+$/, "");
      const stat = await Deno.lstat(abs);
      if (stat.isSymlink) {
        throw new AppError(
          400,
          `Cannot archive symlink: ${relPath}`,
          "INVALID_PATH",
        );
      }
      if (stat.isDirectory) {
        let found = false;
        for await (
          const entry of walkFiles(path.dirname(abs), path.basename(abs))
        ) {
          found = true;
          const archiveName = toPosix(
            path.join(path.dirname(baseRel), entry.rel),
          );
          const handle = await Deno.open(entry.abs, { read: true });
          try {
            await zipWriter.add(archiveName, handle.readable);
          } finally {
            try {
              handle.close();
            } catch {
              // stream consumption already closed it
            }
          }
        }
        if (!found) {
          // empty directory entry
          await zipWriter.add(`${toPosix(baseRel)}/`, null, {
            directory: true,
          });
        }
      } else {
        const handle = await Deno.open(abs, { read: true });
        try {
          await zipWriter.add(toPosix(baseRel), handle.readable);
        } finally {
          try {
            handle.close();
          } catch {
            // already closed
          }
        }
      }
    }
    await zipWriter.close();
    outFile = null;
    await Deno.rename(tmpZip, destZipPath);
  } finally {
    if (outFile) {
      try {
        outFile.close();
      } catch {
        // closed
      }
    }
    await Deno.remove(tmpZip).catch(() => {});
  }
}

export interface UnzipResult {
  extractedCount: number;
  totalBytes: number;
}

export async function unzipSafe(
  zipPath: string,
  destRootDir: string,
  opts: { maxEntries?: number; maxTotalBytes?: number } = {},
): Promise<UnzipResult> {
  const maxEntries = opts.maxEntries ?? 10_000;
  const maxTotalBytes = opts.maxTotalBytes ?? 2 * 1024 * 1024 * 1024;

  const canonicalRoot = await Deno.realPath(destRootDir);
  const file = await Deno.open(zipPath, { read: true });
  try {
    const reader = new DenoFileReader(file);
    await reader.init();
    const zipReader = new ZipReader(reader);
    try {
      const entries = await zipReader.getEntries();
      if (entries.length > maxEntries) {
        throw new AppError(
          413,
          `Archive has too many entries (${entries.length})`,
          "ARCHIVE_TOO_LARGE",
        );
      }
      let extractedCount = 0;
      let totalBytes = 0;

      for (const entry of entries) {
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (mode === 0o120000) {
          throw new AppError(
            400,
            `Symlink entries are not allowed: ${entry.filename}`,
            "UNSAFE_ARCHIVE_ENTRY",
          );
        }
        if (entry.directory || entry.filename.endsWith("/")) {
          const dirPath = await resolveSafePath(canonicalRoot, entry.filename);
          await Deno.mkdir(dirPath, { recursive: true });
          continue;
        }

        const destPath = await resolveSafePath(canonicalRoot, entry.filename);
        await Deno.mkdir(path.dirname(destPath), { recursive: true });
        const out = await Deno.open(destPath, {
          create: true,
          write: true,
          truncate: true,
        });

        const counting = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            totalBytes += chunk.length;
            if (totalBytes > maxTotalBytes) {
              controller.error(
                new AppError(
                  413,
                  "Archive exceeds maximum extracted size",
                  "ARCHIVE_TOO_LARGE",
                ),
              );
              return;
            }
            controller.enqueue(chunk);
          },
        });

        try {
          const pipeDone = counting.readable.pipeTo(out.writable).catch((err) =>
            err
          );
          const result = await Promise.all([
            (entry as {
              getData: (w: WritableStream<Uint8Array>) => Promise<unknown>;
            }).getData(counting.writable).catch((err) => err),
            pipeDone,
          ]);
          const failure = result.find((r) => r instanceof Error);
          if (failure) throw failure;
        } finally {
          try {
            out.close();
          } catch {
            // already closed
          }
        }
        extractedCount++;
      }
      return { extractedCount, totalBytes };
    } finally {
      await zipReader.close().catch(() => {});
    }
  } finally {
    try {
      file.close();
    } catch {
      // closed
    }
  }
}
