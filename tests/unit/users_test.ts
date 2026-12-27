import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import { openDatabase } from "../../src/db/client.ts";
import {
  listDefaultAllowlistEntries,
  listDefaultPermissionEntries,
  UserService,
  writeAllowlistFile,
  writePermissionsFile,
} from "../../src/bedrock/users.ts";
import { MIGRATIONS } from "../../src/db/migrations.ts";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../../src/config.ts";
import { DockerClient } from "../../src/docker/client.ts";
import { ServerLifecycleService } from "../../src/docker/lifecycle.ts";
import { RealtimeHub } from "../../src/realtime/hub.ts";

function makeService(fetchFn?: typeof fetch) {
  const db = openDatabase(":memory:");
  const config = loadConfig({
    DATA_DIR: "/tmp/nonexistent-users-test",
    LOGIN_PASSWORD: "x",
    SESSION_SECRET: "x",
  });
  const docker = new DockerClient(config.dockerHost);
  const hub = new RealtimeHub();
  const lifecycle = new ServerLifecycleService(config, db, docker, hub);
  const service = new UserService(db, lifecycle, docker, {
    fetchFn: fetchFn ?? (() => Promise.reject(new Error("no network"))),
  });
  return { db, service };
}

function mockFetchXuid(xuid: string | null): typeof fetch {
  return (() =>
    Promise.resolve(
      new Response(xuid ? JSON.stringify({ xuid }) : JSON.stringify({}), {
        status: xuid ? 200 : 404,
      }),
    )) as typeof fetch;
}

Deno.test("migration v3 upgrades v2 DB cleanly", async () => {
  const tmpFile = await Deno.makeTempFile({
    prefix: "mbsm-mig3-",
    suffix: ".db",
  });
  try {
    const raw = new DatabaseSync(tmpFile);
    for (const m of MIGRATIONS.filter((m) => m.version <= 2)) {
      raw.exec(m.sql);
    }
    raw.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
    );
    raw.prepare(
      "INSERT INTO schema_migrations (version, applied_at) VALUES (2, ?)",
    ).run(Date.now());
    raw.close();

    const db = openDatabase(tmpFile);
    const tables =
      (db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as { name: string }[])
        .map((r) => r.name);
    assert(tables.includes("users"), "users table exists after upgrade");
    const cols =
      (db.raw.prepare("PRAGMA table_info(users)").all() as { name: string }[])
        .map((c) => c.name);
    for (
      const col of [
        "id",
        "gamertag",
        "xuid",
        "default_allowlist",
        "ignores_player_limit",
        "default_permission",
        "notes",
        "created_at",
        "updated_at",
      ]
    ) {
      assert(cols.includes(col), `missing column ${col}`);
    }
    db.close();
  } finally {
    await Deno.remove(tmpFile).catch(() => {});
  }
});

Deno.test("create + list + get user", async () => {
  const { service } = makeService();
  const user = await service.createUser({
    gamertag: "Steve",
    xuid: "1234567890",
    notes: "main",
  });
  assertEquals(user.gamertag, "Steve");
  assertEquals(user.xuid, "1234567890");
  assertEquals(user.defaultAllowlist, true);
  assertEquals(user.defaultPermission, "member");
  assertEquals(service.listUsers().length, 1);
  assertEquals(service.getUser(user.id).notes, "main");
});

Deno.test("duplicate gamertag rejected case-insensitively with 409", async () => {
  const { service } = makeService();
  await service.createUser({
    gamertag: "Steve",
    xuid: "1",
    resolveXuid: false,
  });
  try {
    await service.createUser({
      gamertag: "STEVE",
      xuid: "2",
      resolveXuid: false,
    });
    throw new Error("should throw");
  } catch (err) {
    assertEquals((err as { status: number }).status, 409);
    assertEquals((err as { code: string }).code, "USER_EXISTS");
  }
});

Deno.test("xuid auto-lookup populates xuid; graceful fallback on failure", async () => {
  const { service } = makeService(mockFetchXuid("99887766"));
  const user = await service.createUser({ gamertag: "Alex" });
  assertEquals(user.xuid, "99887766");

  const failing = makeService(() => Promise.reject(new Error("network down")));
  const user2 = await failing.service.createUser({ gamertag: "OfflinePlayer" });
  assertEquals(user2.xuid, null); // creation succeeds despite lookup failure
});

