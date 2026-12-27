import path from "node:path";
import { Hono } from "hono";
import { serveStatic } from "@hono/deno";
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
import { DockerApiError, type DockerClient } from "./docker/client.ts";
import type { PlayerService } from "./bedrock/players.ts";
import { createPlayerRoutes } from "./routes/players.ts";
import { createFileRoutes } from "./routes/files.ts";
import { createBackupRoutes } from "./routes/backups.ts";
import { createAddonRoutes } from "./routes/addons.ts";
import { createWorldRoutes } from "./routes/worlds.ts";
import {
  createServerAllowlistRoutes,
  createUserRoutes,
} from "./routes/users.ts";
import type { UserService } from "./bedrock/users.ts";
import type { LibraryService } from "./bedrock/library.ts";
import { createLibraryRoutes } from "./routes/library.ts";
import type { RealtimeHub } from "./realtime/hub.ts";

export interface AppDeps {
  config: AppConfig;
  db: AppDatabase;
  authService: AuthService;
  lifecycle: ServerLifecycleService;
  hub: RealtimeHub;
  players: PlayerService;
  docker: DockerClient;
  users: UserService;
  library: LibraryService;
  staticDir?: string;
}

export function createApp(deps: AppDeps) {
  const {
    config,
    authService,
    lifecycle,
    hub,
    players,
    docker,
    users,
    library,
  } = deps;

  const app = new Hono()
    .get("/api/health", (c) => c.json({ status: "ok", version: "0.1.0" }))
    .use("/api/*", csrfOriginCheck(config.trustProxy))
    .route("/api/auth", createAuthRoutes(authService, config))
    .use("/api/*", requireAuth(authService))
    .route("/api/servers", createServerRoutes(lifecycle))
    .route("/api/servers", createPlayerRoutes(players))
    .route("/api/servers", createFileRoutes(lifecycle, config))
    .route("/api/servers", createBackupRoutes(lifecycle, config, docker, hub))
    .route("/api/servers", createAddonRoutes(lifecycle, config, hub))
    .route(
      "/api/servers",
      createWorldRoutes(lifecycle, docker, hub, config, library),
    )
    .route("/api/servers", createServerAllowlistRoutes(users))
    .route("/api/users", createUserRoutes(users))
    .route("/api/library", createLibraryRoutes(library, config))
    .route("/api", createSettingsRoutes(lifecycle))
    .route(
      "/api",
      createStreamRoutes({ hub, lifecycle, players, docker, config }),
    );

  // API misses must always be JSON 404s — never fall through to the SPA.
  app.all(
    "/api/*",
    (c) => c.json({ error: "Not found", code: "NOT_FOUND" }, 404),
  );

  const staticDir = deps.staticDir ?? path.resolve("web/dist");
  app.get("/*", serveStatic({ root: staticDir }));
  app.get("/*", async (c) => {
    try {
      const html = await Deno.readTextFile(path.join(staticDir, "index.html"));
      return c.html(html);
    } catch {
      return c.json({ error: "Not found", code: "NOT_FOUND" }, 404);
    }
  });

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
