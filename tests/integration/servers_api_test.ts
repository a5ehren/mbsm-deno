import { assert, assertEquals } from "@std/assert";
import path from "node:path";
import { authed, jsonReq, setupTestApp } from "../helpers/deps.ts";

Deno.test("servers API full lifecycle", async (t) => {
  const deps = await setupTestApp();
  const { app, mock, dataDir } = deps;
  const cookie = await deps.loginCookie();

  let serverId = "";
  let containerId = "";

  await t.step(
    "create server allocates ports, pulls image, starts container",
    async () => {
      const res = await app.request(
        "/api/servers",
        jsonReq(cookie, { name: "Alpha" }, { method: "POST" }),
      );
      assertEquals(res.status, 201);
      const { server } = await res.json();
      serverId = server.id;
      assertEquals(server.name, "Alpha");
      assertEquals(server.game_port, 19132);
      assertEquals(server.udp_start, 20000);
      assertEquals(server.transport, "nethernet");
      assertEquals(server.status, "running");

      assert(
        mock.pulledImages.has("itzg/minecraft-bedrock-server"),
        "image should have been pulled",
      );
      const containers = [...mock.containers.values()];
      assertEquals(containers.length, 1);
      containerId = containers[0].id;
      assert(containers[0].running);
      assertEquals(containers[0].name, "Alpha");
      const labels = containers[0].spec.Labels as Record<string, string>;
      assertEquals(labels["bds-manager.server-id"], serverId);
      const env = containers[0].spec.Env as string[];
      assert(env.includes("EULA=TRUE"));
      assert(env.includes("SERVER_PORT=19132"));

      // server.properties written with udp block
      const props = await Deno.readTextFile(
        path.join(dataDir, "servers", serverId, "server.properties"),
      );
      assertEquals(
        props.split("\n").filter((l) => l.startsWith("server-udp-ports="))
          .length,
        1,
      );
      assert(props.includes("server-udp-ports=20000-20015:20000-20015"));
    },
  );

  await t.step("list and get servers", async () => {
    const res = await app.request("/api/servers", authed(cookie));
    assertEquals(res.status, 200);
    const { servers } = await res.json();
    assertEquals(servers.length, 1);
    assertEquals(servers[0].id, serverId);
  });

  await t.step("stop/start/restart transitions", async () => {
    const stop = await app.request(
      `/api/servers/${serverId}/stop`,
      authed(cookie, { method: "POST" }),
    );
    assertEquals(stop.status, 200);
    assertEquals((await stop.json()).server.status, "exited");
    assertEquals(mock.containers.get(containerId)!.running, false);

    const start = await app.request(
      `/api/servers/${serverId}/start`,
      authed(cookie, { method: "POST" }),
    );
    assertEquals(start.status, 200);
    assertEquals((await start.json()).server.status, "running");

    const restart = await app.request(
      `/api/servers/${serverId}/restart`,
      authed(cookie, { method: "POST" }),
    );
    assertEquals(restart.status, 200);
    assertEquals((await restart.json()).server.status, "running");
  });

  await t.step("rename recreates container with new name", async () => {
    const res = await app.request(
      `/api/servers/${serverId}/rename`,
      jsonReq(cookie, { name: "Beta" }, { method: "POST" }),
    );
    assertEquals(res.status, 200);
    const { server } = await res.json();
    assertEquals(server.name, "Beta");
    const containers = [...mock.containers.values()];
    assertEquals(containers.length, 1);
    assertEquals(containers[0].name, "Beta");
    assert(containers[0].id !== containerId, "container should be recreated");
    assert(containers[0].running, "recreated container should be restarted");
    containerId = containers[0].id;
  });

  await t.step("update memory recreates with new memory limit", async () => {
    const res = await app.request(
      `/api/servers/${serverId}/memory`,
      jsonReq(cookie, { memoryMb: 4096 }, { method: "PUT" }),
    );
    assertEquals(res.status, 200);
    await res.text();
    const container = [...mock.containers.values()][0];
    const memory = (container.spec.HostConfig as { Memory: number }).Memory;
    assertEquals(memory, 4096 * 1024 * 1024);
    containerId = container.id;
  });

  await t.step("update port recreates with new bindings", async () => {
    const res = await app.request(
      `/api/servers/${serverId}/port`,
      jsonReq(cookie, { gamePort: 19140 }, { method: "PUT" }),
    );
    assertEquals(res.status, 200);
    const { server } = await res.json();
    assertEquals(server.game_port, 19140);
    const container = [...mock.containers.values()][0];
    const bindings =
      (container.spec.HostConfig as { PortBindings: Record<string, unknown> })
        .PortBindings;
    assert("19140/tcp" in bindings);
    assert("19140/udp" in bindings);
    assertEquals(Object.keys(bindings).length, 18); // tcp+udp game + 16 udp nethernet
    containerId = container.id;
  });

  await t.step("conflicting port update rejected with 409", async () => {
    // second server occupies 19132
    const create2 = await app.request(
      "/api/servers",
      jsonReq(cookie, { name: "Gamma", autoStart: false }, { method: "POST" }),
    );
    assertEquals(create2.status, 201);
    const { server: s2 } = await create2.json();
    assertEquals(s2.game_port, 19132);
    assertEquals(s2.udp_start, 20016);

    const res = await app.request(
      `/api/servers/${serverId}/port`,
      jsonReq(cookie, { gamePort: 19132 }, { method: "PUT" }),
    );
    assertEquals(res.status, 409);
    assertEquals((await res.json()).code, "PORT_CONFLICT");

    const del = await app.request(
      `/api/servers/${s2.id}`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(del.status, 200);
    await del.text();
  });

  await t.step(
    "update transport to raknet forces transport in properties",
    async () => {
      const res = await app.request(
        `/api/servers/${serverId}/transport`,
        jsonReq(cookie, { transport: "raknet" }, { method: "PUT" }),
      );
      assertEquals(res.status, 200);
      await res.text();
      const props = await Deno.readTextFile(
        path.join(dataDir, "servers", serverId, "server.properties"),
      );
      assert(props.includes("transport=raknet"), props);
      assert(!props.includes("transport=nethernet"));
      containerId = [...mock.containers.values()][0].id;
    },
  );

  await t.step("healthcheck update + get", async () => {
    const res = await app.request(
      `/api/servers/${serverId}/healthcheck`,
      jsonReq(cookie, {
        mode: "custom",
        test: "echo healthy",
        interval: 15,
        timeout: 5,
        retries: 2,
        startPeriod: 30,
      }, { method: "PUT" }),
    );
    assertEquals(res.status, 200);
    await res.text();
    const container = [...mock.containers.values()][0];
    const hc = container.spec.Healthcheck as {
      Test: string[];
      Interval: number;
    };
    assertEquals(hc.Test, ["CMD-SHELL", "echo healthy"]);
    assertEquals(hc.Interval, 15 * 1e9);

    const get = await app.request(
      `/api/servers/${serverId}/healthcheck`,
      authed(cookie),
    );
    const body = await get.json();
    assertEquals(body.healthcheck.mode, "custom");
    containerId = container.id;
  });

  await t.step(
    "config read/update round-trip preserves udp lines",
    async () => {
      const put = await app.request(
        `/api/servers/${serverId}/config`,
        jsonReq(cookie, {
          properties: { "max-players": "20", "difficulty": "hard" },
        }, { method: "PUT" }),
      );
      assertEquals(put.status, 200);
      const body = await put.json();
      assertEquals(body.properties["max-players"], "20");
      assertEquals(
        body.content.split("\n").filter((l: string) =>
          l.startsWith("server-udp-ports=")
        ).length,
        1,
      );
    },
  );

  await t.step("logs endpoint returns framed output", async () => {
    mock.appendLog(containerId, "Server started\n");
    mock.appendLog(containerId, "some warning\n", 2);
    const res = await app.request(
      `/api/servers/${serverId}/logs`,
      authed(cookie),
    );
    assertEquals(res.status, 200);
    const body = await res.json();
    assert(body.logs.includes("Server started"), body.logs);
    assert(body.logs.includes("some warning"), body.logs);
  });

  await t.step(
    "settings public_ip propagates to server.properties and recreated container env",
    async () => {
      const before = mock.containers.get(containerId);
      assert(before, "container in mock before settings change");
      assert(
        !(before.spec.Env as string[]).some((e) =>
          e.startsWith("SERVER_PUBLIC_IP=")
        ),
      );

      const res = await app.request(
        "/api/settings",
        jsonReq(cookie, { public_ip: "203.0.113.9" }, { method: "PUT" }),
      );
      assertEquals(res.status, 200);
      const body = await res.json();
      assertEquals(body.settings.public_ip, "203.0.113.9");
      const props = await Deno.readTextFile(
        path.join(dataDir, "servers", serverId, "server.properties"),
      );
      assert(props.includes("server-public-ip=203.0.113.9"), props);
      assert(props.includes("server-udp-ports=20000-20015:20000-20015"), props);
      assert(!props.includes("203.0.113.9:20000"), props);

      // container recreated with SERVER_PUBLIC_IP env, still running
      const serverRes = await app.request("/api/servers", authed(cookie));
      const serverBody = await serverRes.json();
      const newContainerId = serverBody.servers.find(
        (sv: { id: string }) => sv.id === serverId,
      ).container_id;
      assert(
        newContainerId !== containerId,
        "container should have been recreated",
      );
      const recreated = mock.containers.get(newContainerId);
      assert(recreated, "recreated container in mock");
      assert(
        (recreated.spec.Env as string[]).includes(
          "SERVER_PUBLIC_IP=203.0.113.9",
        ),
      );
      assertEquals(recreated.running, true);
      containerId = newContainerId;
    },
  );

  await t.step(
    "PUT /:id/container-config updates publicIp + nofileLimit and recreates",
    async () => {
      const res = await app.request(
        `/api/servers/${serverId}/container-config`,
        jsonReq(cookie, { publicIp: "192.168.1.10", nofileLimit: 4096 }, {
          method: "PUT",
        }),
      );
      assertEquals(res.status, 200);
      const body = await res.json();
      assertEquals(body.server.containerConfig.publicIp, "192.168.1.10");
      assertEquals(body.server.containerConfig.nofileLimit, 4096);

      const container = mock.containers.get(body.server.container_id);
      assert(container, "recreated container in mock");
      const env = container.spec.Env as string[];
      assert(env.includes("SERVER_PUBLIC_IP=192.168.1.10"), env.join("\n"));
      const hostConfig = container.spec.HostConfig as {
        Ulimits?: { Name: string; Soft: number; Hard: number }[];
      };
      assertEquals(hostConfig.Ulimits, [
        { Name: "nofile", Soft: 4096, Hard: 4096 },
      ]);
      containerId = body.server.container_id;

      // per-server publicIp is authoritative in server.properties too
      const props = await Deno.readTextFile(
        path.join(dataDir, "servers", serverId, "server.properties"),
      );
      assert(props.includes("server-public-ip=192.168.1.10"), props);

      // nofileLimit 0 omits Ulimits; empty publicIp falls back to global
      const res2 = await app.request(
        `/api/servers/${serverId}/container-config`,
        jsonReq(cookie, { publicIp: "", nofileLimit: 0 }, { method: "PUT" }),
      );
      assertEquals(res2.status, 200);
      const body2 = await res2.json();
      const container2 = mock.containers.get(body2.server.container_id);
      assert(container2);
      assertEquals(
        (container2.spec.HostConfig as { Ulimits?: unknown }).Ulimits,
        undefined,
      );
      assert(
        (container2.spec.Env as string[]).includes(
          "SERVER_PUBLIC_IP=203.0.113.9",
        ),
      );
      containerId = body2.server.container_id;

      // reserved env key rejected
      const res3 = await app.request(
        `/api/servers/${serverId}/container-config`,
        jsonReq(cookie, { env: { SERVER_PUBLIC_IP: "1.2.3.4" } }, {
          method: "PUT",
        }),
      );
      assertEquals(res3.status, 400);
      assertEquals((await res3.json()).code, "RESERVED_ENV_KEY");
    },
  );

  await t.step("GET /settings returns requestHostIp hint", async () => {
    const res = await app.request(
      "/api/settings",
      authed(cookie, { headers: { host: "192.168.1.50:3001" } }),
    );
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.requestHostIp, "192.168.1.50");

    const local = await app.request(
      "/api/settings",
      authed(cookie, { headers: { host: "localhost:3001" } }),
    );
    const localBody = await local.json();
    assertEquals(localBody.requestHostIp, null);
  });

  await t.step("wireguard config endpoint", async () => {
    const res = await app.request("/api/wireguard", authed(cookie));
    assertEquals(res.status, 200);
    const body = await res.json();
    assert(body.vps.includes("MASQUERADE"));
    assert(body.vps.includes("--dport 20000:20015"));
    assertEquals(body.summary.servers.length, 1);
  });

  await t.step("delete without deleteData keeps data directory", async () => {
    const res = await app.request(
      `/api/servers/${serverId}`,
      authed(cookie, { method: "DELETE" }),
    );
    assertEquals(res.status, 200);
    await res.text();
    assertEquals(mock.containers.size, 0);
    const stat = await Deno.stat(path.join(dataDir, "servers", serverId));
    assert(stat.isDirectory, "data dir should be kept");
    await Deno.remove(path.join(dataDir, "servers", serverId), {
      recursive: true,
    });
  });

  await t.step(
    "delete with deleteData=true removes data directory",
    async () => {
      const create = await app.request(
        "/api/servers",
        jsonReq(cookie, { name: "Ephemeral" }, { method: "POST" }),
      );
      const { server } = await create.json();
      const res = await app.request(
        `/api/servers/${server.id}?deleteData=true`,
        authed(cookie, { method: "DELETE" }),
      );
      assertEquals(res.status, 200);
      await res.text();
      let exists = true;
      try {
        await Deno.stat(path.join(dataDir, "servers", server.id));
      } catch {
        exists = false;
      }
      assertEquals(exists, false);
    },
  );

  await t.step("unauthenticated access rejected", async () => {
    const res = await app.request("/api/servers");
    assertEquals(res.status, 401);
    await res.text();
  });

  await t.step("not found server returns 404", async () => {
    const res = await app.request(
      "/api/servers/nope/start",
      authed(cookie, { method: "POST" }),
    );
    assertEquals(res.status, 404);
    await res.text();
  });

  await deps.cleanup();
});

