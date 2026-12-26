import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import {
  deleteAddon,
  listAddons,
  parseJsonc,
  toggleAddon,
} from "../../src/bedrock/addons.ts";

Deno.test("parseJsonc strips BOM and comments outside strings", () => {
  const text = `\ufeff{
  // line comment
  "name": "test", // trailing
  /* block
     comment */
  "url": "https://example.com/path",
  "tricky": "a/*b*/c",
  "also": "x // y",
}`;
  const parsed = parseJsonc<Record<string, string>>(text);
  assertEquals(parsed.name, "test");
  assertEquals(parsed.url, "https://example.com/path");
  assertEquals(parsed.tricky, "a/*b*/c");
  assertEquals(parsed.also, "x // y");
});

Deno.test("parseJsonc strips trailing commas in objects and arrays", () => {
  const parsed = parseJsonc<{ a: number[]; b: { c: number } }>(
    '{"a": [1, 2, 3,], "b": {"c": 4,},}',
  );
  assertEquals(parsed.a, [1, 2, 3]);
  assertEquals(parsed.b.c, 4);
});

Deno.test("parseJsonc preserves commas and comment-like text inside strings", () => {
  const parsed = parseJsonc<string[]>(
    '["a,b", "not a // comment", "esc\\"/*x*/"]',
  );
  assertEquals(parsed, ["a,b", "not a // comment", 'esc"/*x*/']);
});

Deno.test("parseJsonc rejects invalid JSON", () => {
  for (const bad of ["{", '{"a":}', "not json", '{"a": 1} trailing']) {
    let threw = false;
    try {
      parseJsonc(bad);
    } catch {
      threw = true;
    }
    assert(threw, `expected parse failure for ${bad}`);
  }
});

async function makeServer(): Promise<
  { dir: string; cleanup: () => Promise<void> }
> {
  const dir = await Deno.makeTempDir({ prefix: "addons-test-" });
  await Deno.mkdir(path.join(dir, "behavior_packs"), { recursive: true });
  await Deno.mkdir(path.join(dir, "resource_packs"), { recursive: true });
  await Deno.mkdir(path.join(dir, "worlds", "Bedrock level"), {
    recursive: true,
  });
  return { dir, cleanup: () => Deno.remove(dir, { recursive: true }) };
}

function manifest(
  uuid: string,
  name: string,
  type: string,
  deps: string[] = [],
): string {
  return JSON.stringify({
    format_version: 2,
    header: {
      uuid,
      name,
      description: `${name} desc`,
      version: [1, 2, 3],
    },
    modules: [{ type, uuid: crypto.randomUUID(), version: [1, 2, 3] }],
    ...(deps.length ? { dependencies: deps.map((u) => ({ uuid: u })) } : {}),
  });
}

async function writePack(
  serverDir: string,
  kind: "behavior_packs" | "resource_packs",
  folder: string,
  content: string,
): Promise<void> {
  const dir = path.join(serverDir, kind, folder);
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(path.join(dir, "manifest.json"), content);
}

const UUID_BP = "11111111-1111-1111-1111-111111111111";
const UUID_RP = "22222222-2222-2222-2222-222222222222";
const UUID_BP2 = "33333333-3333-3333-3333-333333333333";
const UUID_RP2 = "44444444-4444-4444-4444-444444444444";
const UUID_SOLO_BP = "55555555-5555-5555-5555-555555555555";
const UUID_SOLO_RP = "66666666-6666-6666-6666-666666666666";

Deno.test("pairs BP+RP via BP dependency reference", async () => {
  const { dir, cleanup } = await makeServer();
  await writePack(
    dir,
    "behavior_packs",
    "packbp",
    manifest(UUID_BP, "MyPack BP", "data", [UUID_RP]),
  );
  await writePack(
    dir,
    "resource_packs",
    "packrp",
    manifest(UUID_RP, "MyPack RP", "resources"),
  );
  const addons = await listAddons(dir, "Bedrock level");
  assertEquals(addons.length, 1);
  assertEquals(addons[0].type, "BP+RP");
  assertEquals(addons[0].enabled, false);
  assertEquals(addons[0].bp?.uuid, UUID_BP);
  assertEquals(addons[0].rp?.uuid, UUID_RP);
  await cleanup();
});

Deno.test("pairs BP+RP via RP dependency reference", async () => {
  const { dir, cleanup } = await makeServer();
  await writePack(
    dir,
    "behavior_packs",
    "packbp",
    manifest(UUID_BP2, "Other BP", "data"),
  );
  await writePack(
    dir,
    "resource_packs",
    "packrp",
    manifest(UUID_RP2, "Other RP", "resources", [UUID_BP2]),
  );
  const addons = await listAddons(dir, "Bedrock level");
  assertEquals(addons.length, 1);
  assertEquals(addons[0].type, "BP+RP");
  await cleanup();
});

Deno.test("pairs by shared normalized name heuristic", async () => {
  const { dir, cleanup } = await makeServer();
  await writePack(
    dir,
    "behavior_packs",
    "bpdir",
    manifest(UUID_BP, "Fancy_BP", "data"),
  );
  await writePack(
    dir,
    "resource_packs",
    "rpdir",
    manifest(UUID_RP, "Fancy_RP", "resources"),
  );
  const addons = await listAddons(dir, "Bedrock level");
  assertEquals(addons.length, 1);
  assertEquals(addons[0].type, "BP+RP");
  await cleanup();
});