Deno.test("update + delete user", async () => {
  const { service } = makeService();
  const user = await service.createUser({
    gamertag: "Steve",
    xuid: "1",
    resolveXuid: false,
  });
  const updated = service.updateUser(user.id, {
    defaultPermission: "operator",
    defaultAllowlist: false,
    ignoresPlayerLimit: true,
    notes: "admin",
  });
  assertEquals(updated.defaultPermission, "operator");
  assertEquals(updated.defaultAllowlist, false);
  assertEquals(updated.ignoresPlayerLimit, true);

  // gamertag collision on update
  await service.createUser({ gamertag: "Alex", xuid: "2", resolveXuid: false });
  try {
    service.updateUser(user.id, { gamertag: "ALEX" });
    throw new Error("should throw");
  } catch (err) {
    assertEquals((err as { status: number }).status, 409);
  }

  service.deleteUser(user.id);
  assertEquals(service.listUsers().length, 1);
  try {
    service.deleteUser(user.id);
    throw new Error("should throw");
  } catch (err) {
    assertEquals((err as { status: number }).status, 404);
  }
});

Deno.test("bulk import skips duplicates without aborting", async () => {
  const { service } = makeService();
  await service.createUser({
    gamertag: "Existing",
    xuid: "1",
    resolveXuid: false,
  });
  const result = await service.bulkCreateUsers(
    [
      { gamertag: "NewOne", xuid: "111" },
      { gamertag: "EXISTING", xuid: "222" }, // duplicate of existing (case-insensitive)
      { gamertag: "NewOne", xuid: "333" }, // duplicate within batch
      { gamertag: "NewTwo", xuid: "444" },
    ],
    false,
  );
  assertEquals(result.created.length, 2);
  assertEquals(result.skipped.length, 2);
  assertEquals(result.created.map((u) => u.gamertag).sort(), [
    "NewOne",
    "NewTwo",
  ]);
});

Deno.test("listDefault*Entries filtering", async () => {
  const { db, service } = makeService();
  await service.createUser({
    gamertag: "OpUser",
    xuid: "111",
    defaultPermission: "operator",
    resolveXuid: false,
  });
  await service.createUser({
    gamertag: "MemberUser",
    xuid: "222",
    defaultPermission: "member",
    resolveXuid: false,
  });
  await service.createUser({
    gamertag: "VisitorUser",
    xuid: "333",
    defaultPermission: "visitor",
    resolveXuid: false,
  });
  await service.createUser({
    gamertag: "NoXuidOp",
    resolveXuid: false,
    defaultPermission: "operator",
  });
  const notInList = await service.createUser({
    gamertag: "Excluded",
    xuid: "444",
    resolveXuid: false,
  });
  service.updateUser(notInList.id, { defaultAllowlist: false });

  const allowlist = listDefaultAllowlistEntries(db);
  // sorted by gamertag NOCASE; Excluded not present
  assertEquals(allowlist.map((e) => e.name), [
    "MemberUser",
    "NoXuidOp",
    "OpUser",
    "VisitorUser",
  ]);
  assertEquals(allowlist.find((e) => e.name === "OpUser")?.xuid, "111");
  assertEquals(allowlist.find((e) => e.name === "NoXuidOp")?.xuid, undefined);
  assertEquals(
    allowlist.every((e) => typeof e.ignoresPlayerLimit === "boolean"),
    true,
  );

  const perms = listDefaultPermissionEntries(db);
  // only operator/visitor with xuid: OpUser + VisitorUser (member excluded, NoXuidOp excluded)
  assertEquals(perms.length, 2);
  assertEquals(perms.find((p) => p.xuid === "111")?.permission, "operator");
  assertEquals(perms.find((p) => p.xuid === "333")?.permission, "visitor");
});

Deno.test("writeAllowlistFile/writePermissionsFile write valid json atomically", async () => {
  const dir = await Deno.makeTempDir({ prefix: "users-write-" });
  try {
    await writeAllowlistFile(dir, [{
      name: "A",
      xuid: "1",
      ignoresPlayerLimit: true,
    }]);
    const entries = JSON.parse(
      await Deno.readTextFile(path.join(dir, "allowlist.json")),
    );
    assertEquals(entries[0].name, "A");
    assertEquals(entries[0].ignoresPlayerLimit, true);
    await writePermissionsFile(dir, [{ permission: "operator", xuid: "1" }]);
    const perms = JSON.parse(
      await Deno.readTextFile(path.join(dir, "permissions.json")),
    );
    assertEquals(perms[0].permission, "operator");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("resolveUserXuid 404 when unresolvable", async () => {
  const { service } = makeService();
  const user = await service.createUser({
    gamertag: "Ghost",
    resolveXuid: false,
  });
  try {
    await service.resolveUserXuid(user.id);
    throw new Error("should throw");
  } catch (err) {
    assertEquals((err as { status: number }).status, 404);
    assertEquals((err as { code: string }).code, "XUID_NOT_FOUND");
  }
});
