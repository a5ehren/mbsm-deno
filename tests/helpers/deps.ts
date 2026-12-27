import { type AppDatabase, openDatabase } from "../../src/db/client.ts";
import { AuthService } from "../../src/auth/service.ts";
import { type AppType, createApp } from "../../src/app.ts";
import { type AppConfig, loadConfig } from "../../src/config.ts";
import { DockerClient } from "../../src/docker/client.ts";
import { ServerLifecycleService } from "../../src/docker/lifecycle.ts";
import { RealtimeHub } from "../../src/realtime/hub.ts";
import { MockDocker } from "./mock_docker.ts";
import { PlayerService } from "../../src/bedrock/players.ts";
import { UserService } from "../../src/bedrock/users.ts";
import { LibraryService } from "../../src/bedrock/library.ts";

export interface TestDeps {
  app: AppType;
  db: AppDatabase;
  authService: AuthService;
  lifecycle: ServerLifecycleService;
  players: PlayerService;
  users: UserService;
  library: LibraryService;
  hub: RealtimeHub;
  mock: MockDocker;
  config: AppConfig;
  dataDir: string;
  staticDir: string;
  loginCookie: () => Promise<string>;
  cleanup: () => Promise<void>;
}

export async function setupTestApp(
  configOverrides: Record<string, string> = {},
): Promise<TestDeps> {
  const dataDir = await Deno.makeTempDir({ prefix: "mbsm-test-" });
  const mock = new MockDocker();
  await mock.start();
  const config = loadConfig({
    DATA_DIR: dataDir,
    LOGIN_PASSWORD: "correct-password",
    SESSION_SECRET: "test-secret",
    MAX_LOGIN_ATTEMPTS: "3",
    DOCKER_HOST: mock.host,
    ...configOverrides,
  });
  const db = openDatabase(":memory:");
  const authService = new AuthService(db, config);
  const docker = new DockerClient(config.dockerHost);
  const hub = new RealtimeHub();
  const lifecycle = new ServerLifecycleService(config, db, docker, hub);
  const players = new PlayerService(lifecycle, docker, hub, {
    fetchFn: () => Promise.reject(new Error("no network in tests")),
  });
  const users = new UserService(db, lifecycle, docker, {
    fetchFn: () => Promise.reject(new Error("no network in tests")),
  });
  const library = new LibraryService(config, db, lifecycle, docker, hub);
  const staticDir = `${dataDir}/static`;
  await Deno.mkdir(`${staticDir}/assets`, { recursive: true });
  await Deno.writeTextFile(
    `${staticDir}/index.html`,
    "<!doctype html><title>spa</title>",
  );
  await Deno.writeTextFile(`${staticDir}/assets/app.js`, "console.log(1)");
  const app = createApp({
    config,
    db,
    authService,
    lifecycle,
    hub,
    players,
    docker,
    users,
    library,
    staticDir,
  });

  return {
    app,
    staticDir,
    db,
    authService,
    lifecycle,
    players,
    users,
    library,
    hub,
    mock,
    config,
    dataDir,
    async loginCookie() {
      const res = await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "correct-password" }),
      });
      const setCookie = res.headers.get("set-cookie") ?? "";
      await res.text();
      const match = setCookie.match(/bds_session=([^;]+)/);
      if (!match) throw new Error("login failed");
      return `bds_session=${match[1]}`;
    },
    async cleanup() {
      db.close();
      await mock.close();
      await Deno.remove(dataDir, { recursive: true }).catch(() => {});
    },
  };
}

export function authed(cookie: string, init: RequestInit = {}): RequestInit {
  return {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Cookie: cookie,
    },
  };
}

export function jsonReq(
  cookie: string,
  body: unknown,
  init: RequestInit = {},
): RequestInit {
  return authed(cookie, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
    body: JSON.stringify(body),
  });
}