Deno.test("standalone BP and RP are separate addons", async () => {
  const { dir, cleanup } = await makeServer();
  await writePack(
    dir,
    "behavior_packs",
    "bpdir",
    manifest(UUID_SOLO_BP, "OnlyBehavior", "data"),
  );
  await writePack(
    dir,
    "resource_packs",
    "rpdir",
    manifest(UUID_SOLO_RP, "OnlyResource", "resources"),
  );
  const addons = await listAddons(dir, "Bedrock level");
  assertEquals(addons.length, 2);
  assertEquals(addons.map((a) => a.type).sort(), ["BP", "RP"]);
  await cleanup();
});

Deno.test("corrupt packs skipped gracefully", async () => {
  const { dir, cleanup } = await makeServer();
  const badDir = path.join(dir, "behavior_packs", "broken");
  await Deno.mkdir(badDir, { recursive: true });
  await Deno.writeTextFile(path.join(badDir, "manifest.json"), "{not json");
  const addons = await listAddons(dir, "Bedrock level");
  assertEquals(addons.length, 0);
  await cleanup();
});

Deno.test("toggleAddon enables and disables BP+RP atomically preserving others", async () => {
  const { dir, cleanup } = await makeServer();
  await writePack(
    dir,
    "behavior_packs",
    "packbp",
    manifest(UUID_BP, "MyPack BP", "data", [UUID_RP]),
  );
  await writePack(
    dir,
    "resource_packs",
    "packrp",
    manifest(UUID_RP, "MyPack RP", "resources"),
  );

  const worldDir = path.join(dir, "worlds", "Bedrock level");
  await Deno.writeTextFile(
    path.join(worldDir, "world_behavior_packs.json"),
    JSON.stringify([{ pack_id: "other-bp", version: [1, 0, 0] }]),
  );
  await Deno.writeTextFile(
    path.join(worldDir, "world_resource_packs.json"),
    JSON.stringify([{ pack_id: "other-rp", version: [1, 0, 0] }]),
  );

  const enabled = await toggleAddon(dir, "Bedrock level", UUID_BP, true);
  assertEquals(enabled.enabled, true);
  let bpJson = JSON.parse(
    await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
  );
  let rpJson = JSON.parse(
    await Deno.readTextFile(path.join(worldDir, "world_resource_packs.json")),
  );
  assertEquals(bpJson.length, 2);
  assert(bpJson.some((e: { pack_id: string }) => e.pack_id === UUID_BP));
  assert(bpJson.some((e: { pack_id: string }) => e.pack_id === "other-bp"));
  assertEquals(rpJson.length, 2);
  assert(rpJson.some((e: { pack_id: string }) => e.pack_id === UUID_RP));

  // toggle off (no explicit desired state)
  const disabled = await toggleAddon(dir, "Bedrock level", UUID_RP);
  assertEquals(disabled.enabled, false);
  bpJson = JSON.parse(
    await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
  );
  rpJson = JSON.parse(
    await Deno.readTextFile(path.join(worldDir, "world_resource_packs.json")),
  );
  assertEquals(bpJson.length, 1);
  assertEquals(bpJson[0].pack_id, "other-bp");
  assertEquals(rpJson.length, 1);
  assertEquals(rpJson[0].pack_id, "other-rp");
  await cleanup();
});

Deno.test("toggleAddon 404 for unknown addon", async () => {
  const { dir, cleanup } = await makeServer();
  try {
    await toggleAddon(dir, "Bedrock level", "missing");
    throw new Error("should throw");
  } catch (err) {
    assertEquals((err as { status: number }).status, 404);
  }
  await cleanup();
});

Deno.test("deleteAddon removes dirs and prunes world json", async () => {
  const { dir, cleanup } = await makeServer();
  await writePack(
    dir,
    "behavior_packs",
    "packbp",
    manifest(UUID_BP, "MyPack BP", "data", [UUID_RP]),
  );
  await writePack(
    dir,
    "resource_packs",
    "packrp",
    manifest(UUID_RP, "MyPack RP", "resources"),
  );
  await toggleAddon(dir, "Bedrock level", UUID_BP, true);

  await deleteAddon(dir, "Bedrock level", UUID_BP);
  const bpGone = await Deno.stat(path.join(dir, "behavior_packs", "packbp"))
    .catch(() => null);
  const rpGone = await Deno.stat(path.join(dir, "resource_packs", "packrp"))
    .catch(() => null);
  assertEquals(bpGone, null);
  assertEquals(rpGone, null);
  const worldDir = path.join(dir, "worlds", "Bedrock level");
  const bpJson = JSON.parse(
    await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
  );
  const rpJson = JSON.parse(
    await Deno.readTextFile(path.join(worldDir, "world_resource_packs.json")),
  );
  assertEquals(bpJson.length, 0);
  assertEquals(rpJson.length, 0);
  // 404 on second delete
  try {
    await deleteAddon(dir, "Bedrock level", UUID_BP);
    throw new Error("should throw");
  } catch (err) {
    assertEquals((err as { status: number }).status, 404);
  }
  await cleanup();
});