Deno.test("import unmanaged container", async () => {
  const deps = await setupTestApp();
  const { app, mock, dataDir } = deps;
  const cookie = await deps.loginCookie();

  // set up fake host data with a server.properties and a world file
  const hostData = await Deno.makeTempDir({ prefix: "mbsm-hostdata-" });
  await Deno.writeTextFile(
    path.join(hostData, "server.properties"),
    "server-name=Imported\ntransport=raknet\n",
  );
  await Deno.mkdir(path.join(hostData, "worlds", "Bedrock level"), {
    recursive: true,
  });
  await Deno.writeTextFile(
    path.join(hostData, "worlds", "Bedrock level", "levelname.txt"),
    "x",
  );

  const fixture = mock.createFixture({
    name: "legacy-bedrock",
    env: ["EULA=TRUE", "VERSION=1.21.44.01", "SERVER_PORT=19150"],
    memoryBytes: 1024 * 1024 * 1024,
    running: true,
    dataSource: hostData,
  });

  const res = await app.request(
    "/api/servers/import",
    jsonReq(cookie, { container: fixture.id }, { method: "POST" }),
  );
  assertEquals(res.status, 201);
  const { server } = await res.json();
  assertEquals(server.version, "1.21.44.01");
  assertEquals(server.memory_mb, 1024);
  assertEquals(server.game_port, 19150);
  assertEquals(server.transport, "raknet");
  assertEquals(server.status, "running");

  // old container replaced by managed one
  assertEquals(mock.containers.has(fixture.id), false);
  const managed = [...mock.containers.values()];
  assertEquals(managed.length, 1);
  assert(managed[0].id !== fixture.id);
  assert(
    (managed[0].spec.Labels as Record<string, string>)[
      "bds-manager.managed"
    ] === "true",
  );

  // data copied into DATA_DIR
  const copied = await Deno.readTextFile(
    path.join(dataDir, "servers", server.id, "server.properties"),
  );
  assert(copied.includes("server-name=Imported"), copied);
  assert(copied.includes("transport=raknet"), copied);
  const worldFile = await Deno.stat(
    path.join(
      dataDir,
      "servers",
      server.id,
      "worlds",
      "Bedrock level",
      "levelname.txt",
    ),
  );
  assert(worldFile.isFile);

  await Deno.remove(hostData, { recursive: true });
  await deps.cleanup();
});

