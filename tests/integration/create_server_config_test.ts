import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import { authed, jsonReq, setupTestApp } from "../helpers/deps.ts";

Deno.test("create server with containerConfig + properties", async (t) => {
  const deps = await setupTestApp();
  const { app, dataDir, mock } = deps;
  const cookie = await deps.loginCookie();

  let id = "";

  await t.step(
    "create with full containerConfig, properties, healthcheck, udpStart",
    async () => {
      const res = await app.request(
        "/api/servers",
        jsonReq(cookie, {
          name: "ConfiguredServer",
          transport: "nethernet",
          udpStart: 21000,
          containerConfig: {
            imageTag: "stable",
            restartPolicy: "always",
            env: { TZ: "America/New_York", OPS: "user1,user2" },
          },
          properties: {
            gamemode: "creative",
            difficulty: "hard",
            "max-players": "20",
            "allow-list": "true",
            "level-name": "ConfiguredWorld",
            // managed keys must be filtered out:
            transport: "raknet",
          },
          healthcheck: {
            mode: "disabled",
            interval: 30,
            timeout: 10,
            retries: 3,
            startPeriod: 60,
          },
          autoStart: false,
        }, { method: "POST" }),
      );
      assertEquals(res.status, 201);
      const body = await res.json();
      id = body.server.id;
      assertEquals(body.server.containerConfig.imageTag, "stable");
      assertEquals(body.server.containerConfig.restartPolicy, "always");
      assertEquals(body.server.containerConfig.env.TZ, "America/New_York");
    },
  );

  await t.step(
    "server.properties on disk has initial props + UDP block",
    async () => {
      const props = await Deno.readTextFile(
        path.join(dataDir, "servers", id, "server.properties"),
      );
      assert(props.includes("gamemode=creative"), props);
      assert(props.includes("difficulty=hard"));
      assert(props.includes("max-players=20"));
      assert(props.includes("allow-list=true"));
      assert(props.includes("level-name=ConfiguredWorld"));
      // managed: transport must be nethernet (input "raknet" filtered), 16 contiguous udp lines
      assert(props.includes("transport=nethernet"));
      assert(!props.includes("transport=raknet"));
      const udpLines = props.split("\n").filter((l) =>
        l.startsWith("server-udp-ports=")
      );
      assertEquals(udpLines.length, 1);
      assertEquals(udpLines[0], "server-udp-ports=21000-21015:21000-21015");
      // server-public-ip line is always written (empty when unset)
      assert(props.includes("server-public-ip="));
    },
  );

  await t.step(
    "container spec has custom image, restart policy, env",
    () => {
      const container = [...mock.containers.values()].find((c) =>
        c.name === "ConfiguredServer"
      );
      assert(container, "container exists in mock");
      assertEquals(
        container.spec.Image,
        "itzg/minecraft-bedrock-server:stable",
      );
      const hc = container.spec.HostConfig as {
        RestartPolicy?: { Name: string };
      };
      assertEquals(hc.RestartPolicy?.Name, "always");
      const env = container.spec.Env as string[];
      assert(env.includes("TZ=America/New_York"));
      assert(env.includes("OPS=user1,user2"));
      assert(env.includes("EULA=TRUE"));
      assert(env.includes("TRANSPORT=nethernet"));
      assert(env.includes("SERVER_UDP_PORTS=21000-21015:21000-21015"));
      assert(!env.some((e) => e.startsWith("SERVER_PUBLIC_IP=")));
      // stdin kept open for the console, nofile limit applied
      assertEquals(container.spec.OpenStdin, true);
      const hc2 = container.spec.HostConfig as {
        Ulimits?: { Name: string; Soft: number; Hard: number }[];
      };
      assertEquals(hc2.Ulimits, [
        { Name: "nofile", Soft: 65536, Hard: 65536 },
      ]);
      // healthcheck disabled
      const healthcheck = container.spec.Healthcheck as { Test?: string[] };
      assertEquals(healthcheck.Test, ["NONE"]);
    },
  );

  await t.step("recreate preserves containerConfig", async () => {
    const res = await app.request(
      `/api/servers/${id}/memory`,
      jsonReq(cookie, { memoryMb: 4096 }, { method: "PUT" }),
    );
    assertEquals(res.status, 200);
    const container = [...mock.containers.values()].find((c) =>
      c.name === "ConfiguredServer"
    );
    assert(container, "container exists after recreate");
    assertEquals(container.spec.Image, "itzg/minecraft-bedrock-server:stable");
    const hc = container.spec.HostConfig as {
      RestartPolicy?: { Name: string };
      Memory?: number;
    };
    assertEquals(hc.RestartPolicy?.Name, "always");
    assertEquals(hc.Memory, 4096 * 1024 * 1024);
    const env = container.spec.Env as string[];
    assert(env.includes("TZ=America/New_York"));
    // view still exposes config
    const listRes = await app.request("/api/servers", authed(cookie));
    const list = await listRes.json();
    const view = list.servers.find((s: { id: string }) => s.id === id);
    assertEquals(view.containerConfig.imageTag, "stable");
    assertEquals(view.container_config_json, undefined); // raw column never leaks
  });

  await t.step(
    "reserved env key rejected with 400 RESERVED_ENV_KEY",
    async () => {
      const res = await app.request(
        "/api/servers",
        jsonReq(cookie, {
          name: "BadServer",
          containerConfig: { env: { EULA: "FALSE" } },
        }, { method: "POST" }),
      );
      assertEquals(res.status, 400);
      const body = await res.json();
      assertEquals(body.code, "RESERVED_ENV_KEY");
    },
  );

  await t.step("invalid properties key rejected with 400", async () => {
    const res = await app.request(
      "/api/servers",
      jsonReq(cookie, {
        name: "BadProps",
        properties: { "INVALID KEY WITH SPACE": "x" },
      }, { method: "POST" }),
    );
    assertEquals(res.status, 400);
  });

  await t.step("property value with newline rejected", async () => {
    const res = await app.request(
      "/api/servers",
      jsonReq(cookie, {
        name: "BadProps2",
        properties: { gamemode: "survival\ninjected=1" },
      }, { method: "POST" }),
    );
    assertEquals(res.status, 400);
  });

  await deps.cleanup();
});

