import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "@hono/deno";
import { getCookie } from "hono/cookie";
import {
  type AuthService,
  SESSION_COOKIE_NAME,
  type SessionRecord,
} from "./service.ts";

export function getClientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header("X-Forwarded-For");
    if (xff) {
      const first = xff.split(",")[0]?.trim();
      if (first) return first;
    }
  }
  try {
    const info = getConnInfo(c);
    return info.remote.address ?? "127.0.0.1";
  } catch {
    // invoked via app.request() without Deno ServeHandlerInfo
    return "127.0.0.1";
  }
}

export function isSecureRequest(c: Context, trustProxy: boolean): boolean {
  if (new URL(c.req.url).protocol === "https:") return true;
  if (trustProxy) {
    const proto = c.req.header("X-Forwarded-Proto")?.split(",")[0]?.trim();
    if (proto === "https") return true;
  }
  return false;
}

export function isOriginAllowed(c: Context, trustProxy: boolean): boolean {
  const source = c.req.header("Origin") ?? c.req.header("Referer");
  if (!source) return true;
  let sourceHost: string | null = null;
  try {
    sourceHost = new URL(source).host;
  } catch {
    sourceHost = null;
  }
  const host = trustProxy
    ? (c.req.header("X-Forwarded-Host")?.split(",")[0]?.trim() ??
      c.req.header("Host"))
    : c.req.header("Host");
  return !!sourceHost && !!host && sourceHost === host;
}

export function csrfOriginCheck(trustProxy: boolean): MiddlewareHandler {
  return async (c, next) => {
    if (
      ["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method) &&
      !isOriginAllowed(c, trustProxy)
    ) {
      return c.json({
        error: "Origin mismatch",
        code: "CSRF_ORIGIN_MISMATCH",
      }, 403);
    }
    await next();
  };
}

export function requireAuth(authService: AuthService): MiddlewareHandler {
  return async (c, next) => {
    const cookieValue = getCookie(c)[SESSION_COOKIE_NAME];
    const session = authService.validateSession(cookieValue);
    if (!session) {
      return c.json({ error: "Unauthorized", code: "UNAUTHORIZED" }, 401);
    }
    c.set("session", session);
    await next();
  };
}

export type { SessionRecord };
