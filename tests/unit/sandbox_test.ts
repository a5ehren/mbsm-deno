import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import { assertSafeName, resolveSafePath } from "../../src/files/sandbox.ts";
import { unzipSafe, zipPaths } from "../../src/files/archive.ts";
import { AppError } from "../../src/errors.ts";

async function expectEscape(promise: Promise<string>, msg?: string) {
  try {
    const result = await promise;
    throw new Error(`expected PATH_ESCAPE, got ${result} ${msg ?? ""}`);
  } catch (err) {
    assert(err instanceof AppError, `expected AppError, got ${err}`);
    assertEquals((err as AppError).code, "PATH_ESCAPE", msg);
  }
}

async function setup(): Promise<
  { root: string; cleanup: () => Promise<void> }
> {
  const root = await Deno.makeTempDir({ prefix: "sandbox-test-" });
  return { root, cleanup: () => Deno.remove(root, { recursive: true }) };
}

Deno.test("assertSafeName validation", () => {
  assertEquals(assertSafeName("world"), "world");
  assertEquals(assertSafeName("my world.txt"), "my world.txt");
  for (const bad of ["", ".", "..", "a/b", "a\\b", "a\0b"]) {
    try {
      assertSafeName(bad);
      throw new Error(`expected INVALID_NAME for '${bad}'`);
    } catch (err) {
      assertEquals((err as AppError).code, "INVALID_NAME");
    }
  }
});

Deno.test("resolves normal relative paths", async () => {
  const { root, cleanup } = await setup();
  const resolved = await resolveSafePath(root, "worlds/level");
  const canonical = await Deno.realPath(root);
  assertEquals(resolved, path.join(canonical, "worlds", "level"));
  assertEquals(await resolveSafePath(root), canonical);
  assertEquals(await resolveSafePath(root, "/"), canonical);
  assertEquals(await resolveSafePath(root, "."), canonical);
  await cleanup();
});

Deno.test("rejects traversal, absolute, windows drive, null bytes", async () => {
  const { root, cleanup } = await setup();
  await expectEscape(resolveSafePath(root, "../outside"));
  await expectEscape(resolveSafePath(root, "a/../../outside"));
  await expectEscape(resolveSafePath(root, "/etc/passwd"));
  await expectEscape(resolveSafePath(root, "\\abs"));
  await expectEscape(resolveSafePath(root, "C:\\windows"));
  await expectEscape(resolveSafePath(root, "\\\\unc\\share"));
  await expectEscape(resolveSafePath(root, "a\0b"));
  await expectEscape(resolveSafePath(root, "../../.."));
  await cleanup();
});

Deno.test("rejects symlink escapes for reads", async () => {
  const { root, cleanup } = await setup();
  const outside = await Deno.makeTempDir({ prefix: "outside-" });
  await Deno.writeTextFile(path.join(outside, "secret.txt"), "secret");
  await Deno.symlink(outside, path.join(root, "evil"));
  await expectEscape(resolveSafePath(root, "evil/secret.txt"));
  await expectEscape(resolveSafePath(root, "evil"));
  await Deno.remove(outside, { recursive: true });
  await cleanup();
});

Deno.test("rejects symlink escape for writes into symlinked parent", async () => {
  const { root, cleanup } = await setup();
  const outside = await Deno.makeTempDir({ prefix: "outside-" });
  await Deno.mkdir(path.join(root, "realdir"));
  await Deno.symlink(outside, path.join(root, "realdir", "link"));
  // write target inside symlinked dir that doesn't exist yet
  await expectEscape(resolveSafePath(root, "realdir/link/newfile.txt"));
  // deeper: existing subdir within symlinked parent
  await Deno.mkdir(path.join(outside, "sub"));
  await expectEscape(resolveSafePath(root, "realdir/link/sub/deep.txt"));
  await Deno.remove(outside, { recursive: true });
  await cleanup();
});

Deno.test("rejects dangling symlinks", async () => {
  const { root, cleanup } = await setup();
  await Deno.symlink("/nonexistent-target-xyz", path.join(root, "dangling"));
  await expectEscape(resolveSafePath(root, "dangling/file.txt"));
  await cleanup();
});

Deno.test("allows symlinks that stay inside root", async () => {
  const { root, cleanup } = await setup();
  await Deno.mkdir(path.join(root, "inner"));
  await Deno.writeTextFile(path.join(root, "inner", "file.txt"), "x");
  await Deno.symlink(path.join(root, "inner"), path.join(root, "link"));
  const resolved = await resolveSafePath(root, "link/file.txt");
  const canonical = await Deno.realPath(root);
  assert(resolved.startsWith(canonical));
  await cleanup();
});

