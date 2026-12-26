import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { getClientIp, isSecureRequest } from "../auth/middleware.ts";
import { type AuthService, SESSION_COOKIE_NAME } from "../auth/service.ts";
import type { AppConfig } from "../config.ts";

const loginSchema = z.object({
  password: z.string().min(1),
});

export function createAuthRoutes(authService: AuthService, config: AppConfig) {
  return new Hono()
    .get("/status", (c) => {
      const cookieValue = getCookie(c)[SESSION_COOKIE_NAME];
      const session = authService.validateSession(cookieValue);
      if (!session) {
        return c.json({ authenticated: false });
      }
      return c.json({ authenticated: true, expiresAt: session.expiresAt });
    })
    .post(
      "/login",
      zValidator("json", loginSchema, (result, c) => {
        if (!result.success) {
          const message = result.error.issues.map((i) => i.message).join("; ");
          return c.json({ error: message, code: "VALIDATION_ERROR" }, 400);
        }
      }),
      (c) => {
        const { password } = c.req.valid("json");
        const ip = getClientIp(c, config.trustProxy);
        const userAgent = c.req.header("User-Agent");
        const { cookieValue, expiresAt } = authService.login(
          password,
          ip,
          userAgent,
        );
        setCookie(c, SESSION_COOKIE_NAME, cookieValue, {
          httpOnly: true,
          sameSite: "Lax",
          path: "/",
          maxAge: 86400,
          secure: isSecureRequest(c, config.trustProxy),
        });
        return c.json({ authenticated: true, expiresAt });
      },
    )
    .post("/logout", (c) => {
      const cookieValue = getCookie(c)[SESSION_COOKIE_NAME];
      authService.logout(cookieValue);
      deleteCookie(c, SESSION_COOKIE_NAME, { path: "/" });
      return c.json({ ok: true });
    });
}
