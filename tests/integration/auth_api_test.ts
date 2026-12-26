import { assert, assertEquals } from "@std/assert";
import { setupTestApp } from "../helpers/deps.ts";

async function setup(overrides: Record<string, string> = {}) {
  const deps = await setupTestApp(overrides);
  return { app: deps.app, db: deps.db, cleanup: deps.cleanup };
}

function extractCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/bds_session=([^;]+)/);
  return match ? `bds_session=${match[1]}` : "";
}

Deno.test("GET /api/health is open", async () => {
  const { app, cleanup } = await setup();
  const res = await app.request("/api/health");
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { status: "ok", version: "0.1.0" });
  await cleanup();
});

Deno.test("GET /api/auth/status is unauthenticated by default", async () => {
  const { app, cleanup } = await setup();
  const res = await app.request("/api/auth/status");
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { authenticated: false });
  await cleanup();
});

Deno.test("unauthenticated request to protected /api/* returns 401", async () => {
  const { app, cleanup } = await setup();
  const res = await app.request("/api/servers");
  assertEquals(res.status, 401);
  const body = await res.json();
  assertEquals(body.code, "UNAUTHORIZED");
  await cleanup();
});

Deno.test("login with wrong password returns 401, then 429 with Retry-After after threshold", async () => {
  const { app, cleanup } = await setup();
  const post = () =>
    app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "wrong" }),
    });
  const r1 = await post();
  assertEquals(r1.status, 401);
  assertEquals((await r1.json()).code, "INVALID_CREDENTIALS");
  await (await post()).text();
  const r3 = await post();
  assertEquals(r3.status, 429);
  assertEquals((await r3.json()).code, "ACCOUNT_LOCKED");
  const retryAfter = r3.headers.get("retry-after");
  assert(retryAfter);
  assert(Number(retryAfter) > 0);
  // correct password also blocked during lockout
  const r4 = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "correct-password" }),
  });
  assertEquals(r4.status, 429);
  await cleanup();
});

Deno.test("valid login sets HttpOnly SameSite=Lax cookie and authenticates subsequent requests", async () => {
  const { app, cleanup } = await setup();
  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "correct-password" }),
  });
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.authenticated, true);
  assert(typeof body.expiresAt === "number");
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert(setCookie.includes("HttpOnly"), setCookie);
  assert(setCookie.includes("SameSite=Lax"), setCookie);
  assert(setCookie.includes("Path=/"), setCookie);

  const cookie = extractCookie(res);
  const status = await app.request("/api/auth/status", {
    headers: { Cookie: cookie },
  });
  assertEquals((await status.json()).authenticated, true);

  // authenticated requests pass the auth guard (200, not 401)
  const protectedRes = await app.request("/api/servers", {
    headers: { Cookie: cookie },
  });
  assertEquals(protectedRes.status, 200);
  await protectedRes.text();
  await cleanup();
});

Deno.test("login validation error returns VALIDATION_ERROR", async () => {
  const { app, cleanup } = await setup();
  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "" }),
  });
  assertEquals(res.status, 400);
  assertEquals((await res.json()).code, "VALIDATION_ERROR");
  await cleanup();
});

Deno.test("CSRF origin mismatch returns 403", async () => {
  const { app, cleanup } = await setup();
  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example.com",
      Host: "localhost:3001",
    },
    body: JSON.stringify({ password: "correct-password" }),
  });
  assertEquals(res.status, 403);
  assertEquals((await res.json()).code, "CSRF_ORIGIN_MISMATCH");
  await cleanup();
});

Deno.test("matching origin passes CSRF check", async () => {
  const { app, cleanup } = await setup();
  const res = await app.request("/api/auth/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost",
      Host: "localhost",
    },
    body: JSON.stringify({ password: "correct-password" }),
  });
  assertEquals(res.status, 200);
  await res.text();
  await cleanup();
});

Deno.test("logout clears cookie and revokes session", async () => {
  const { app, cleanup } = await setup();
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "correct-password" }),
  });
  const cookie = extractCookie(login);
  await login.text();

  const logout = await app.request("/api/auth/logout", {
    method: "POST",
    headers: { Cookie: cookie },
  });
  assertEquals(logout.status, 200);
  assertEquals(await logout.json(), { ok: true });
  const cleared = logout.headers.get("set-cookie") ?? "";
  assert(cleared.includes("bds_session=;"), cleared);

  const status = await app.request("/api/auth/status", {
    headers: { Cookie: cookie },
  });
  assertEquals((await status.json()).authenticated, false);
  await cleanup();
});