Deno.test("zip/unzip round-trip with nested dirs, skips symlinks", async () => {
  const { root, cleanup } = await setup();
  await Deno.mkdir(path.join(root, "worlds", "Bedrock level", "db"), {
    recursive: true,
  });
  await Deno.writeTextFile(
    path.join(root, "worlds", "Bedrock level", "levelname.txt"),
    "Bedrock level",
  );
  await Deno.writeTextFile(
    path.join(root, "worlds", "Bedrock level", "db", "000001.log"),
    "data",
  );
  await Deno.writeTextFile(path.join(root, "standalone.txt"), "hello");
  // symlink inside archived dir must be skipped
  const outside = await Deno.makeTempDir({ prefix: "outside-" });
  await Deno.writeTextFile(path.join(outside, "secret.txt"), "secret");
  await Deno.symlink(
    path.join(outside, "secret.txt"),
    path.join(root, "worlds", "Bedrock level", "evil-link"),
  );

  const zipPath = path.join(root, "backup.zip");
  await zipPaths(root, ["worlds/Bedrock level", "standalone.txt"], zipPath);
  const zipStat = await Deno.stat(zipPath);
  assert(zipStat.size > 0);

  const extractRoot = await Deno.makeTempDir({ prefix: "extract-" });
  const result = await unzipSafe(zipPath, extractRoot);
  assertEquals(result.extractedCount, 3);
  assertEquals(
    await Deno.readTextFile(
      path.join(extractRoot, "worlds", "Bedrock level", "levelname.txt"),
    ),
    "Bedrock level",
  );
  assertEquals(
    await Deno.readTextFile(path.join(extractRoot, "standalone.txt")),
    "hello",
  );
  // symlink never extracted
  let evilExists = true;
  try {
    await Deno.lstat(
      path.join(extractRoot, "worlds", "Bedrock level", "evil-link"),
    );
  } catch {
    evilExists = false;
  }
  assertEquals(evilExists, false);

  await Deno.remove(extractRoot, { recursive: true });
  await Deno.remove(outside, { recursive: true });
  await cleanup();
});

Deno.test("unzipSafe blocks zip-slip entries", async () => {
  const { root, cleanup } = await setup();
  // craft zip with evil entry using zipPaths impossible — build via zip.js directly
  const { ZipWriter, Uint8ArrayWriter, TextReader } = await import(
    "@zip.js/zip.js"
  );
  const writer = new ZipWriter(new Uint8ArrayWriter());
  await writer.add("../evil.txt", new TextReader("pwned"));
  await writer.add("safe/good.txt", new TextReader("ok"));
  const data = await writer.close();
  const zipPath = path.join(root, "evil.zip");
  await Deno.writeFile(zipPath, data);

  const extractRoot = await Deno.makeTempDir({ prefix: "extract-" });
  // zip.js itself rejects "../" entry names, and resolveSafePath provides
  // defense-in-depth for anything that reaches the extraction layer. Either
  // way the extraction must fail and nothing may be written outside the root.
  let blocked = false;
  try {
    await unzipSafe(zipPath, extractRoot);
  } catch (err) {
    blocked = true;
    void err;
  }
  assert(blocked, "zip-slip extraction must be blocked");
  let evilOutside = true;
  try {
    await Deno.lstat(path.join(path.dirname(extractRoot), "evil.txt"));
  } catch {
    evilOutside = false;
  }
  assertEquals(evilOutside, false);
  await Deno.remove(extractRoot, { recursive: true });
  await cleanup();
});

Deno.test("unzipSafe rejects symlink entries", async () => {
  const { root, cleanup } = await setup();
  // hand-craft a zip with a symlink entry via externalFileAttributes
  const { ZipWriter, Uint8ArrayWriter, TextReader } = await import(
    "@zip.js/zip.js"
  );
  const writer = new ZipWriter(new Uint8ArrayWriter());
  await writer.add("link", new TextReader("/etc/passwd"), {
    externalFileAttributes: 0o120777 << 16,
  } as never);
  const data = await writer.close();
  const zipPath = path.join(root, "symlink.zip");
  await Deno.writeFile(zipPath, data);

  const extractRoot = await Deno.makeTempDir({ prefix: "extract-" });
  try {
    await unzipSafe(zipPath, extractRoot);
    // if it didn't throw, check the entry was not created as symlink
    const st = await Deno.lstat(path.join(extractRoot, "link")).catch(() =>
      null
    );
    assert(!st?.isSymlink, "must not create symlinks");
  } catch (err) {
    assert(
      (err as AppError).code === "UNSAFE_ARCHIVE_ENTRY" ||
        (err as AppError).code === "PATH_ESCAPE",
    );
  }
  await Deno.remove(extractRoot, { recursive: true });
  await cleanup();
});

Deno.test("unzipSafe enforces maxTotalBytes zip-bomb guard", async () => {
  const { root, cleanup } = await setup();
  const { ZipWriter, Uint8ArrayWriter, Reader } = await import(
    "@zip.js/zip.js"
  );
  const big = new Uint8Array(200 * 1024);
  class BigReader extends Reader<Uint8Array> {
    override size = big.length;
    override readUint8Array(index: number, length: number) {
      return big.slice(index, index + length);
    }
  }
  const writer = new ZipWriter(new Uint8ArrayWriter());
  await writer.add("big.bin", new BigReader(big), { level: 0 });
  const data = await writer.close();
  const zipPath = path.join(root, "bomb.zip");
  await Deno.writeFile(zipPath, data);

  const extractRoot = await Deno.makeTempDir({ prefix: "extract-" });
  try {
    await unzipSafe(zipPath, extractRoot, { maxTotalBytes: 100 * 1024 });
    throw new Error("expected ARCHIVE_TOO_LARGE");
  } catch (err) {
    assertEquals((err as AppError).code, "ARCHIVE_TOO_LARGE", String(err));
  }
  await Deno.remove(extractRoot, { recursive: true });
  await cleanup();
});
