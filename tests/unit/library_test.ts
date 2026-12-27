import { assert, assertEquals, assertRejects } from "@std/assert";
import path from "node:path";
import { openDatabase } from "../../src/db/client.ts";
import {
  inspectArchive,
  removePacksByUuid,
  setPacksEnabled,
} from "../../src/bedrock/addons.ts";
import { zipPaths } from "../../src/files/archive.ts";
import { makeZip, packManifest } from "../helpers/zipmaker.ts";

const UUID_BP = "aaaaaaaa-1111-1111-1111-111111111111";
const UUID_RP = "bbbbbbbb-2222-2222-2222-222222222222";

async function writeZipFile(
  dir: string,
  name: string,
  entries: Record<string, string>,
): Promise<string> {
  const data = await makeZip(entries);
  const p = path.join(dir, name);
  await Deno.writeFile(p, data);
  return p;
}

Deno.test("migration v4 creates library_items on fresh db", () => {
  const db = openDatabase(":memory:");
  const version = db.raw.prepare(
    "SELECT MAX(version) AS v FROM schema_migrations",
  ).get() as { v: number };
  assert(version.v >= 4);
  const cols = db.raw.prepare("PRAGMA table_info(library_items)").all() as {
    name: string;
  }[];
  const names = cols.map((c) => c.name);
  for (
    const col of [
      "id",
      "kind",
      "name",
      "file_name",
      "stored_path",
      "pack_type",
      "packs_json",
      "default_enabled",
    ]
  ) {
    assert(names.includes(col), `missing column ${col}`);
  }
  db.close();
});

