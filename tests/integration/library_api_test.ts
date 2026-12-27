import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import { authed, jsonReq, setupTestApp } from "../helpers/deps.ts";
import { makeZip, packManifest } from "../helpers/zipmaker.ts";
import { zipPaths } from "../../src/files/archive.ts";

const UUID_BP = "aaaaaaaa-1111-1111-1111-111111111111";
const UUID_RP = "bbbbbbbb-2222-2222-2222-222222222222";

function multipartBody(
  files: { name: string; content: Uint8Array }[],
  boundary = "testboundary",
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const file of files) {
    const header =
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
    parts.push(encoder.encode(header));
    parts.push(file.content);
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

async function makeMcaddon(dataDir: string): Promise<Uint8Array<ArrayBuffer>> {
  const bpZip = await makeZip({
    "manifest.json": packManifest({
      uuid: UUID_BP,
      name: "LibAddon BP",
      type: "data",
    }),
    "scripts/main.js": "// bp",
  });
  const rpZip = await makeZip({
    "manifest.json": packManifest({
      uuid: UUID_RP,
      name: "LibAddon RP",
      type: "resources",
    }),
  });
  const staging = await Deno.makeTempDir({ prefix: "mbsm-addon-stage-" });
  try {
    await Deno.writeFile(path.join(staging, "bp.mcpack"), bpZip);
    await Deno.writeFile(path.join(staging, "rp.mcpack"), rpZip);
    const dest = path.join(dataDir, `outer-${crypto.randomUUID()}.zip`);
    await zipPaths(staging, ["bp.mcpack", "rp.mcpack"], dest);
    const bytes = await Deno.readFile(dest);
    await Deno.remove(dest).catch(() => {});
    return bytes as Uint8Array<ArrayBuffer>;
  } finally {
    await Deno.remove(staging, { recursive: true }).catch(() => {});
  }
}

async function uploadToLibrary(
  app: unknown,
  cookie: string,
  name: string,
  content: Uint8Array,
): Promise<{ id: string; kind: string; [k: string]: unknown }> {
  const { body, contentType } = multipartBody([{ name, content }]);
  const res = await (app as {
    request: (p: string, i?: RequestInit) => Promise<Response>;
  }).request("/api/library/upload", {
    method: "POST",
    headers: { cookie, "content-type": contentType },
    body,
  });
  assertEquals(res.status, 201);
  const json = await res.json();
  return json.items[0];
}

Deno.test("library api integration", async (t) => {
  const deps = await setupTestApp();
  const { app, dataDir } = deps;
  const cookie = await deps.loginCookie();

  let addonId = "";
  let worldItemId = "";
  let serverId = "";

  await t.step("upload .mcaddon and .mcworld", async () => {
    const addonBytes = await makeMcaddon(dataDir);
    const addon = await uploadToLibrary(
      app,
      cookie,
      "cool.mcaddon",
      addonBytes,
    );
    assertEquals(addon.kind, "addon");
    assertEquals(addon.packType, "BP+RP");
    assertEquals((addon.packs as unknown[]).length, 2);
    addonId = addon.id as string;

    const worldZip = await makeZip({
      "level.dat": "leveldata",
      "levelname.txt": "Library World",
    });
    const world = await uploadToLibrary(
      app,
      cookie,
      "libworld.mcworld",
      worldZip,
    );
    assertEquals(world.kind, "world");
    assertEquals(world.name, "Library World");
    assertEquals(world.defaultEnabled, false);
    worldItemId = world.id as string;
  });

  await t.step("list and filter items", async () => {
    const res = await app.request("/api/library", authed(cookie));
    assertEquals(res.status, 200);
    const json = await res.json();
    assertEquals(json.items.length, 2);

    const res2 = await app.request("/api/library?kind=addon", authed(cookie));
    const json2 = await res2.json();
    assertEquals(json2.items.length, 1);
    assertEquals(json2.items[0].kind, "addon");
  });

  await t.step("update defaultEnabled and download roundtrip", async () => {
    const res = await app.request(
      `/api/library/${addonId}`,
      jsonReq(cookie, { defaultEnabled: true, description: "updated desc" }, {
        method: "PUT",
      }),
    );
    assertEquals(res.status, 200);
    const json = await res.json();
    assertEquals(json.item.defaultEnabled, true);
    assertEquals(json.item.description, "updated desc");

    const dl = await app.request(
      `/api/library/${addonId}/download`,
      authed(cookie),
    );
    assertEquals(dl.status, 200);
    assert(dl.headers.get("content-disposition")?.includes("cool.mcaddon"));
    const bytes = new Uint8Array(await dl.arrayBuffer());
    // valid zip: starts with PK
    assertEquals(bytes[0], 0x50);
    assertEquals(bytes[1], 0x4b);
  });

  await t.step("create server auto-provisions default addon", async () => {
    const res = await app.request(
      "/api/servers",
      jsonReq(cookie, { name: "DefaultAddonServer" }, { method: "POST" }),
    );
    assertEquals(res.status, 201);
    const body = await res.json();
    serverId = body.server.id;
    const serverDir = path.join(dataDir, "servers", serverId);

    // pack folders installed
    const bpEntries = [];
    for await (
      const e of Deno.readDir(path.join(serverDir, "behavior_packs"))
    ) bpEntries.push(e.name);
    assertEquals(bpEntries.length, 1);
    const rpEntries = [];
    for await (
      const e of Deno.readDir(path.join(serverDir, "resource_packs"))
    ) rpEntries.push(e.name);
    assertEquals(rpEntries.length, 1);

    // world packs json enabled for default world
    const worldBp = JSON.parse(
      await Deno.readTextFile(
        path.join(
          serverDir,
          "worlds",
          "Bedrock level",
          "world_behavior_packs.json",
        ),
      ),
    );
    assertEquals(worldBp.length, 1);
    assertEquals(worldBp[0].pack_id, UUID_BP);
    const worldRp = JSON.parse(
      await Deno.readTextFile(
        path.join(
          serverDir,
          "worlds",
          "Bedrock level",
          "world_resource_packs.json",
        ),
      ),
    );
    assertEquals(worldRp[0].pack_id, UUID_RP);
  });

  await t.step("deploy addon disable/enable/remove cycle", async () => {
    const serverDir = path.join(dataDir, "servers", serverId);
    const bpFile = path.join(
      serverDir,
      "worlds",
      "Bedrock level",
      "world_behavior_packs.json",
    );

    const deploy = async (action: string) => {
      const res = await app.request(
        `/api/library/${addonId}/deploy`,
        jsonReq(cookie, { serverIds: [serverId], action }, { method: "POST" }),
      );
      assertEquals(res.status, 200);
      const json = await res.json();
      assertEquals(json.results.length, 1);
      assertEquals(json.results[0].ok, true, json.results[0].error ?? "");
    };

    await deploy("disable");
    assertEquals(JSON.parse(await Deno.readTextFile(bpFile)).length, 0);

    await deploy("enable");
    assertEquals(JSON.parse(await Deno.readTextFile(bpFile)).length, 1);

    await deploy("remove");
    const bpGone = await Deno.stat(path.join(serverDir, "behavior_packs"))
      .catch(() => null);
    const bpLeft: string[] = [];
    if (bpGone) {
      for await (
        const e of Deno.readDir(path.join(serverDir, "behavior_packs"))
      ) bpLeft.push(e.name);
    }
    assertEquals(bpLeft.length, 0);

    await deploy("install_enable");
    const entries = JSON.parse(await Deno.readTextFile(bpFile));
    assertEquals(entries.length, 1);
    assertEquals(entries[0].pack_id, UUID_BP);
  });

  await t.step(
    "create server with libraryWorldId boots into that world",
    async () => {
      const res = await app.request(
        "/api/servers",
        jsonReq(cookie, { name: "WorldServer", libraryWorldId: worldItemId }, {
          method: "POST",
        }),
      );
      assertEquals(res.status, 201);
      const body = await res.json();
      const id = body.server.id;
      const serverDir = path.join(dataDir, "servers", id);
      const props = await Deno.readTextFile(
        path.join(serverDir, "server.properties"),
      );
      assert(props.includes("level-name=Library World"));
      const worldDirStat = await Deno.stat(
        path.join(serverDir, "worlds", "Library World", "level.dat"),
      ).catch(() => null);
      assert(worldDirStat?.isFile);
      // world folder packs json also written for default addons targeting active world
      const worldBp = JSON.parse(
        await Deno.readTextFile(
          path.join(
            serverDir,
            "worlds",
            "Library World",
            "world_behavior_packs.json",
          ),
        ),
      );
      assertEquals(worldBp[0].pack_id, UUID_BP);
    },
  );

  await t.step(
    "deploy world with activate restarts running server",
    async () => {
      // serverId is running (autoStart default true)
      const res = await app.request(
        `/api/library/${worldItemId}/deploy`,
        jsonReq(cookie, { serverIds: [serverId], activate: true }, {
          method: "POST",
        }),
      );
      assertEquals(res.status, 200);
      const json = await res.json();
      assertEquals(json.results[0].ok, true, json.results[0].error ?? "");
      assertEquals(json.results[0].worldName, "Library World");
      assertEquals(json.results[0].restarted, true);

      const serverDir = path.join(dataDir, "servers", serverId);
      const props = await Deno.readTextFile(
        path.join(serverDir, "server.properties"),
      );
      assert(props.includes("level-name=Library World"));
    },
  );

  await t.step("world download and save-to-library roundtrip", async () => {
    const dl = await app.request(
      `/api/servers/${serverId}/worlds/${
        encodeURIComponent("Library World")
      }/download`,
      authed(cookie),
    );
    assertEquals(dl.status, 200);
    assert(dl.headers.get("content-disposition")?.includes(".mcworld"));
    const bytes = new Uint8Array(await dl.arrayBuffer());
    assertEquals(bytes[0], 0x50);
    assertEquals(bytes[1], 0x4b);

    const save = await app.request(
      `/api/servers/${serverId}/worlds/${
        encodeURIComponent("Library World")
      }/save-to-library`,
      jsonReq(cookie, { name: "Saved Copy" }, { method: "POST" }),
    );
    assertEquals(save.status, 201);
    const saveJson = await save.json();
    assertEquals(saveJson.item.kind, "world");
    assertEquals(saveJson.item.name, "Saved Copy");
    assert(saveJson.item.sizeBytes > 0);
  });

  await t.step("delete removes row and file", async () => {
    const before = await app.request("/api/library?kind=world", authed(cookie));
    const beforeJson = await before.json();
    const count = beforeJson.items.length;

    const res = await app.request(
      `/api/library/${worldItemId}`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(res.status, 200);

    const after = await app.request("/api/library?kind=world", authed(cookie));
    const afterJson = await after.json();
    assertEquals(afterJson.items.length, count - 1);

    const libDir = path.join(dataDir, "library");
    const files: string[] = [];
    for await (const e of Deno.readDir(libDir)) files.push(e.name);
    assert(!files.some((f) => f.startsWith(worldItemId)));
  });

  await deps.cleanup();
});