Deno.test("SSE stream delivers hub events over real HTTP", async () => {
  const deps = await setupTestApp();
  const { app } = deps;
  const cookie = await deps.loginCookie();

  const server = Deno.serve({ hostname: "127.0.0.1", port: 0 }, app.fetch);
  const port = (server.addr as Deno.NetAddr).port;

  const controller = new AbortController();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/events`, {
      headers: { Cookie: cookie },
      signal: controller.signal,
    });
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("content-type"), "text/event-stream");

    const reader = res.body!.getReader();
    const readNext = (async () => {
      const decoder = new TextDecoder();
      let buf = "";
      while (!buf.includes("server:updated")) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
      }
      return buf;
    })();

    // trigger an event via the API
    const create = await fetch(`http://127.0.0.1:${port}/api/servers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "SSE Test" }),
    });
    assertEquals(create.status, 201);
    await create.text();

    const received = await Promise.race([
      readNext,
      new Promise<string>((_, reject) =>
        setTimeout(() => reject(new Error("SSE timeout")), 5000)
      ),
    ]);
    assert(
      received.includes("event: server:updated") ||
        received.includes("event:server:updated"),
      received,
    );
    assert(received.includes("server:updated"));
  } finally {
    controller.abort();
    await server.shutdown();
    await deps.cleanup();
  }
});