Deno.test("migration v4 upgrades a v3 database cleanly", async () => {
  // build a v3-only database by replaying migrations 1-3 manually
  const dir = await Deno.makeTempDir({ prefix: "mbsm-mig-" });
  try {
    const dbPath = path.join(dir, "test.db");
    {
      const raw = new (await import("node:sqlite")).DatabaseSync(dbPath);
      const { MIGRATIONS } = await import("../../src/db/migrations.ts");
      raw.exec(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)",
      );
      for (const m of MIGRATIONS.filter((m) => m.version <= 3)) {
        raw.exec(m.sql);
        raw.prepare(
          "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        ).run(m.version, Date.now());
      }
      raw.close();
    }
    const db = openDatabase(dbPath);
    const version = db.raw.prepare(
      "SELECT MAX(version) AS v FROM schema_migrations",
    ).get() as { v: number };
    assert(version.v >= 4);
    // users table from v3 still intact
    db.raw.prepare(
      "INSERT INTO users (id, gamertag, created_at, updated_at) VALUES ('u1', 'Steve', 1, 1)",
    ).run();
    db.close();
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("inspectArchive classifies .mcpack behavior pack", async () => {
  const dir = await Deno.makeTempDir({ prefix: "mbsm-inspect-" });
  try {
    const zipPath = await writeZipFile(dir, "test.mcpack", {
      "manifest.json": packManifest({
        uuid: UUID_BP,
        name: "TestBP",
        type: "data",
      }),
    });
    const result = await inspectArchive(dir, zipPath, "test.mcpack");
    assertEquals(result.kind, "addon");
    if (result.kind === "addon") {
      assertEquals(result.packType, "BP");
      assertEquals(result.packs.length, 1);
      assertEquals(result.packs[0].uuid, UUID_BP);
      assertEquals(result.packs[0].version, [1, 0, 0]);
      assertEquals(result.name, "TestBP");
    }
    // staging cleaned up
    const leftovers = [];
    for await (const e of Deno.readDir(dir)) {
      if (e.name.startsWith("inspect-")) leftovers.push(e.name);
    }
    assertEquals(leftovers.length, 0);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("inspectArchive classifies .mcaddon with BP+RP nested packs", async () => {
  const dir = await Deno.makeTempDir({ prefix: "mbsm-inspect-" });
  try {
    // nested .mcpack archives inside a .mcaddon, as is conventional
    const bpZip = await makeZip({
      "manifest.json": packManifest({
        uuid: UUID_BP,
        name: "AddonBP",
        type: "data",
      }),
    });
    const rpZip = await makeZip({
      "manifest.json": packManifest({
        uuid: UUID_RP,
        name: "AddonRP",
        type: "resources",
      }),
    });
    // build outer zip with binary entries via zipPaths staging
    const staging = path.join(dir, "stage");
    await Deno.mkdir(staging, { recursive: true });
    await Deno.writeFile(path.join(staging, "bp.mcpack"), bpZip);
    await Deno.writeFile(path.join(staging, "rp.mcpack"), rpZip);
    const outer = path.join(dir, "addon.mcaddon");
    await zipPaths(staging, ["bp.mcpack", "rp.mcpack"], outer);

    const result = await inspectArchive(dir, outer, "addon.mcaddon");
    assertEquals(result.kind, "addon");
    if (result.kind === "addon") {
      assertEquals(result.packType, "BP+RP");
      assertEquals(result.packs.length, 2);
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("inspectArchive classifies .mcworld using levelname.txt", async () => {
  const dir = await Deno.makeTempDir({ prefix: "mbsm-inspect-" });
  try {
    const zipPath = await writeZipFile(dir, "cool.mcworld", {
      "level.dat": "binary-ish",
      "levelname.txt": "My Cool World",
    });
    const result = await inspectArchive(dir, zipPath, "cool.mcworld");
    assertEquals(result.kind, "world");
    if (result.kind === "world") assertEquals(result.name, "My Cool World");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("inspectArchive rejects invalid archives", async () => {
  const dir = await Deno.makeTempDir({ prefix: "mbsm-inspect-" });
  try {
    const zipPath = await writeZipFile(dir, "junk.mcpack", {
      "readme.txt": "not a pack",
    });
    await assertRejects(
      () => inspectArchive(dir, zipPath, "junk.mcpack"),
      Error,
      "no packs",
    );
    const badWorld = await writeZipFile(dir, "junk.mcworld", {
      "readme.txt": "not a world",
    });
    await assertRejects(
      () => inspectArchive(dir, badWorld, "junk.mcworld"),
      Error,
      "valid world",
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("setPacksEnabled adds and removes entries without clobbering others", async () => {
  const dir = await Deno.makeTempDir({ prefix: "mbsm-packs-" });
  try {
    const worldDir = path.join(dir, "worlds", "Bedrock level");
    await Deno.mkdir(worldDir, { recursive: true });
    // pre-existing unrelated pack enabled
    await Deno.writeTextFile(
      path.join(worldDir, "world_behavior_packs.json"),
      JSON.stringify([{ pack_id: "unrelated-bp", version: [2, 0, 0] }]),
    );

    const packs = [
      { type: "BP" as const, uuid: UUID_BP, version: [1, 0, 0] },
      { type: "RP" as const, uuid: UUID_RP, version: [1, 2, 3] },
    ];
    await setPacksEnabled(dir, "Bedrock level", packs, true);

    const bpEntries = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
    );
    assertEquals(bpEntries.length, 2);
    assert(
      bpEntries.some((e: { pack_id: string }) => e.pack_id === "unrelated-bp"),
    );
    assert(bpEntries.some((e: { pack_id: string }) => e.pack_id === UUID_BP));

    const rpEntries = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_resource_packs.json")),
    );
    assertEquals(rpEntries.length, 1);
    assertEquals(rpEntries[0].pack_id, UUID_RP);
    assertEquals(rpEntries[0].version, [1, 2, 3]);

    // idempotent re-enable
    await setPacksEnabled(dir, "Bedrock level", packs, true);
    const bpAgain = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
    );
    assertEquals(bpAgain.length, 2);

    // disable
    await setPacksEnabled(dir, "Bedrock level", packs, false);
    const bpOff = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
    );
    assertEquals(bpOff.length, 1);
    assertEquals(bpOff[0].pack_id, "unrelated-bp");
    const rpOff = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_resource_packs.json")),
    );
    assertEquals(rpOff.length, 0);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("removePacksByUuid removes folders and prunes world json", async () => {
  const dir = await Deno.makeTempDir({ prefix: "mbsm-packs-" });
  try {
    const bpDir = path.join(dir, "behavior_packs", "TestBP");
    const rpDir = path.join(dir, "resource_packs", "TestRP");
    await Deno.mkdir(bpDir, { recursive: true });
    await Deno.mkdir(rpDir, { recursive: true });
    await Deno.writeTextFile(
      path.join(bpDir, "manifest.json"),
      packManifest({ uuid: UUID_BP, name: "TestBP", type: "data" }),
    );
    await Deno.writeTextFile(
      path.join(rpDir, "manifest.json"),
      packManifest({ uuid: UUID_RP, name: "TestRP", type: "resources" }),
    );
    // unrelated pack must survive
    const otherDir = path.join(dir, "behavior_packs", "Other");
    await Deno.mkdir(otherDir, { recursive: true });
    await Deno.writeTextFile(
      path.join(otherDir, "manifest.json"),
      packManifest({
        uuid: "eeeeeeee-5555-5555-5555-555555555555",
        name: "Other",
        type: "data",
      }),
    );

    const worldDir = path.join(dir, "worlds", "Bedrock level");
    await Deno.mkdir(worldDir, { recursive: true });
    await Deno.writeTextFile(
      path.join(worldDir, "world_behavior_packs.json"),
      JSON.stringify([
        { pack_id: UUID_BP, version: [1, 0, 0] },
        { pack_id: "eeeeeeee-5555-5555-5555-555555555555", version: [1, 0, 0] },
      ]),
    );

    const removed = await removePacksByUuid(dir, "Bedrock level", [
      { type: "BP", uuid: UUID_BP },
      { type: "RP", uuid: UUID_RP },
    ]);
    assertEquals(removed, 2);

    const bpGone = await Deno.stat(bpDir).catch(() => null);
    assertEquals(bpGone, null);
    const rpGone = await Deno.stat(rpDir).catch(() => null);
    assertEquals(rpGone, null);
    const otherStays = await Deno.stat(otherDir).catch(() => null);
    assert(otherStays?.isDirectory);

    const entries = JSON.parse(
      await Deno.readTextFile(path.join(worldDir, "world_behavior_packs.json")),
    );
    assertEquals(entries.length, 1);
    assertEquals(entries[0].pack_id, "eeeeeeee-5555-5555-5555-555555555555");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
