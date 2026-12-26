import { assertEquals } from "@std/assert";
import { authed, setupTestApp } from "../helpers/deps.ts";

Deno.test("static SPA serving", async (t) => {
  const deps = await setupTestApp();
  const { app } = deps;
  const cookie = await deps.loginCookie();

  await t.step("GET / serves index.html", async () => {
    const res = await app.request("/", authed(cookie));
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("content-type")?.includes("text/html"), true);
    const text = await res.text();
    assertEquals(text.includes("<title>spa</title>"), true);
  });

  await t.step("GET /servers/demo falls back to index.html", async () => {
    const res = await app.request("/servers/demo", authed(cookie));
    assertEquals(res.status, 200);
    assertEquals(res.headers.get("content-type")?.includes("text/html"), true);
    const text = await res.text();
    assertEquals(text.includes("<title>spa</title>"), true);
  });

  await t.step("GET /assets/app.js serves static asset", async () => {
    const res = await app.request("/assets/app.js", authed(cookie));
    assertEquals(res.status, 200);
    const text = await res.text();
    assertEquals(text, "console.log(1)");
  });

  await t.step(
    "GET /api/does-not-exist returns JSON 404, not index.html",
    async () => {
      const res = await app.request("/api/does-not-exist", authed(cookie));
      assertEquals(res.status, 404);
      assertEquals(
        res.headers.get("content-type")?.includes("application/json"),
        true,
      );
      const body = await res.json();
      assertEquals(body.code, "NOT_FOUND");
    },
  );

  await t.step(
    "SPA fallback works without auth too (login page shell)",
    async () => {
      const res = await app.request("/settings");
      assertEquals(res.status, 200);
      assertEquals(
        res.headers.get("content-type")?.includes("text/html"),
        true,
      );
    },
  );

  await deps.cleanup();
});