Deno.test("docker client execCommand and version create", async () => {
  const deps = await setupTestApp();
  const { app, mock } = deps;
  const cookie = await deps.loginCookie();

  const create = await app.request(
    "/api/servers",
    jsonReq(cookie, { name: "ExecTest" }, { method: "POST" }),
  );
  const { server } = await create.json();
  const container = [...mock.containers.values()][0];

  mock.execScript = (cmd) => {
    if (cmd[0] === "list") {
      return {
        exitCode: 0,
        output: "There are 2/10 players online:\nSteve, Alex\n",
      };
    }
    return { exitCode: 1, output: "unknown command\n" };
  };

  void server;
  const docker = new (await import("../../src/docker/client.ts")).DockerClient(
    deps.config.dockerHost,
  );
  const result = await docker.execCommand(container.id, ["list"]);
  assertEquals(result.exitCode, 0);
  assert(result.output.includes("Steve"), result.output);

  const failing = await docker.execCommand(container.id, ["bogus"]);
  assertEquals(failing.exitCode, 1);

  await deps.cleanup();
});

Deno.test("PUT /api/settings rejects invalid values without mutating the DB", async () => {
  const deps = await setupTestApp();
  const { app } = deps;
  const cookie = await deps.loginCookie();

  const before = await (await app.request("/api/settings", authed(cookie)))
    .json();
  assertEquals(before.settings.public_ip, "");

  for (const bad of ["999.1.1.1", "01.2.3.4", "example.com", "1.2.3"]) {
    const res = await app.request(
      "/api/settings",
      jsonReq(cookie, { public_ip: bad }, { method: "PUT" }),
    );
    assertEquals(res.status, 400, `expected 400 for ${bad}`);
    assertEquals((await res.json()).code, "INVALID_PUBLIC_IP");
  }

  const badBase = await app.request(
    "/api/settings",
    jsonReq(cookie, { udp_range_base: "100" }, { method: "PUT" }),
  );
  assertEquals(badBase.status, 400);
  await badBase.text();

  const badHome = await app.request(
    "/api/settings",
    jsonReq(cookie, { wg_home_ip: "not-an-ip" }, { method: "PUT" }),
  );
  assertEquals(badHome.status, 400);
  await badHome.text();

  const after = await (await app.request("/api/settings", authed(cookie)))
    .json();
  assertEquals(after.settings.public_ip, "");
  assertEquals(after.settings.udp_range_base, "20000");
  assertEquals(after.settings.wg_home_ip, "10.8.0.2");

  // valid update still works
  const ok = await app.request(
    "/api/settings",
    jsonReq(cookie, { public_ip: "203.0.113.4" }, { method: "PUT" }),
  );
  assertEquals(ok.status, 200);
  await ok.text();

  await deps.cleanup();
});

