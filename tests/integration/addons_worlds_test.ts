import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import { authed, jsonReq, setupTestApp } from "../helpers/deps.ts";
import { makeZip, packManifest } from "../helpers/zipmaker.ts";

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

function uploadReq(
  cookie: string,
  body: Uint8Array<ArrayBuffer>,
  contentType: string,
): RequestInit {
  const headers = new Headers({ cookie, "content-type": contentType });
  return { method: "POST", headers, body };
}

const UUID_BP = "aaaaaaaa-1111-1111-1111-111111111111";
const UUID_RP = "bbbbbbbb-2222-2222-2222-222222222222";
const UUID_ADDON_BP = "cccccccc-3333-3333-3333-333333333333";
const UUID_ADDON_RP = "dddddddd-4444-4444-4444-444444444444";

Deno.test("addons + worlds integration", async (t) => {
  const deps = await setupTestApp();
  const { app, dataDir, mock } = deps;
  const cookie = await deps.loginCookie();
  const id = await createServer(app, cookie, "AddonServer");
  const serverDir = path.join(dataDir, "servers", id);

  // upload .mcpack BP with JSONC comments/trailing commas
  await t.step("upload .mcpack behavior pack (JSONC)", async () => {
    const zip = await makeZip({
      "manifest.json": packManifest({
        uuid: UUID_BP,
        name: "LinkedPack BP",
        type: "data",
        deps: [UUID_RP],
        jsonc: true,
      }),
      "scripts/main.js": "// behavior script",
    });
    const { body, contentType } = multipartBody([{
      name: "linked_bp.mcpack",
      content: zip,
    }]);
    const res = await app.request(
      `/api/servers/${id}/addons/upload`,
      uploadReq(cookie, body, contentType),
    );
    assertEquals(res.status, 201);
    const json = await res.json();
    assertEquals(json.results[0].kind, "addon");
    assertEquals(json.results[0].installed[0].type, "BP");
    assertEquals(json.results[0].installed[0].uuid, UUID_BP);
  });

  // upload linked RP .mcpack
  await t.step("upload linked resource pack .mcpack", async () => {
    const zip = await makeZip({
      "manifest.json": packManifest({
        uuid: UUID_RP,
        name: "LinkedPack RP",
        type: "resources",
      }),
    });
    const { body, contentType } = multipartBody([{
      name: "linked_rp.mcpack",
      content: zip,
    }]);
    const res = await app.request(
      `/api/servers/${id}/addons/upload`,
      uploadReq(cookie, body, contentType),
    );
    assertEquals(res.status, 201);
  });

  await t.step("GET addons pairs BP+RP", async () => {
    const res = await app.request(`/api/servers/${id}/addons`, authed(cookie));
    assertEquals(res.status, 200);
    const json = await res.json();
    const linked = json.addons.find((a: { type: string }) =>
      a.type === "BP+RP"
    );
    assert(linked, "expected BP+RP pair");
    assertEquals(linked.bp.uuid, UUID_BP);
    assertEquals(linked.rp.uuid, UUID_RP);
    assertEquals(linked.enabled, false);
    assertEquals(json.activeWorld, "Bedrock level");
  });

  // upload .mcaddon with nested .mcpack files in subdirectories
  await t.step("upload .mcaddon with nested mcpacks", async () => {
    const innerBp = await makeZip({
      "manifest.json": packManifest({
        uuid: UUID_ADDON_BP,
        name: "NestedAddon BP",
        type: "data",
        deps: [UUID_ADDON_RP],
      }),
    });
    const innerRp = await makeZip({
      "manifest.json": packManifest({
        uuid: UUID_ADDON_RP,
        name: "NestedAddon RP",
        type: "resources",
      }),
    });
    // embed inner zips as binary entries — use ZipWriter with Uint8ArrayReader
    const { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter, configure } =
      await import("@zip.js/zip.js");
    configure({ useWebWorkers: false });
    const writer = new ZipWriter(new Uint8ArrayWriter());
    await writer.add(
      "packs/behavior/nested_bp.mcpack",
      new Uint8ArrayReader(innerBp),
    );
    await writer.add(
      "packs/resource/deep/nested_rp.mcpack",
      new Uint8ArrayReader(innerRp),
    );
    const outer = await writer.close();
    const bytes = new Uint8Array(
      outer.buffer.slice(outer.byteOffset, outer.byteOffset + outer.byteLength),
    ) as Uint8Array<ArrayBuffer>;

    const { body, contentType } = multipartBody([{
      name: "nested.mcaddon",
      content: bytes,
    }]);
    const res = await app.request(
      `/api/servers/${id}/addons/upload`,
      uploadReq(cookie, body, contentType),
    );
    assertEquals(res.status, 201);
    const json = await res.json();
    assertEquals(json.results[0].kind, "addon");
    assertEquals(json.results[0].installed.length, 2);
  });

  await t.step("nested addon appears paired", async () => {
    const res = await app.request(`/api/servers/${id}/addons`, authed(cookie));
    const json = await res.json();
    const nested = json.addons.find((a: { bp?: { uuid: string } }) =>
      a.bp?.uuid === UUID_ADDON_BP
    );
    assert(nested, "nested addon present");
    assertEquals(nested.type, "BP+RP");
  });

  await t.step("toggle addon on with explicit body", async () => {
    const res = await app.request(
      `/api/servers/${id}/addons/${UUID_BP}/toggle`,
      jsonReq(cookie, { enabled: true }, { method: "POST" }),
    );
    assertEquals(res.status, 200);
    const json = await res.json();
    assertEquals(json.addon.enabled, true);
    const worldDir = path.join(serverDir, "worlds", "Bedrock level");
    const bpJson = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
    );
    const rpJson = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_resource_packs.json")),
    );
    assert(bpJson.some((e: { pack_id: string }) => e.pack_id === UUID_BP));
    assert(rpJson.some((e: { pack_id: string }) => e.pack_id === UUID_RP));
  });

  await t.step("toggle addon off with empty body", async () => {
    const res = await app.request(
      `/api/servers/${id}/addons/${UUID_BP}/toggle`,
      authed(cookie, { method: "POST" }),
    );
    assertEquals(res.status, 200);
    const json = await res.json();
    assertEquals(json.addon.enabled, false);
    const worldDir = path.join(serverDir, "worlds", "Bedrock level");
    const bpJson = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
    );
    assert(!bpJson.some((e: { pack_id: string }) => e.pack_id === UUID_BP));
  });

  await t.step("toggle 404 unknown addon", async () => {
    const res = await app.request(
      `/api/servers/${id}/addons/no-such-addon/toggle`,
      authed(cookie, { method: "POST" }),
    );
    assertEquals(res.status, 404);
  });

  await t.step("delete addon removes dirs", async () => {
    const res = await app.request(
      `/api/servers/${id}/addons/${UUID_ADDON_BP}`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(res.status, 200);
    const list =
      await (await app.request(`/api/servers/${id}/addons`, authed(cookie)))
        .json();
    assert(
      !list.addons.some((a: { bp?: { uuid: string } }) =>
        a.bp?.uuid === UUID_ADDON_BP
      ),
    );
  });

  await t.step("upload .mcworld", async () => {
    const zip = await makeZip({
      "levelname.txt": "CustomWorld",
      "level.dat": "fake-level-data",
      "db/000001.ldb": "chunkdata",
    });
    const { body, contentType } = multipartBody([{
      name: "custom.mcworld",
      content: zip,
    }]);
    const res = await app.request(
      `/api/servers/${id}/addons/upload`,
      uploadReq(cookie, body, contentType),
    );
    assertEquals(res.status, 201);
    const json = await res.json();
    assertEquals(json.results[0].kind, "world");
    assertEquals(json.results[0].worldName, "CustomWorld");
  });

  await t.step("upload .mctemplate with nested dir", async () => {
    const zip = await makeZip({
      "TemplateRoot/levelname.txt": "TemplWorld",
      "TemplateRoot/level.dat": "data",
    });
    const { body, contentType } = multipartBody([{
      name: "tmpl.mctemplate",
      content: zip,
    }]);
    const res = await app.request(
      `/api/servers/${id}/addons/upload`,
      uploadReq(cookie, body, contentType),
    );
    assertEquals(res.status, 201);
    const json = await res.json();
    assertEquals(json.results[0].worldName, "TemplWorld");
  });

  await t.step("worlds listed with metadata", async () => {
    const res = await app.request(`/api/servers/${id}/worlds`, authed(cookie));
    assertEquals(res.status, 200);
    const json = await res.json();
    assertEquals(json.activeWorld, "Bedrock level");
    const custom = json.worlds.find((w: { name: string }) =>
      w.name === "CustomWorld"
    );
    assert(custom, "CustomWorld present");
    assertEquals(custom.displayName, "CustomWorld");
    assert(custom.sizeBytes > 0);
    assertEquals(custom.active, false);
  });

  await t.step("deleting active world is 409 WORLD_ACTIVE", async () => {
    const res = await app.request(
      `/api/servers/${id}/worlds/${encodeURIComponent("Bedrock level")}`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(res.status, 409);
    const json = await res.json();
    assertEquals(json.code, "WORLD_ACTIVE");
  });

  await t.step(
    "enable world updates properties + restarts container",
    async () => {
      // ensure server is running
      await app.request(
        `/api/servers/${id}/start`,
        authed(cookie, { method: "POST" }),
      );
      const before =
        mock.transitions.filter((tr) => tr.action === "restart").length;
      const res = await app.request(
        `/api/servers/${id}/worlds/CustomWorld/enable`,
        authed(cookie, { method: "POST" }),
      );
      assertEquals(res.status, 200);
      const json = await res.json();
      assertEquals(json.world, "CustomWorld");
      assertEquals(json.restarted, true);
      const after =
        mock.transitions.filter((tr) => tr.action === "restart").length;
      assert(after > before, "container restart recorded");
      const props = await Deno.readTextFile(
        path.join(serverDir, "server.properties"),
      );
      assert(props.includes("level-name=CustomWorld"));
    },
  );

  await t.step("active world is now CustomWorld", async () => {
    const res = await app.request(`/api/servers/${id}/worlds`, authed(cookie));
    const json = await res.json();
    assertEquals(json.activeWorld, "CustomWorld");
  });

  await t.step("delete now-inactive world succeeds", async () => {
    const res = await app.request(
      `/api/servers/${id}/worlds/${encodeURIComponent("Bedrock level")}`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(res.status, 200);
    const gone = await Deno.stat(
      path.join(serverDir, "worlds", "Bedrock level"),
    ).catch(() => null);
    assertEquals(gone, null);
  });

  await t.step(
    "force-delete active world on running server stops, deletes, restarts",
    async () => {
      // active world is CustomWorld; server is running from the enable step
      const stopsBefore =
        mock.transitions.filter((tr) => tr.action === "stop").length;
      const startsBefore =
        mock.transitions.filter((tr) => tr.action === "start").length;
      const res = await app.request(
        `/api/servers/${id}/worlds/CustomWorld?force=true`,
        authed(cookie, { method: "DELETE" }),
      );
      assertEquals(res.status, 200);
      const json = await res.json();
      assertEquals(json.ok, true);
      assertEquals(json.deletedActive, true);
      assertEquals(json.restarted, true);
      const gone = await Deno.stat(
        path.join(serverDir, "worlds", "CustomWorld"),
      ).catch(() => null);
      assertEquals(gone, null);
      const stopsAfter =
        mock.transitions.filter((tr) => tr.action === "stop").length;
      const startsAfter =
        mock.transitions.filter((tr) => tr.action === "start").length;
      assert(stopsAfter > stopsBefore, "container stop recorded");
      assert(startsAfter > startsBefore, "container start recorded");
    },
  );

  await t.step(
    "force-delete active world on stopped server does not start it",
    async () => {
      // make TemplWorld the active world, then stop the server
      await app.request(
        `/api/servers/${id}/worlds/TemplWorld/enable`,
        authed(cookie, { method: "POST" }),
      );
      await app.request(
        `/api/servers/${id}/stop`,
        authed(cookie, { method: "POST" }),
      );
      const startsBefore =
        mock.transitions.filter((tr) => tr.action === "start").length;
      const res = await app.request(
        `/api/servers/${id}/worlds/TemplWorld?force=true`,
        authed(cookie, { method: "DELETE" }),
      );
      assertEquals(res.status, 200);
      const json = await res.json();
      assertEquals(json.ok, true);
      assertEquals(json.deletedActive, true);
      assertEquals(json.restarted, false);
      const gone = await Deno.stat(
        path.join(serverDir, "worlds", "TemplWorld"),
      ).catch(() => null);
      assertEquals(gone, null);
      const startsAfter =
        mock.transitions.filter((tr) => tr.action === "start").length;
      assertEquals(startsAfter, startsBefore);
    },
  );

  await t.step("enable nonexistent world is 404", async () => {
    const res = await app.request(
      `/api/servers/${id}/worlds/NoSuchWorld/enable`,
      authed(cookie, { method: "POST" }),
    );
    assertEquals(res.status, 404);
  });

  await t.step("unsupported extension rejected", async () => {
    const zip = await makeZip({ "x.txt": "x" });
    const { body, contentType } = multipartBody([{
      name: "evil.exe",
      content: zip,
    }]);
    const res = await app.request(
      `/api/servers/${id}/addons/upload`,
      uploadReq(cookie, body, contentType),
    );
    assertEquals(res.status, 400);
  });
});
