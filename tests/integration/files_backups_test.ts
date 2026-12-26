import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import { authed, jsonReq, setupTestApp } from "../helpers/deps.ts";

async function createServer(
  app: unknown,
  cookie: string,
  name: string,
): Promise<string> {
  const res = await (app as {
    request: (p: string, i?: RequestInit) => Promise<Response>;
  }).request(
    "/api/servers",
    jsonReq(cookie, { name }, { method: "POST" }),
  );
  assertEquals(res.status, 201);
  const body = await res.json();
  return body.server.id as string;
}

function multipartBody(
  files: { name: string; content: string | Uint8Array }[],
  boundary = "testboundary",
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const file of files) {
    const header =
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
    parts.push(encoder.encode(header));
    parts.push(
      typeof file.content === "string"
        ? encoder.encode(file.content)
        : file.content,
    );
    parts.push(encoder.encode("\r\n"));
  }
  parts.push(encoder.encode(`--${boundary}--\r\n`));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const body = new Uint8Array(new ArrayBuffer(total));
  let off = 0;
  for (const p of parts) {
    body.set(p, off);
    off += p.length;
  }
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

Deno.test("file manager flows", async (t) => {
  const deps = await setupTestApp();
  const { app, dataDir } = deps;
  const cookie = await deps.loginCookie();
  const id = await createServer(app, cookie, "FileServer");
  const serverDir = path.join(dataDir, "servers", id);

  await t.step("folder creation + listing", async () => {
    const mk = await app.request(
      `/api/servers/${id}/files/folder`,
      jsonReq(cookie, { path: "worlds/testworld" }, { method: "POST" }),
    );
    assertEquals(mk.status, 201);
    await mk.text();
    const res = await app.request(
      `/api/servers/${id}/files?path=worlds`,
      authed(cookie),
    );
    assertEquals(res.status, 200);
    const body = await res.json();
    assert(body.entries.some((e: { name: string }) => e.name === "testworld"));
  });

  await t.step("write + read content round trip", async () => {
    const put = await app.request(
      `/api/servers/${id}/files/content`,
      jsonReq(cookie, { path: "notes/hello.txt", content: "hello world" }, {
        method: "PUT",
      }),
    );
    assertEquals(put.status, 200);
    await put.text();
    const get = await app.request(
      `/api/servers/${id}/files/content?path=notes/hello.txt`,
      authed(cookie),
    );
    const body = await get.json();
    assertEquals(body.content, "hello world");
  });

  await t.step("streaming multi-file upload", async () => {
    const { body, contentType } = multipartBody([
      { name: "a.txt", content: "aaa" },
      { name: "b.txt", content: "bbbb" },
    ]);
    const res = await app.request(
      `/api/servers/${id}/files/upload?path=uploads`,
      authed(cookie, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body,
      }),
    );
    assertEquals(res.status, 201);
    const json = await res.json();
    assertEquals(json.files.sort(), ["a.txt", "b.txt"]);
    assertEquals(
      await Deno.readTextFile(path.join(serverDir, "uploads", "a.txt")),
      "aaa",
    );
    assertEquals(
      await Deno.readTextFile(path.join(serverDir, "uploads", "b.txt")),
      "bbbb",
    );
  });

  await t.step("upload to root with ?path=/ works", async () => {
    const { body, contentType } = multipartBody([{
      name: "root-file.txt",
      content: "rooted",
    }]);
    const res = await app.request(
      `/api/servers/${id}/files/upload?path=${encodeURIComponent("/")}`,
      authed(cookie, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body,
      }),
    );
    assertEquals(res.status, 201);
    await res.text();
    assertEquals(
      await Deno.readTextFile(path.join(serverDir, "root-file.txt")),
      "rooted",
    );
  });

  await t.step("upload size limit returns 413 and cleans .tmp", async () => {
    const big = new Uint8Array(1024 * 1024); // 1 MB > 4 KB limit set below
    void big;
    // reconfigure: create a fresh app with tiny upload cap
    const smallDeps = await setupTestApp({ MAX_UPLOAD_MB: "1" });
    const smallCookie = await smallDeps.loginCookie();
    const smallId = await createServer(
      smallDeps.app,
      smallCookie,
      "SmallUpload",
    );
    // 2 MB upload over 1 MB cap
    const chunk = new Uint8Array(2 * 1024 * 1024);
    const { body, contentType } = multipartBody([{
      name: "big.bin",
      content: chunk,
    }]);
    const res = await smallDeps.app.request(
      `/api/servers/${smallId}/files/upload?path=.`,
      authed(smallCookie, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body,
      }),
    );
    assertEquals(res.status, 413);
    assertEquals((await res.json()).code, "UPLOAD_TOO_LARGE");
    const tmpEntries = [];
    try {
      for await (
        const entry of Deno.readDir(path.join(smallDeps.dataDir, ".tmp"))
      ) {
        if (entry.name.endsWith(".upload")) tmpEntries.push(entry.name);
      }
    } catch {
      // .tmp may not exist
    }
    assertEquals(tmpEntries.length, 0, "staged temp files must be cleaned up");
    await smallDeps.cleanup();
  });

  await t.step("rename", async () => {
    const res = await app.request(
      `/api/servers/${id}/files/rename`,
      jsonReq(cookie, { from: "notes/hello.txt", to: "notes/renamed.txt" }, {
        method: "POST",
      }),
    );
    assertEquals(res.status, 200);
    await res.text();
    assertEquals(
      await Deno.readTextFile(path.join(serverDir, "notes", "renamed.txt")),
      "hello world",
    );
  });

  await t.step("zip + unzip round trip", async () => {
    const zip = await app.request(
      `/api/servers/${id}/files/zip`,
      jsonReq(cookie, {
        paths: ["uploads"],
        outputPath: "archives/uploads.zip",
      }, { method: "POST" }),
    );
    assertEquals(zip.status, 201);
    await zip.text();
    const stat = await Deno.stat(
      path.join(serverDir, "archives", "uploads.zip"),
    );
    assert(stat.size > 0);

    // delete originals, unzip again
    await Deno.remove(path.join(serverDir, "uploads"), { recursive: true });
    const unzip = await app.request(
      `/api/servers/${id}/files/unzip`,
      jsonReq(cookie, { path: "archives/uploads.zip" }, { method: "POST" }),
    );
    assertEquals(unzip.status, 200);
    const body = await unzip.json();
    assertEquals(body.extractedCount, 2);
    assertEquals(
      await Deno.readTextFile(
        path.join(serverDir, "archives", "uploads", "a.txt"),
      ),
      "aaa",
    );
  });

  await t.step("download streaming with headers", async () => {
    const res = await app.request(
      `/api/servers/${id}/files/download?path=notes/renamed.txt`,
      authed(cookie),
    );
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("content-length"), "11");
    assert(res.headers.get("content-disposition")?.includes("renamed.txt"));
    assertEquals(await res.text(), "hello world");
  });

  await t.step("path traversal blocked", async () => {
    const res = await app.request(
      `/api/servers/${id}/files/content?path=../../manager.db`,
      authed(cookie),
    );
    assertEquals(res.status, 400);
    assertEquals((await res.json()).code, "PATH_ESCAPE");
  });

  await t.step("root delete rejected, file delete works", async () => {
    const rootDel = await app.request(
      `/api/servers/${id}/files?path=.`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(rootDel.status, 400);
    await rootDel.text();
    const del = await app.request(
      `/api/servers/${id}/files?path=notes/renamed.txt`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(del.status, 200);
    await del.text();
  });

  await deps.cleanup();
});

