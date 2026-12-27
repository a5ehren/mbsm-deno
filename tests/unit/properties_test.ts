import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  parseServerProperties,
  updateServerProperties,
} from "../../src/bedrock/properties.ts";
import { AppError } from "../../src/errors.ts";

Deno.test("parseServerProperties skips comments and blanks, splits on first =", () => {
  const content = "# comment\n\nserver-name=My=Server\nmax-players=10\n";
  const props = parseServerProperties(content);
  assertEquals(props["server-name"], "My=Server");
  assertEquals(props["max-players"], "10");
  assertEquals(Object.keys(props).length, 2);
});

Deno.test("update preserves comments, blanks, order, and CRLF EOL", () => {
  const content = "# header\r\nserver-name=A\r\n\r\nmax-players=10\r\n";
  const out = updateServerProperties(content, { "max-players": "20" });
  assertEquals(out, "# header\r\nserver-name=A\r\n\r\nmax-players=20\r\n");
});

Deno.test("update appends missing keys at the end", () => {
  const out = updateServerProperties("a=1\n", { b: "2" });
  assertEquals(out, "a=1\nb=2\n");
});

Deno.test("update replaces first occurrence and drops duplicates of updated keys", () => {
  const out = updateServerProperties("a=1\na=2\n", { a: "3" });
  assertEquals(out, "a=3\n");
});

Deno.test("udp written as a single range line with server-public-ip", () => {
  const out = updateServerProperties("server-name=X\n", {}, {
    udpStart: 20000,
    publicIp: "203.0.113.5",
  });
  const lines = out.split("\n").filter(Boolean);
  assertEquals(lines[0], "server-name=X");
  const udpLines = lines.filter((l) => l.startsWith("server-udp-ports="));
  assertEquals(udpLines.length, 1);
  assertEquals(udpLines[0], "server-udp-ports=20000-20015:20000-20015");
  assert(lines.includes("server-public-ip=203.0.113.5"));
  assert(lines.includes("transport=nethernet"));
});

Deno.test("server-public-ip written even when empty", () => {
  const out = updateServerProperties("", {}, { udpStart: 20010, publicIp: "" });
  assert(out.includes("server-udp-ports=20010-20025:20010-20025"));
  assert(out.includes("server-public-ip="));
  const lines = out.split("\n").filter(Boolean);
  assert(lines.includes("server-public-ip="));
});

Deno.test("server-public-ip replaced in place, duplicates dropped", () => {
  const content =
    "a=1\nserver-public-ip=1.1.1.1\nb=2\nserver-public-ip=2.2.2.2\n";
  const out = updateServerProperties(content, {}, {
    udpStart: 20000,
    publicIp: "192.168.1.10",
  });
  const lines = out.split("\n").filter(Boolean);
  assertEquals(lines[0], "a=1");
  assertEquals(lines[1], "server-public-ip=192.168.1.10");
  assertEquals(lines[2], "b=2");
  assertEquals(
    lines.filter((l) => l.startsWith("server-public-ip=")).length,
    1,
  );
  assert(!out.includes("1.1.1.1"));
  assert(!out.includes("2.2.2.2"));
});

Deno.test("clearing publicIp empties server-public-ip instead of leaving stale ip", () => {
  const content = "server-public-ip=203.0.113.5\n";
  const out = updateServerProperties(content, {}, {
    udpStart: 20000,
    publicIp: "",
  });
  assert(
    out.includes("server-public-ip=\n") || out.endsWith("server-public-ip="),
  );
  assert(!out.includes("203.0.113.5"));
});

Deno.test("updates server-public-ip ignored when opts.publicIp authoritative", () => {
  const out = updateServerProperties("", { "server-public-ip": "9.9.9.9" }, {
    udpStart: 20000,
    publicIp: "192.168.1.10",
  });
  assert(out.includes("server-public-ip=192.168.1.10"));
  assert(!out.includes("9.9.9.9"));
});

Deno.test("invalid publicIp throws AppError 400 INVALID_PUBLIC_IP", () => {
  try {
    updateServerProperties("", {}, { udpStart: 20000, publicIp: "999.1.1.1" });
    throw new Error("should throw");
  } catch (err) {
    assert(err instanceof AppError);
    assertEquals((err as AppError).status, 400);
    assertEquals((err as AppError).code, "INVALID_PUBLIC_IP");
  }
  assertThrows(() =>
    updateServerProperties("", {}, {
      udpStart: 20000,
      publicIp: "host.example.com",
    })
  );
});

Deno.test("legacy 16 ip-prefixed udp lines stripped, replaced with 1 range line in place", () => {
  const legacyUdp = Array.from(
    { length: 16 },
    (_, i) => `server-udp-ports=1.2.3.4:${20000 + i}:${20000 + i}`,
  ).join("\n");
  const content = `a=1\n${legacyUdp}\nb=2\n`;
  const out = updateServerProperties(content, {}, { udpStart: 20100 });
  const lines = out.split("\n").filter(Boolean);
  assertEquals(lines[0], "a=1");
  assertEquals(lines[1], "server-udp-ports=20100-20115:20100-20115");
  assertEquals(lines[2], "b=2");
  assertEquals(lines.length, 4); // + appended transport=nethernet
  assertEquals(lines.filter((l) => l.includes("1.2.3.4")).length, 0);
});

Deno.test("existing range line stripped and rewritten", () => {
  const content = "server-udp-ports=20000-20015:20000-20015\nz=1\n";
  const out = updateServerProperties(content, {}, { udpStart: 21000 });
  const lines = out.split("\n").filter(Boolean);
  assertEquals(lines[0], "server-udp-ports=21000-21015:21000-21015");
  assertEquals(lines[1], "z=1");
  assertEquals(
    lines.filter((l) => l.startsWith("server-udp-ports=")).length,
    1,
  );
});

Deno.test("updates server-udp-ports never duplicates", () => {
  const out = updateServerProperties("", { "server-udp-ports": "1-2:1-2" }, {
    udpStart: 20000,
  });
  assert(!out.includes("1-2:1-2"));
  assert(out.includes("server-udp-ports=20000-20015:20000-20015"));
});

Deno.test("explicit transport=raknet preserved when not forced", () => {
  const out = updateServerProperties("transport=raknet\n", {}, {
    udpStart: 20000,
  });
  assert(out.includes("transport=raknet"));
  assert(!out.includes("transport=nethernet"));
});

Deno.test("transport defaults to nethernet when absent", () => {
  const out = updateServerProperties("a=1\n", {}, { udpStart: 20000 });
  assert(out.includes("transport=nethernet"));
});

Deno.test("forceTransport overrides explicit transport", () => {
  const out = updateServerProperties("transport=raknet\n", {}, {
    udpStart: 20000,
    transport: "raknet",
    forceTransport: true,
  });
  assert(out.includes("transport=raknet"));
  const out2 = updateServerProperties("transport=raknet\n", {}, {
    transport: "nethernet",
    forceTransport: true,
  });
  assert(out2.includes("transport=nethernet"));
  assert(!out2.includes("transport=raknet"));
});
