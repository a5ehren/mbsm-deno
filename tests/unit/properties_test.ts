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

Deno.test("udp block written as 16 contiguous lines with public IP", () => {
  const out = updateServerProperties("server-name=X\n", {}, {
    udpStart: 20000,
    publicIp: "203.0.113.5",
  });
  const lines = out.split("\n").filter(Boolean);
  assertEquals(lines[0], "server-name=X");
  const udpLines = lines.filter((l) => l.startsWith("server-udp-ports="));
  assertEquals(udpLines.length, 16);
  assertEquals(udpLines[0], "server-udp-ports=203.0.113.5:20000:20000");
  assertEquals(udpLines[15], "server-udp-ports=203.0.113.5:20015:20015");
  const firstIdx = lines.indexOf(udpLines[0]);
  assertEquals(lines.slice(firstIdx, firstIdx + 16), udpLines);
  assert(lines.includes("transport=nethernet"));
});

Deno.test("udp block omits ip prefix when publicIp empty", () => {
  const out = updateServerProperties("", {}, { udpStart: 20010 });
  assert(out.includes("server-udp-ports=20010:20010"));
  assert(!out.includes("::"));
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

Deno.test("old server-udp-ports lines are stripped and replaced in place", () => {
  const content =
    "a=1\nserver-udp-ports=1.2.3.4:20000:20000\nserver-udp-ports=1.2.3.4:20001:20001\nb=2\n";
  const out = updateServerProperties(content, {}, { udpStart: 20100 });
  const lines = out.split("\n").filter(Boolean);
  assertEquals(lines[0], "a=1");
  assertEquals(lines[1], "server-udp-ports=20100:20100");
  assertEquals(lines[17], "b=2");
  assertEquals(lines.filter((l) => l.includes("1.2.3.4")).length, 0);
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
