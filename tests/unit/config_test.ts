import {
  assert,
  assertEquals,
  assertNotEquals,
  assertThrows,
} from "@std/assert";
import { isValidIpv4, loadConfig } from "../../src/config.ts";

function baseEnv(): Record<string, string> {
  return {
    DATA_DIR: "/tmp/mbsm-test-data",
    LOGIN_PASSWORD: "secret",
  };
}

Deno.test("loadConfig fails closed when LOGIN_PASSWORD is missing", () => {
  assertThrows(
    () => loadConfig({ DATA_DIR: "/tmp/x" }),
    Error,
    "LOGIN_PASSWORD",
  );
});

Deno.test("loadConfig fails when DATA_DIR is missing", () => {
  assertThrows(() => loadConfig({ LOGIN_PASSWORD: "x" }), Error);
});

Deno.test("loadConfig applies defaults", () => {
  const cfg = loadConfig(baseEnv());
  assertEquals(cfg.port, 3001);
  assertEquals(cfg.host, "0.0.0.0");
  assertEquals(cfg.maxLoginAttempts, 5);
  assertEquals(cfg.loginLockoutMinutes, 15);
  assertEquals(cfg.publicIp, "");
  assertEquals(cfg.maxUploadMb, 500);
  assertEquals(cfg.nodeEnv, "development");
  assertEquals(cfg.trustProxy, false);
  assertEquals(cfg.dataDir, "/tmp/mbsm-test-data");
});

Deno.test("loadConfig auto-generates a session secret when unset or empty", () => {
  const a = loadConfig(baseEnv());
  const b = loadConfig({ ...baseEnv(), SESSION_SECRET: "" });
  assertEquals(a.sessionSecret.length, 64);
  assertEquals(b.sessionSecret.length, 64);
  assertNotEquals(a.sessionSecret, b.sessionSecret);
  const c = loadConfig({ ...baseEnv(), SESSION_SECRET: "fixed" });
  assertEquals(c.sessionSecret, "fixed");
});

Deno.test("loadConfig parses numeric and boolean fields", () => {
  const cfg = loadConfig({
    ...baseEnv(),
    PORT: "8080",
    MAX_LOGIN_ATTEMPTS: "3",
    TRUST_PROXY: "true",
    NODE_ENV: "production",
  });
  assertEquals(cfg.port, 8080);
  assertEquals(cfg.maxLoginAttempts, 3);
  assertEquals(cfg.trustProxy, true);
  assertEquals(cfg.nodeEnv, "production");
  assertEquals(
    loadConfig({ ...baseEnv(), TRUST_PROXY: "0" }).trustProxy,
    false,
  );
  assertEquals(loadConfig({ ...baseEnv(), TRUST_PROXY: "1" }).trustProxy, true);
});

Deno.test("loadConfig rejects invalid public IP", () => {
  assertThrows(() => loadConfig({ ...baseEnv(), PUBLIC_IP: "example.com" }));
  assertThrows(() => loadConfig({ ...baseEnv(), PUBLIC_IP: "256.1.1.1" }));
  assertThrows(() => loadConfig({ ...baseEnv(), PUBLIC_IP: "01.2.3.4" }));
  assertThrows(() => loadConfig({ ...baseEnv(), PUBLIC_IP: "1.2.3" }));
  const cfg = loadConfig({ ...baseEnv(), PUBLIC_IP: "203.0.113.7" });
  assertEquals(cfg.publicIp, "203.0.113.7");
});

Deno.test("isValidIpv4 strictness", () => {
  assert(isValidIpv4("0.0.0.0"));
  assert(isValidIpv4("255.255.255.255"));
  assert(isValidIpv4("192.168.1.1"));
  assertEquals(isValidIpv4("01.1.1.1"), false);
  assertEquals(isValidIpv4("1.1.1.256"), false);
  assertEquals(isValidIpv4("1.1.1"), false);
  assertEquals(isValidIpv4("1.1.1.1.1"), false);
  assertEquals(isValidIpv4("a.b.c.d"), false);
  assertEquals(isValidIpv4(""), false);
});
