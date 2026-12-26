import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { openDatabase } from "../../src/db/client.ts";
import { AuthService, SESSION_TTL_MS } from "../../src/auth/service.ts";
import { AppError } from "../../src/errors.ts";

function setup(overrides: Partial<{
  maxLoginAttempts: number;
  loginLockoutMinutes: number;
}> = {}) {
  const db = openDatabase(":memory:");
  let now = 1_000_000;
  const service = new AuthService(
    db,
    {
      loginPassword: "correct-password",
      sessionSecret: "test-secret",
      maxLoginAttempts: overrides.maxLoginAttempts ?? 3,
      loginLockoutMinutes: overrides.loginLockoutMinutes ?? 15,
    },
    () => now,
  );
  return { db, service, setNow: (t: number) => (now = t), getNow: () => now };
}

Deno.test("verifyPassword accepts correct and rejects wrong passwords", () => {
  const { service, db } = setup();
  assert(service.verifyPassword("correct-password"));
  assertEquals(service.verifyPassword("wrong"), false);
  assertEquals(service.verifyPassword(""), false);
  db.close();
});

Deno.test("successful login returns verifiable cookie and creates session", () => {
  const { service, db } = setup();
  const { cookieValue, expiresAt } = service.login(
    "correct-password",
    "1.2.3.4",
    "agent",
  );
  assert(cookieValue.includes("."));
  assertEquals(expiresAt, 1_000_000 + SESSION_TTL_MS);
  const session = service.validateSession(cookieValue);
  assert(session);
  assertEquals(session.ip, "1.2.3.4");
  assertEquals(session.userAgent, "agent");
  db.close();
});

Deno.test("wrong password throws 401 and increments attempts", () => {
  const { service, db } = setup();
  try {
    service.login("nope", "1.2.3.4");
    throw new Error("should have thrown");
  } catch (err) {
    assert(err instanceof AppError);
    assertEquals(err.status, 401);
    assertEquals(err.code, "INVALID_CREDENTIALS");
  }
  const row = db.raw.prepare("SELECT attempts FROM login_attempts WHERE ip = ?")
    .get("1.2.3.4") as {
      attempts: number;
    };
  assertEquals(row.attempts, 1);
  db.close();
});

Deno.test("lockout after N failures returns 429 with retryAfter", () => {
  const { service, db } = setup({ maxLoginAttempts: 3 });
  for (let i = 0; i < 2; i++) {
    try {
      service.login("bad", "9.9.9.9");
    } catch (err) {
      assertEquals((err as AppError).status, 401);
    }
  }
  try {
    service.login("bad", "9.9.9.9");
    throw new Error("should have thrown");
  } catch (err) {
    assert(err instanceof AppError);
    assertEquals(err.status, 429);
    assertEquals(err.code, "ACCOUNT_LOCKED");
    assertEquals(err.retryAfterSeconds, 15 * 60);
  }
  // even correct password is rejected while locked
  try {
    service.login("correct-password", "9.9.9.9");
    throw new Error("should have thrown");
  } catch (err) {
    assertEquals((err as AppError).status, 429);
  }
  db.close();
});

Deno.test("expired lockout resets attempts and allows login", () => {
  const { service, db, setNow, getNow } = setup({
    maxLoginAttempts: 2,
    loginLockoutMinutes: 15,
  });
  for (let i = 0; i < 2; i++) {
    try {
      service.login("bad", "5.5.5.5");
    } catch {
      // expected
    }
  }
  // advance past lockout window
  setNow(getNow() + 16 * 60_000);
  const { cookieValue } = service.login("correct-password", "5.5.5.5");
  assert(service.validateSession(cookieValue));
  // attempts row cleared on successful login
  assertEquals(
    db.raw.prepare("SELECT COUNT(*) AS c FROM login_attempts").get() as {
      c: number;
    },
    {
      c: 0,
    },
  );
  db.close();
});

Deno.test("tampered HMAC signature is rejected", () => {
  const { service, db } = setup();
  const { cookieValue } = service.login("correct-password", "1.1.1.1");
  const [token] = cookieValue.split(".");
  const tampered = `${token}.${"0".repeat(64)}`;
  assertEquals(service.validateSession(tampered), null);
  const tamperedToken = `${"f".repeat(64)}.${cookieValue.split(".")[1]}`;
  assertEquals(service.validateSession(tamperedToken), null);
  assertEquals(service.validateSession("garbage"), null);
  assertEquals(service.validateSession(undefined), null);
  db.close();
});

Deno.test("expired sessions are rejected", () => {
  const { service, db, setNow, getNow } = setup();
  const { cookieValue } = service.login("correct-password", "1.1.1.1");
  setNow(getNow() + SESSION_TTL_MS + 1);
  assertEquals(service.validateSession(cookieValue), null);
  db.close();
});

Deno.test("logout revokes the session", () => {
  const { service, db } = setup();
  const { cookieValue } = service.login("correct-password", "1.1.1.1");
  service.logout(cookieValue);
  assertEquals(service.validateSession(cookieValue), null);
  service.logout(undefined); // no-op
  db.close();
});

Deno.test("pruneExpired removes expired sessions and stale lockouts", () => {
  const { service, db, setNow, getNow } = setup({ maxLoginAttempts: 1 });
  const { cookieValue } = service.login("correct-password", "1.1.1.1");
  try {
    service.login("bad", "2.2.2.2");
  } catch {
    // locked
  }
  setNow(getNow() + SESSION_TTL_MS + 1);
  const result = service.pruneExpired();
  assertEquals(result.sessionsDeleted, 1);
  assertEquals(result.lockoutsDeleted, 1);
  assertEquals(service.validateSession(cookieValue), null);
  const again = service.pruneExpired();
  assertEquals(again.sessionsDeleted, 0);
  assertEquals(again.lockoutsDeleted, 0);
  db.close();
});

Deno.test("successful login clears previous failed attempts", () => {
  const { service, db } = setup({ maxLoginAttempts: 5 });
  try {
    service.login("bad", "3.3.3.3");
  } catch {
    // expected
  }
  service.login("correct-password", "3.3.3.3");
  const row = db.raw.prepare(
    "SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ?",
  )
    .get("3.3.3.3") as { c: number };
  assertEquals(row.c, 0);
  db.close();
});

Deno.test("distinct sessions have distinct cookies", () => {
  const { service, db } = setup();
  const a = service.login("correct-password", "1.1.1.1");
  const b = service.login("correct-password", "1.1.1.1");
  assertNotEquals(a.cookieValue, b.cookieValue);
  db.close();
});