Deno.test("migration v2: fresh + upgrade from v1", async (t) => {
  await t.step("fresh :memory: has container_config_json", async () => {
    const { openDatabase } = await import("../../src/db/client.ts");
    const db = openDatabase(":memory:");
    const cols =
      (db.raw.prepare("PRAGMA table_info(servers)").all() as { name: string }[])
        .map((c) => c.name);
    assert(cols.includes("container_config_json"));
    const version =
      (db.raw.prepare("SELECT MAX(version) AS v FROM schema_migrations")
        .get() as { v: number }).v;
    assert(version >= 2);
    db.close();
  });

  await t.step("v1 database upgrades cleanly", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { MIGRATIONS } = await import("../../src/db/migrations.ts");
    const tmpFile = await Deno.makeTempFile({
      prefix: "mbsm-mig-",
      suffix: ".db",
    });
    try {
      // build a v1-only database by hand
      const raw = new DatabaseSync(tmpFile);
      raw.exec(MIGRATIONS[0].sql);
      raw.exec(
        `CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);`,
      );
      raw.prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (1, ?)",
      ).run(Date.now());
      // insert a v1-shaped row (no container_config_json column yet)
      raw.prepare(
        `INSERT INTO servers (id, name, container_id, version, memory_mb, game_port, udp_start, transport, healthcheck_json, created_at, updated_at)
         VALUES ('legacy', 'Legacy', NULL, 'LATEST', 1024, 19132, 20000, 'nethernet', '{}', 1, 1)`,
      ).run();
      raw.close();

      // openDatabase should apply v2 on top
      const { openDatabase } = await import("../../src/db/client.ts");
      const db = openDatabase(tmpFile);
      const cols = (db.raw.prepare("PRAGMA table_info(servers)").all() as {
        name: string;
      }[]).map((c) => c.name);
      assert(cols.includes("container_config_json"));
      const row = db.raw.prepare(
        "SELECT container_config_json FROM servers WHERE id = 'legacy'",
      ).get() as {
        container_config_json: string;
      };
      assertEquals(row.container_config_json, "{}");
      const version =
        (db.raw.prepare("SELECT MAX(version) AS v FROM schema_migrations")
          .get() as { v: number }).v;
      assert(version >= 2);
      db.close();
    } finally {
      await Deno.remove(tmpFile).catch(() => {});
    }
  });
});