Deno.test("backup restore round-trip stops and restarts container", async () => {
  const deps = await setupTestApp();
  const { app, mock, dataDir } = deps;
  const cookie = await deps.loginCookie();
  const id = await createServer(app, cookie, "BackupServer");
  const serverDir = path.join(dataDir, "servers", id);

  // seed the default world
  const worldDir = path.join(serverDir, "worlds", "Bedrock level");
  await Deno.mkdir(worldDir, { recursive: true });
  await Deno.writeTextFile(path.join(worldDir, "levelname.txt"), "original");

  // create backup
  const create = await app.request(
    `/api/servers/${id}/backups`,
    jsonReq(cookie, {}, { method: "POST" }),
  );
  assertEquals(create.status, 201);
  const { backup } = await create.json();
  assertEquals(backup.worldName, "Bedrock level");
  assert(backup.size > 0);

  // list backups
  const list = await app.request(`/api/servers/${id}/backups`, authed(cookie));
  const listBody = await list.json();
  assertEquals(listBody.backups.length, 1);
  assertEquals(listBody.backups[0].id, backup.id);

  // mutate world
  await Deno.writeTextFile(path.join(worldDir, "levelname.txt"), "corrupted");

  const containerId = [...mock.containers.values()][0].id;
  assertEquals(mock.containers.get(containerId)!.running, true);

  // restore
  const restore = await app.request(
    `/api/servers/${id}/backups/${backup.id}/restore`,
    authed(cookie, { method: "POST" }),
  );
  assertEquals(restore.status, 200);
  const restoreBody = await restore.json();
  assertEquals(restoreBody.world, "Bedrock level");

  // container was stopped and restarted during the restore
  assertEquals(mock.containers.get(containerId)!.running, true);
  const transitions = mock.transitions.filter((t) => t.id === containerId).map((
    t,
  ) => t.action);
  assert(transitions.includes("stop"), `expected stop in ${transitions}`);
  assert(transitions.includes("start"), `expected start in ${transitions}`);
  assert(
    transitions.lastIndexOf("start") > transitions.indexOf("stop"),
    "start must come after stop",
  );
  // world content reverted
  assertEquals(
    await Deno.readTextFile(path.join(worldDir, "levelname.txt")),
    "original",
  );

  // restore also succeeds when the server's worlds/ directory is missing entirely:
  // recreate a backup from current state, delete worlds/, restore again
  const create2 = await app.request(
    `/api/servers/${id}/backups`,
    jsonReq(cookie, {}, { method: "POST" }),
  );
  assertEquals(create2.status, 201);
  const { backup: backup2 } = await create2.json();
  await Deno.remove(path.join(serverDir, "worlds"), { recursive: true });
  const restore2 = await app.request(
    `/api/servers/${id}/backups/${backup2.id}/restore`,
    authed(cookie, { method: "POST" }),
  );
  assertEquals(restore2.status, 200);
  await restore2.text();
  assertEquals(
    await Deno.readTextFile(
      path.join(serverDir, "worlds", "Bedrock level", "levelname.txt"),
    ),
    "original",
  );

  // delete backups
  for (const b of [backup, backup2]) {
    const del = await app.request(
      `/api/servers/${id}/backups/${b.id}`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(del.status, 200);
    await del.text();
  }
  const list2 =
    await (await app.request(`/api/servers/${id}/backups`, authed(cookie)))
      .json();
  assertEquals(list2.backups.length, 0);

  await deps.cleanup();
});

Deno.test("player endpoints command/list/kick/ban/op/deop", async () => {
  const deps = await setupTestApp();
  const { app, mock, dataDir } = deps;
  const cookie = await deps.loginCookie();
  const id = await createServer(app, cookie, "PlayerServer");

  const commands: string[] = [];
  mock.execScript = (cmd) => {
    commands.push(cmd.join(" "));
    if (cmd[1] === "list") {
      return {
        exitCode: 0,
        output: "There are 2/10 players online:\nSteve, Mad Max\n",
      };
    }
    return { exitCode: 0, output: "ok\n" };
  };

  // raw command
  const cmd = await app.request(
    `/api/servers/${id}/command`,
    jsonReq(cookie, { command: "say hello" }, { method: "POST" }),
  );
  assertEquals(cmd.status, 200);
  assert(commands.some((c) => c === "send-command say hello"));
  await cmd.text();

  // list players (mcprofile fails in tests -> graceful fallback)
  const list = await app.request(`/api/servers/${id}/players`, authed(cookie));
  assertEquals(list.status, 200);
  const listBody = await list.json();
  assertEquals(listBody.count, 2);
  assertEquals(listBody.players.map((p: { name: string }) => p.name), [
    "Steve",
    "Mad Max",
  ]);

  // kick
  const kick = await app.request(
    `/api/servers/${id}/players/Steve/kick`,
    jsonReq(cookie, { reason: "spamming" }, { method: "POST" }),
  );
  assertEquals(kick.status, 200);
  assert(commands.some((c) => c === 'send-command kick "Steve" spamming'));
  await kick.text();

  // op/deop
  const op = await app.request(
    `/api/servers/${id}/players/Steve/op`,
    authed(cookie, { method: "POST" }),
  );
  assertEquals(op.status, 200);
  assert(commands.some((c) => c === 'send-command op "Steve"'));
  await op.text();
  const deop = await app.request(
    `/api/servers/${id}/players/Steve/deop`,
    authed(cookie, { method: "POST" }),
  );
  assertEquals(deop.status, 200);
  await deop.text();

  // ban: writes banned-players.json and kicks
  const ban = await app.request(
    `/api/servers/${id}/players/Mad Max/ban`,
    jsonReq(cookie, { reason: "griefing" }, { method: "POST" }),
  );
  assertEquals(ban.status, 200);
  await ban.text();
  assert(commands.some((c) => c === 'send-command kick "Mad Max" griefing'));
  const bans = JSON.parse(
    await Deno.readTextFile(
      path.join(dataDir, "servers", id, "banned-players.json"),
    ),
  );
  assertEquals(bans.length, 1);
  assertEquals(bans[0].name, "Mad Max");
  assertEquals(bans[0].reason, "griefing");

  // injection rejected
  const evil = await app.request(
    `/api/servers/${id}/players/${encodeURIComponent('bad"\nname')}/kick`,
    jsonReq(cookie, {}, { method: "POST" }),
  );
  assertEquals(evil.status, 400);
  await evil.text();
  const evilCmd = await app.request(
    `/api/servers/${id}/command`,
    jsonReq(cookie, { command: "say hi\nop hacker" }, { method: "POST" }),
  );
  assertEquals(evilCmd.status, 400);
  await evilCmd.text();

  await deps.cleanup();
});

Deno.test("console websocket end-to-end", async () => {
  const deps = await setupTestApp();
  const { app, mock } = deps;
  const cookie = await deps.loginCookie();
  const id = await createServer(app, cookie, "ConsoleServer");
  const containerId = [...mock.containers.values()][0].id;

  mock.execScript = (cmd) => ({ exitCode: 0, output: `executed: ${cmd[1]}\n` });

  const server = Deno.serve({ hostname: "127.0.0.1", port: 0 }, app.fetch);
  const port = (server.addr as Deno.NetAddr).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 401 without cookie
    const unauth = await fetch(`${base}/api/servers/${id}/console`, {
      headers: { Connection: "Upgrade", Upgrade: "websocket" },
    });
    assertEquals(unauth.status, 401);
    await unauth.text();

    // 403 on origin mismatch
    const mismatch = await fetch(`${base}/api/servers/${id}/console`, {
      headers: {
        Cookie: cookie,
        Origin: "https://evil.example.com",
        Host: `127.0.0.1:${port}`,
      },
    });
    assertEquals(mismatch.status, 403);
    await mismatch.text();

    // Deno's WebSocket client API cannot send cookies, so drive the upgrade over raw TCP.
    // Use raw TCP upgrade for full control
    const conn = await Deno.connect({ hostname: "127.0.0.1", port });
    const key = "dGhlIHNhbXBsZSBub25jZQ==";
    const reqText =
      `GET /api/servers/${id}/console HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\n`;
    await conn.write(new TextEncoder().encode(reqText));
    const buf = new Uint8Array(4096);
    const n = await conn.read(buf);
    const head = new TextDecoder().decode(buf.subarray(0, n ?? 0));
    assert(head.includes("101"), head);

    // push a log line through the mock — console should forward it as a ws frame
    mock.appendLog(containerId, "hello-console\n");
    const n2 = await conn.read(buf);
    assert(n2 !== null && n2 > 0);
    const frame = buf.subarray(0, n2!);
    // parse minimal ws frame: FIN+text(0x81), len
    assertEquals(frame[0] & 0x0f, 1);
    const len = frame[1] & 0x7f;
    const payload = new TextDecoder().decode(frame.subarray(2, 2 + len));
    const parsed = JSON.parse(payload);
    assertEquals(parsed.type, "log");
    assert(parsed.text.includes("hello-console"), payload);

    // send a masked command frame: {"type":"command","command":"list"}
    const msgText = JSON.stringify({ type: "command", command: "list" });
    const msgBytes = new TextEncoder().encode(msgText);
    const mask = new Uint8Array([1, 2, 3, 4]);
    const frameOut = new Uint8Array(2 + 4 + msgBytes.length);
    frameOut[0] = 0x81;
    frameOut[1] = 0x80 | msgBytes.length; // masked
    frameOut.set(mask, 2);
    for (let i = 0; i < msgBytes.length; i++) {
      frameOut[6 + i] = msgBytes[i] ^ mask[i % 4];
    }
    await conn.write(frameOut);

    // read response frame(s) until command:result
    let got = "";
    for (let i = 0; i < 20 && !got.includes("command:result"); i++) {
      const nr = await conn.read(buf);
      if (nr === null) break;
      got += new TextDecoder().decode(buf.subarray(2, nr));
    }
    assert(got.includes("command:result"), got);
    assert(got.includes("executed: list"), got);

    // close frame
    await conn.write(new Uint8Array([0x88, 0x80, 1, 2, 3, 4]));
    conn.close();
  } finally {
    await server.shutdown();
    await deps.cleanup();
  }
});