Deno.test("import container publishing its own SERVER_PORT keeps that port", async () => {
  const deps = await setupTestApp();
  const { app, mock } = deps;
  const cookie = await deps.loginCookie();

  const fixture = mock.createFixture({
    name: "self-published",
    env: ["EULA=TRUE", "VERSION=LATEST", "SERVER_PORT=19134"],
    running: true,
  });
  // publish the game port on the host like a real itzg container would
  (fixture.spec.HostConfig as Record<string, unknown>).PortBindings = {
    "19134/tcp": [{ HostPort: "19134" }],
    "19134/udp": [{ HostPort: "19134" }],
  };
  (fixture.spec.ExposedPorts as Record<string, unknown>) = {
    "19134/tcp": {},
    "19134/udp": {},
  };

  const res = await app.request(
    "/api/servers/import",
    jsonReq(cookie, { container: fixture.id }, { method: "POST" }),
  );
  assertEquals(res.status, 201);
  const { server } = await res.json();
  assertEquals(server.game_port, 19134);
  assertEquals(server.status, "running");

  const managed = [...mock.containers.values()];
  assertEquals(managed.length, 1);
  assert(managed[0].running, "imported server should be restarted");

  await deps.cleanup();
});

Deno.test("GET /api/servers/:id/logs validates tail", async () => {
  const deps = await setupTestApp();
  const { app } = deps;
  const cookie = await deps.loginCookie();

  const create = await app.request(
    "/api/servers",
    jsonReq(cookie, { name: "TailTest" }, { method: "POST" }),
  );
  const { server } = await create.json();

  for (const bad of ["abc", "0", "-5", "1.5"]) {
    const res = await app.request(
      `/api/servers/${server.id}/logs?tail=${bad}`,
      authed(cookie),
    );
    assertEquals(res.status, 400, `expected 400 for tail=${bad}`);
    await res.text();
  }
  const ok = await app.request(
    `/api/servers/${server.id}/logs?tail=50`,
    authed(cookie),
  );
  assertEquals(ok.status, 200);
  await ok.text();

  await deps.cleanup();
});
