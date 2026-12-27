import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import { authed, jsonReq, setupTestApp } from "../helpers/deps.ts";

async function createServer(
  app: unknown,
  cookie: string,
  name: string,
  extra: object = {},
): Promise<string> {
  const res = await (app as {
    request: (p: string, i?: RequestInit) => Promise<Response>;
  }).request(
    "/api/servers",
    jsonReq(cookie, { name, ...extra }, { method: "POST" }),
  );
  assertEquals(res.status, 201);
  return (await res.json()).server.id as string;
}

async function addUser(
  app: unknown,
  cookie: string,
  body: object,
): Promise<{ id: string; xuid: string | null }> {
  const res = await (app as {
    request: (p: string, i?: RequestInit) => Promise<Response>;
  }).request(
    "/api/users",
    jsonReq(cookie, body, { method: "POST" }),
  );
  assertEquals(res.status, 201);
  return (await res.json()).user;
}

Deno.test("users api + allowlist sync", async (t) => {
  const deps = await setupTestApp();
  const { app, dataDir, mock } = deps;
  const cookie = await deps.loginCookie();

  await t.step("CRUD + duplicate 409 + lookup", async () => {
    const user = await addUser(app, cookie, {
      gamertag: "Steve",
      xuid: "111",
      notes: "admin",
      defaultPermission: "operator",
    });
    assertEquals(user.xuid, "111");

    const dup = await app.request(
      "/api/users",
      jsonReq(cookie, { gamertag: "STEVE", xuid: "999" }, { method: "POST" }),
    );
    assertEquals(dup.status, 409);

    const list = await (await app.request("/api/users", authed(cookie))).json();
    assertEquals(list.users.length, 1);

    const upd = await app.request(
      `/api/users/${user.id}`,
      jsonReq(cookie, { notes: "updated" }, { method: "PUT" }),
    );
    assertEquals(upd.status, 200);
    assertEquals((await upd.json()).user.notes, "updated");

    // lookup: no network in tests — graceful null xuid
    const lookup = await app.request(
      "/api/users/lookup",
      jsonReq(cookie, { gamertag: "Steve" }, { method: "POST" }),
    );
    assertEquals(lookup.status, 200);
    assertEquals((await lookup.json()).xuid, null);
  });

  await t.step("bulk import", async () => {
    const res = await app.request(
      "/api/users/bulk",
      jsonReq(cookie, {
        entries: [
          { gamertag: "Alex", xuid: "222", defaultPermission: "member" },
          {
            gamertag: "Guest",
            xuid: "333",
            defaultPermission: "visitor",
            ignoresPlayerLimit: true,
          },
          { gamertag: "steve", xuid: "444" }, // duplicate
        ],
        resolveXuid: false,
      }, { method: "POST" }),
    );
    assertEquals(res.status, 201);
    const body = await res.json();
    assertEquals(body.created.length, 2);
    assertEquals(body.skipped.length, 1);
  });

  let serverId = "";

  await t.step(
    "server creation auto-writes allowlist.json + permissions.json",
    async () => {
      serverId = await createServer(app, cookie, "SyncedServer", {
        autoStart: false,
      });
      const serverDir = path.join(dataDir, "servers", serverId);
      const allowlist = JSON.parse(
        await Deno.readTextFile(path.join(serverDir, "allowlist.json")),
      );
      // Steve + Alex + Guest (all defaultAllowlist by default)
      assertEquals(allowlist.length, 3);
      assert(allowlist.some((e: { name: string }) => e.name === "Steve"));
      assertEquals(
        allowlist.find((e: { name: string }) => e.name === "Guest")
          .ignoresPlayerLimit,
        true,
      );
      const perms = JSON.parse(
        await Deno.readTextFile(path.join(serverDir, "permissions.json")),
      );
      // Steve (operator) + Guest (visitor), Alex (member) excluded
      assertEquals(perms.length, 2);
      assertEquals(
        perms.find((p: { xuid: string }) => p.xuid === "111").permission,
        "operator",
      );
    },
  );

  await t.step("applyDefaultAllowlist: false skips files", async () => {
    const id = await createServer(app, cookie, "NoSyncServer", {
      autoStart: false,
      applyDefaultAllowlist: false,
    });
    const serverDir = path.join(dataDir, "servers", id);
    const stat = await Deno.stat(path.join(serverDir, "allowlist.json")).catch(
      () => null,
    );
    assertEquals(stat, null);
  });

  await t.step("GET/PUT per-server allowlist", async () => {
    const get = await app.request(
      `/api/servers/${serverId}/allowlist`,
      authed(cookie),
    );
    assertEquals(get.status, 200);
    const body = await get.json();
    assertEquals(body.entries.length, 3);
    assertEquals(body.allowListEnabled, false); // default props have allow-list=false

    const put = await app.request(
      `/api/servers/${serverId}/allowlist`,
      jsonReq(cookie, {
        entries: [
          { name: "Steve", xuid: "111", ignoresPlayerLimit: true },
          { name: "OnlyHere", xuid: "999" },
        ],
      }, { method: "PUT" }),
    );
    assertEquals(put.status, 200);
    const putBody = await put.json();
    assertEquals(putBody.entries.length, 2);
    assertEquals(putBody.reloaded, false); // server not running

    // file on disk matches
    const onDisk = JSON.parse(
      await Deno.readTextFile(
        path.join(dataDir, "servers", serverId, "allowlist.json"),
      ),
    );
    assertEquals(onDisk.length, 2);
    assertEquals(onDisk[0].name, "Steve");
  });

  await t.step(
    "sync replace mode writes defaults + permissions + enables allow-list",
    async () => {
      const res = await app.request(
        `/api/servers/${serverId}/allowlist/sync`,
        jsonReq(cookie, {
          mode: "replace",
          syncPermissions: true,
          enableAllowList: true,
        }, { method: "POST" }),
      );
      assertEquals(res.status, 200);
      const { result } = await res.json();
      assertEquals(result.count, 3);
      assertEquals(result.permissionsCount, 2);
      assertEquals(result.allowListEnabled, true);
      const serverDir = path.join(dataDir, "servers", serverId);
      const props = await Deno.readTextFile(
        path.join(serverDir, "server.properties"),
      );
      assert(props.includes("allow-list=true"));
      // OnlyHere gone in replace mode
      const allowlist = JSON.parse(
        await Deno.readTextFile(path.join(serverDir, "allowlist.json")),
      );
      assert(!allowlist.some((e: { name: string }) => e.name === "OnlyHere"));
    },
  );

  await t.step("sync merge mode keeps server-only entries", async () => {
    // add a server-only entry first
    await app.request(
      `/api/servers/${serverId}/allowlist`,
      jsonReq(cookie, {
        entries: [{ name: "Steve", xuid: "111" }, {
          name: "ServerOnly",
          xuid: "555",
        }],
      }, { method: "PUT" }),
    );
    const res = await app.request(
      `/api/servers/${serverId}/allowlist/sync`,
      jsonReq(cookie, { mode: "merge" }, { method: "POST" }),
    );
    assertEquals(res.status, 200);
    const { result } = await res.json();
    assertEquals(result.count, 4); // 3 defaults + ServerOnly
    const allowlist = JSON.parse(
      await Deno.readTextFile(
        path.join(dataDir, "servers", serverId, "allowlist.json"),
      ),
    );
    assert(allowlist.some((e: { name: string }) => e.name === "ServerOnly"));
  });

  await t.step(
    "global sync across servers + reload on running container",
    async () => {
      // start the server so reload exec happens
      await app.request(
        `/api/servers/${serverId}/start`,
        authed(cookie, { method: "POST" }),
      );
      const container = [...mock.containers.values()].find((c) =>
        c.name === "SyncedServer"
      );
      assert(container);
      // spy on exec calls
      const execCalls: string[] = [];
      mock.execScript = (cmd) => {
        execCalls.push(cmd.join(" "));
        return { exitCode: 0, output: "ok" };
      };

      const res = await app.request(
        "/api/users/sync",
        jsonReq(cookie, {
          mode: "replace",
          syncPermissions: true,
          enableAllowList: true,
        }, { method: "POST" }),
      );
      assertEquals(res.status, 200);
      const body = await res.json();
      assertEquals(body.results.length, 2); // SyncedServer + NoSyncServer
      const synced = body.results.find((r: { serverName: string }) =>
        r.serverName === "SyncedServer"
      );
      assertEquals(synced.count, 3);
      assertEquals(synced.reloaded, true, "running server reloads");
      const stopped = body.results.find((r: { serverName: string }) =>
        r.serverName === "NoSyncServer"
      );
      assertEquals(stopped.reloaded, false, "stopped server does not reload");
      // verify send-command actually executed on the running container
      assert(
        execCalls.some((c) => c.includes("allowlist reload")),
        `execs: ${JSON.stringify(execCalls)}`,
      );
      assert(
        execCalls.some((c) => c.includes("permission reload")),
        `execs: ${JSON.stringify(execCalls)}`,
      );
    },
  );

  await t.step("global sync filtered by serverIds", async () => {
    const res = await app.request(
      "/api/users/sync",
      jsonReq(cookie, { serverIds: [serverId] }, { method: "POST" }),
    );
    const body = await res.json();
    assertEquals(body.results.length, 1);
    assertEquals(body.results[0].serverId, serverId);
  });

  await t.step("delete user", async () => {
    const list = await (await app.request("/api/users", authed(cookie))).json();
    const target = list.users.find((u: { gamertag: string }) =>
      u.gamertag === "Alex"
    );
    const res = await app.request(
      `/api/users/${target.id}`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(res.status, 200);
    assertEquals((await res.json()).deleted, true);
    const after = await (await app.request("/api/users", authed(cookie)))
      .json();
    assertEquals(after.users.length, 2);
  });

  await deps.cleanup();
});
