import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { AppError } from "./errors.ts";
import type { AppConfig } from "./config.ts";
import type { AppDatabase } from "./db/client.ts";
import type { AuthService } from "./auth/service.ts";
import { csrfOriginCheck, requireAuth } from "./auth/middleware.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createServerRoutes } from "./routes/servers.ts";
import { createSettingsRoutes } from "./routes/settings.ts";
import { createStreamRoutes } from "./routes/stream.ts";
import type { ServerLifecycleService } from "./docker/lifecycle.ts";
import { DockerApiError } from "./docker/client.ts";
import type { RealtimeHub } from "./realtime/hub.ts";

export interface AppDeps {
  config: AppConfig;
  db: AppDatabase;
  authService: AuthService;
  lifecycle: ServerLifecycleService;
  hub: RealtimeHub;
}

export function createApp(deps: AppDeps) {
  const { config, authService, lifecycle, hub } = deps;

  const app = new Hono()
    .get("/api/health", (c) => c.json({ status: "ok", version: "0.1.0" }))
    .use("/api/*", csrfOriginCheck(config.trustProxy))
    .route("/api/auth", createAuthRoutes(authService, config))
    .use("/api/*", requireAuth(authService))
    .route("/api/servers", createServerRoutes(lifecycle))
    .route("/api", createSettingsRoutes(lifecycle))
    .route("/api", createStreamRoutes(hub));

  app.notFound((c) => c.json({ error: "Not found", code: "NOT_FOUND" }, 404));

  app.onError((err, c) => {
    if (err instanceof AppError) {
      if (err.retryAfterSeconds !== undefined) {
        c.header("Retry-After", String(err.retryAfterSeconds));
      }
      const body: { error: string; code?: string; retryAfterSeconds?: number } =
        {
          error: err.message,
        };
      if (err.code) body.code = err.code;
      if (err.retryAfterSeconds !== undefined) {
        body.retryAfterSeconds = err.retryAfterSeconds;
      }
      return c.json(body, err.status as ContentfulStatusCode);
    }
    if (err instanceof DockerApiError) {
      if (err.statusCode === 404) {
        return c.json({ error: err.message, code: "DOCKER_NOT_FOUND" }, 404);
      }
      if (err.statusCode === 409) {
        return c.json({ error: err.message, code: "DOCKER_CONFLICT" }, 409);
      }
      return c.json({ error: err.message, code: "DOCKER_ERROR" }, 502);
    }
    console.error("Unhandled error:", err);
    return c.json(
      { error: "Internal server error", code: "INTERNAL_ERROR" },
      500,
    );
  });

  return app;
}

export type AppType = ReturnType<typeof createApp>;
