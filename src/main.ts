import path from "node:path";
import { ensureDataDirs, loadConfig } from "./config.ts";
import { openDatabase } from "./db/client.ts";
import { AuthService } from "./auth/service.ts";
import { createApp } from "./app.ts";
import { DockerClient } from "./docker/client.ts";
import { ServerLifecycleService } from "./docker/lifecycle.ts";
import { DockerEventsWatcher } from "./docker/events.ts";
import { RealtimeHub } from "./realtime/hub.ts";
import { PlayerService } from "./bedrock/players.ts";
import { UserService } from "./bedrock/users.ts";
import { LibraryService } from "./bedrock/library.ts";

const config = loadConfig();
await ensureDataDirs(config.dataDir);
const db = openDatabase(
  path.join(config.dataDir, "manager.db"),
  config.publicIp,
);
const authService = new AuthService(db, config);
const docker = new DockerClient(config.dockerHost);
const hub = new RealtimeHub();
const lifecycle = new ServerLifecycleService(config, db, docker, hub);
const players = new PlayerService(lifecycle, docker, hub);
const users = new UserService(db, lifecycle, docker);
const library = new LibraryService(config, db, lifecycle, docker, hub);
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
});

try {
  await lifecycle.reconcileContainers();
} catch (err) {
  console.error("Container reconciliation failed (Docker unreachable?):", err);
}

const eventsWatcher = new DockerEventsWatcher(docker, db, hub);
eventsWatcher.start();

const pruneTimer = setInterval(() => {
  try {
    authService.pruneExpired();
  } catch (err) {
    console.error("pruneExpired failed:", err);
  }
}, 60 * 60 * 1000);
Deno.unrefTimer(pruneTimer);

const server = Deno.serve(
  { hostname: config.host, port: config.port },
  app.fetch,
);

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(pruneTimer);
  const forceTimer = setTimeout(() => Deno.exit(0), 3000);
  Deno.unrefTimer(forceTimer);
  eventsWatcher.stop()
    .catch(() => {})
    .then(() => server.shutdown())
    .catch(() => {})
    .then(() => {
      try {
        db.close();
      } catch {
        // already closed
      }
      Deno.exit(0);
    });
}

Deno.addSignalListener("SIGINT", shutdown);
Deno.addSignalListener("SIGTERM", shutdown);

console.log(`bds-manager listening on http://${config.host}:${config.port}`);
