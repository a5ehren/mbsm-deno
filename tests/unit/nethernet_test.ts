import { assertEquals } from "@std/assert";
import { openDatabase } from "../../src/db/client.ts";
import {
  allocateGamePort,
  allocateUdpBlock,
  extractPublishedPorts,
} from "../../src/bedrock/nethernet.ts";
import type { DockerContainerSummary } from "../../src/docker/client.ts";

function insertServer(
  db: ReturnType<typeof openDatabase>,
  id: string,
  gamePort: number,
  udpStart: number,
) {
  db.raw.prepare(
    `INSERT INTO servers (id, name, container_id, version, memory_mb, game_port, udp_start, transport, healthcheck_json, created_at, updated_at)
     VALUES (?, ?, NULL, 'LATEST', 2048, ?, ?, 'nethernet', '{}', 1, 1)`,
  ).run(id, id, gamePort, udpStart);
}

function liveContainer(
  publicPorts: number[],
  serverId?: string,
): DockerContainerSummary {
  return {
    Id: "abc",
    Names: ["/x"],
    Image: "img",
    State: "running",
    Status: "running",
    Labels: serverId ? { "bds-manager.server-id": serverId } : {},
    Ports: publicPorts.map((p) => ({
      PrivatePort: p,
      PublicPort: p,
      Type: "udp",
    })),
  };
}

Deno.test("allocateUdpBlock returns base when free", () => {
  const db = openDatabase(":memory:");
  assertEquals(allocateUdpBlock(db, [], { basePort: 20000 }), 20000);
  db.close();
});

Deno.test("allocateUdpBlock skips blocks overlapping db allocations", () => {
  const db = openDatabase(":memory:");
  insertServer(db, "s1", 19132, 20000);
  assertEquals(allocateUdpBlock(db, [], { basePort: 20000 }), 20016);
  db.close();
});

Deno.test("allocateUdpBlock respects live published ports", () => {
  const db = openDatabase(":memory:");
  const live = [liveContainer([20016])];
  // block at 20016 overlaps live port 20016; 20017..20032 does not
  assertEquals(allocateUdpBlock(db, live, { basePort: 20016 }), 20017);
  db.close();
});

Deno.test("allocateUdpBlock validates requestedStart range", () => {
  const db = openDatabase(":memory:");
  for (const bad of [80, 100, 65521]) {
    try {
      allocateUdpBlock(db, [], { requestedStart: bad });
      throw new Error("should throw");
    } catch (err) {
      assertEquals((err as { status: number }).status, 400);
    }
  }
  db.close();
});

Deno.test("allocateUdpBlock rejects overlapping requestedStart with 409", () => {
  const db = openDatabase(":memory:");
  insertServer(db, "s1", 19132, 20000);
  try {
    allocateUdpBlock(db, [], { requestedStart: 20008 });
    throw new Error("should throw");
  } catch (err) {
    assertEquals((err as { status: number }).status, 409);
    assertEquals((err as { code: string }).code, "PORT_CONFLICT");
  }
  // excludeServerId allows reuse of own block
  assertEquals(
    allocateUdpBlock(db, [], { requestedStart: 20000, excludeServerId: "s1" }),
    20000,
  );
  db.close();
});

Deno.test("allocateGamePort defaults to 19132 then next free", () => {
  const db = openDatabase(":memory:");
  assertEquals(allocateGamePort(db, []), 19132);
  insertServer(db, "s1", 19132, 20000);
  assertEquals(allocateGamePort(db, []), 19133);
  db.close();
});

Deno.test("allocateGamePort rejects conflicts incl live containers", () => {
  const db = openDatabase(":memory:");
  insertServer(db, "s1", 19132, 20000);
  for (const live of [[], [liveContainer([19333])]]) {
    try {
      allocateGamePort(db, live, {
        requestedPort: live.length ? 19333 : 19132,
      });
      throw new Error("should throw");
    } catch (err) {
      assertEquals((err as { status: number }).status, 409);
    }
  }
  // udp block ports also count as used
  try {
    allocateGamePort(db, [], { requestedPort: 20005 });
    throw new Error("should throw");
  } catch (err) {
    assertEquals((err as { status: number }).status, 409);
  }
  db.close();
});

Deno.test("extractPublishedPorts excludes labeled server", () => {
  const ports = extractPublishedPorts(
    [liveContainer([1, 2], "srv-a"), liveContainer([3], "srv-b")],
    "srv-a",
  );
  assertEquals([...ports], [3]);
});
