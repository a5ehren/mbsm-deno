# Minecraft Bedrock Server Manager — Deno 2.9 Clean-Room Design

## 1. Overview & Goals

A self-hosted web control panel for deploying and managing multiple
`itzg/minecraft-bedrock-server` Docker containers, built from scratch on **Deno
2.9+ and TypeScript**.

### Functional goals (feature parity with the original manager)

- **Multi-server Docker lifecycle:** Create, start, stop, restart, rename,
  delete, and import/migrate existing `itzg/minecraft-bedrock-server`
  containers; configure version (`LATEST`, `PREVIEW`, or pinned), memory limits,
  game port, transport, and Docker healthcheck.
- **NetherNet & RakNet networking:** Publish TCP + UDP game ports, allocate
  non-overlapping 16-port UDP blocks (`server-udp-ports`, default base `20000`)
  for NetherNet, manage public IP propagation, and generate WireGuard VPS/home
  tunnel configs.
- **Real-time console & events:** Live container logs, interactive
  `send-command` console, instant container status/health updates across tabs.
- **Player management:** Online player discovery, kick, ban, op, deop, and
  optional Bedrock gamertag/XUID enrichment via `mcprofile.io`.
- **File manager & backups:** Directory browsing, multi-file upload (up to 500
  MB), download, inline text editing, rename, delete, zip/unzip, and world
  backup/restore.
- **Addon & world manager:** Upload `.mcaddon`, `.mcpack`, `.mcworld`,
  `.mctemplate`; unified BP/RP addon list with manifest parsing and per-world
  enable/disable; list, switch, and delete worlds.
- **Authentication:** Password-protected dashboard with brute-force lockout and
  24-hour sessions.

### Architectural improvements over the legacy codebase

1. **Real server-side auth** (the legacy app exposed `LOGIN_PASSWORD` via
   `/api/config/login` and left `/api/*` unauthenticated).
2. **Single container-spec pipeline** (replaces 5+ duplicated container
   recreation blocks).
3. **Strict filesystem sandboxing** (canonical path + symlink containment on
   every file/addon/backup route).
4. **Minimal dependency graph** (drops `dockerode` + ~100 transitive deps,
   `socket.io` + CDN script download, `express`, `multer`, `archiver`,
   `adm-zip`, `fs-extra`, `pm2`, `nodemon`).
5. **Typed, modular codebase with automated tests** (`deno check`, `deno lint`,
   `deno fmt`, `deno test`).

---

## 2. Technology Stack

| Concern                       | Choice                                                                                                    | Rationale                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Runtime & Toolchain**       | **Deno 2.9+** (`deno run`, `deno test`, `deno check`, `deno fmt`, `deno lint`, `deno ci`, `deno compile`) | Single binary, zero TS build step, default-deny permissions, strict lockfile CI.                                                                |
| **HTTP Router & Validation**  | **Hono** + **Zod** (`npm:hono`, `npm:zod`)                                                                | Runs natively on `Deno.serve` (`Request`/`Response`), typed RPC client (`hono/client`) for end-to-end frontend/backend types, clean middleware. |
| **Docker Engine Client**      | **Custom typed REST client** (~250 LOC over `node:http` Unix socket / TCP)                                | Only ~12 Docker Engine API endpoints are used; avoids `dockerode`'s ~100 transitive deps (`grpc-js`, `protobufjs`, `ssh2`, `cpu-features`).     |
| **Real-Time Updates**         | **SSE** (`GET /api/events`) + native **`Deno.upgradeWebSocket`** (`GET /api/servers/:id/console`)         | Zero client runtime library, built-in browser `EventSource` auto-reconnect, native bidirectional console.                                       |
| **Metadata & Session DB**     | Built-in **`node:sqlite`** (`DatabaseSync`)                                                               | Atomic transactions for server registry, port/UDP allocation, sessions, and lockout counters; zero native addon builds.                         |
| **Archives (`.zip`, `.mc*`)** | **`@zip.js/zip.js`** (streaming Web Streams API)                                                          | Single streaming library for backups, file zip/unzip, and addon/world extraction—avoids buffering 500 MB archives in RAM.                       |
| **Frontend**                  | **Vite + Preact (or React) + Tailwind CSS v4**                                                            | Modular component UI replacing monolithic HTML + DOM-injection scripts; compiled to `web/dist/` and served statically by Hono.                  |

> **Configuration rule:** Keep npm dependencies in `package.json` (read natively
> by Deno + Vite) and Deno tasks/lint/fmt/compiler settings in `deno.json`.
> Commit `deno.lock`.

---

## 3. Repository Layout

```text
.
├── deno.json                      # Tasks, fmt, lint, exclude, workspace/compiler settings
├── deno.lock                      # Committed lockfile (used with `deno ci`)
├── package.json                   # Runtime & frontend npm deps ("type": "module")
├── Dockerfile                     # Multi-stage denoland/deno:alpine (amd64 + arm64)
├── compose.yml                    # Reference Docker Compose deployment
├── .github/workflows/
│   ├── ci.yml                     # deno ci, check, fmt --check, lint, test, frontend build
│   └── docker-publish.yml         # Multi-arch image publish
├── src/
│   ├── main.ts                    # Bootstrap config, DB, Docker events, Deno.serve
│   ├── app.ts                     # Hono app factory (injectable deps for testing)
│   ├── config.ts                  # Zod-validated env config
│   ├── db/
│   │   ├── client.ts              # node:sqlite connection + WAL mode + migrations
│   │   └── migrations.ts          # Schema versions (settings, servers, sessions, lockouts)
│   ├── auth/
│   │   ├── service.ts             # Timing-safe password check, session tokens, IP lockout
│   │   └── middleware.ts          # Hono auth guard + Origin/CSRF check
│   ├── docker/
│   │   ├── client.ts              # Typed Docker Engine v1.45+ REST client (Unix & TCP)
│   │   ├── stream.ts              # Docker 8-byte multiplexed stdout/stderr frame demuxer
│   │   ├── spec.ts                # Single source of truth: buildContainerSpec()
│   │   ├── lifecycle.ts           # create, recreate, import/migrate, host-mount resolution
│   │   └── events.ts              # Long-lived /events watcher -> internal EventBus
│   ├── bedrock/
│   │   ├── properties.ts          # Lossless server.properties parser/updater
│   │   ├── nethernet.ts           # 16-port UDP block allocator & validation
│   │   ├── healthcheck.ts         # auto/custom/disabled Docker Healthcheck builder
│   │   ├── wireguard.ts           # VPS + home wg0.conf generator
│   │   ├── players.ts             # `send-command list` parser + cached mcprofile.io lookup
│   │   ├── addons.ts              # .mcaddon/.mcpack/.mcworld/.mctemplate + JSONC manifest
│   │   └── worlds.ts              # World discovery, switching, deletion
│   ├── files/
│   │   ├── sandbox.ts             # resolveSafePath() canonical & symlink-escape guard
│   │   └── archive.ts             # Streaming zip/unzip + backup/restore helpers
│   ├── realtime/
│   │   └── hub.ts                 # Pub/sub hub broadcasting to SSE & console WS clients
│   └── routes/
│       ├── auth.ts
│       ├── servers.ts
│       ├── players.ts
│       ├── files.ts
│       ├── backups.ts
│       ├── addons.ts
│       ├── worlds.ts
│       ├── settings.ts
│       └── stream.ts
├── web/                           # Frontend SPA (Vite + Preact/React + Tailwind v4)
│   ├── index.html
│   ├── vite.config.ts
│   └── src/
│       ├── api.ts                 # Typed Hono RPC client + SSE/WS hooks
│       ├── components/
│       └── pages/                 # Login, Dashboard, Console, Files, Addons, Backups, Settings
└── tests/
    ├── unit/                      # Pure domain tests (properties, nethernet, sandbox, addons)
    ├── integration/               # API + auth + mock Docker HTTP daemon tests
    └── helpers/mock_docker.ts     # In-process Deno.serve fake Docker Engine API
```

---

## 4. Configuration & Deno Permissions

### Environment Variables (`src/config.ts`, validated via Zod at startup)

| Variable                | Default                                                      | Notes                                                           |
| ----------------------- | ------------------------------------------------------------ | --------------------------------------------------------------- |
| `PORT`                  | `3001`                                                       | HTTP/WS listen port                                             |
| `HOST`                  | `0.0.0.0`                                                    | Bind address                                                    |
| `DATA_DIR`              | _(required)_                                                 | Root directory holding `<serverId>/`, backups, and `manager.db` |
| `DOCKER_HOST`           | `/var/run/docker.sock` (Unix) / `tcp://localhost:2375` (Win) | Supports `unix://...` or `tcp://host:port`                      |
| `HOST_DATA_DIR`         | _(optional auto-detect)_                                     | Explicit host bind-mount path when running manager in Docker    |
| `LOGIN_PASSWORD`        | _(required in prod; fail-closed if unset)_                   | Never returned by any API endpoint                              |
| `SESSION_SECRET`        | _(auto-generated 32-byte random if unset)_                   | Used for HMAC signing of session cookies                        |
| `MAX_LOGIN_ATTEMPTS`    | `5`                                                          | Lockout threshold per IP                                        |
| `LOGIN_LOCKOUT_MINUTES` | `15`                                                         | Lockout window                                                  |
| `PUBLIC_IP`             | `""`                                                         | Optional initial IPv4 value for NetherNet `server-udp-ports`    |
| `MAX_UPLOAD_MB`         | `500`                                                        | Streaming upload cap for `.mcworld`/`.mcaddon`/files            |
| `NODE_ENV`              | `development`                                                | `production` enables `Secure` cookie option when behind TLS     |

### Deno Permission Policy (`deno.json`)

**Never commit `-A`.** Explicitly omit `--allow-run`, `--allow-ffi`,
`--allow-sys`, and `--allow-import`:

```json
{
  "tasks": {
    "dev": "deno watch --allow-env --allow-read --allow-write --allow-net src/main.ts",
    "serve": "deno run --allow-env --allow-read --allow-write --allow-net src/main.ts",
    "web:dev": "vite --root web",
    "web:build": "vite build web",
    "check": "deno check src/**/*.ts tests/**/*.ts",
    "test": "deno test --allow-env --allow-read --allow-write --allow-net tests/",
    "fmt": "deno fmt",
    "lint": "deno lint"
  }
}
```

> In hardened deployments where `DATA_DIR`, `DOCKER_HOST`, and `PORT` are fixed
> (such as `Dockerfile`), narrow further if desired:
> `--allow-read=/app,/app/minecraft-data,/var/run/docker.sock --allow-write=/app/temp,/app/minecraft-data,/var/run/docker.sock --allow-net=0.0.0.0:3001,mcprofile.io:443`
> _(Note: if the user mounts external host paths like `/opt/minecraft/data` for
> container import, keep `--allow-read` broad or document adding those paths.)_

---

## 5. Data & Persistence Design

### SQLite Database (`${DATA_DIR}/manager.db` via `node:sqlite`)

Enable `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;`.

```sql
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Keys: public_ip, udp_range_base (20000), wg_public_iface (eth0), wg_interface (wg0), wg_home_ip (10.8.0.2)

CREATE TABLE servers (
  id               TEXT PRIMARY KEY,          -- URL-safe slug / UUID
  name             TEXT NOT NULL UNIQUE,      -- Display & container name
  container_id     TEXT,                      -- Last known Docker container ID
  version          TEXT NOT NULL DEFAULT 'LATEST',
  memory_mb        INTEGER NOT NULL DEFAULT 4096,
  game_port        INTEGER NOT NULL UNIQUE,   -- TCP + UDP (e.g. 19132)
  udp_start        INTEGER NOT NULL UNIQUE,   -- Start of 16-port NetherNet UDP block (e.g. 20000)
  transport        TEXT NOT NULL DEFAULT 'nethernet' CHECK (transport IN ('nethernet', 'raknet')),
  healthcheck_json TEXT NOT NULL,             -- { mode, test?, interval, timeout, retries, startPeriod }
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,               -- SHA-256 hash of cookie token
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  ip          TEXT,
  user_agent  TEXT
);

CREATE TABLE login_attempts (
  ip            TEXT PRIMARY KEY,
  attempts      INTEGER NOT NULL DEFAULT 0,
  locked_until  INTEGER NOT NULL DEFAULT 0,
  updated_at    INTEGER NOT NULL
);
```

### On-Disk Layout (`${DATA_DIR}`)

```text
${DATA_DIR}/
├── manager.db                 # SQLite registry, settings, sessions
├── .tmp/                      # Streaming upload staging directory
├── servers/
│   └── <serverId>/            # Mounted into container at /data
│       ├── server.properties
│       ├── worlds/
│       ├── behavior_packs/
│       ├── resource_packs/
│       └── permissions.json
└── backups/
    └── <serverId>/
        └── <timestamp>-<world>.zip
```

**Docker-in-Docker Host Path Translation:** When the manager itself runs in a
container with `-v /host/path:/app/minecraft-data`, creating sibling Bedrock
containers requires passing the **host** path in `HostConfig.Binds`. On startup
(and cached), inspect containers to find the mount targeting `DATA_DIR` (or use
`HOST_DATA_DIR` when explicitly configured).

---

## 6. Core Domain Subsystems

### 6.1 Docker Engine REST Client (`src/docker/`)

Build a thin, typed HTTP client against Docker Engine API v1.45+ using
`node:http` (`socketPath` for Unix socket, `hostname`/`port` for TCP
`DOCKER_HOST`):

- **Endpoints needed (~12 total):**
  - `GET /containers/json?all=1`
  - `GET /containers/{id}/json`
  - `POST /containers/create?name={name}`
  - `POST /containers/{id}/start|stop|restart`
  - `DELETE /containers/{id}?force=1`
  - `GET /containers/{id}/logs?stdout=1&stderr=1&tail=N&follow=0|1` (demux
    Docker's 8-byte `[streamType, 0, 0, 0, sizeBE32]` framing in `stream.ts`)
  - `POST /containers/{id}/exec` + `POST /exec/{execId}/start`
  - `POST /images/create?fromImage=itzg/minecraft-bedrock-server&tag=latest`
    (streaming JSON progress)
  - `GET /events?filters={"type":["container"],"event":["start","stop","die","health_status","destroy"]}`
    (auto-reconnecting with exponential backoff)

- **Single Spec Builder (`src/docker/spec.ts`):**
  - Image: `itzg/minecraft-bedrock-server`
  - Labels:
    `{ "bds-manager.managed": "true", "bds-manager.server-id": server.id }`
  - Env: `EULA=TRUE`, `VERSION=${server.version}`,
    `SERVER_PORT=${server.gamePort}`, `SERVER_NAME=${server.name}`
  - Ports & `PortBindings`:
    - `${gamePort}/tcp` → host `${gamePort}` (NetherNet signalling)
    - `${gamePort}/udp` → host `${gamePort}` (RakNet / legacy)
    - `${udpStart + i}/udp` for `i = 0..15` → host `${udpStart + i}` (NetherNet
      media; host port **must** equal container port)
  - `HostConfig`: `Memory: memoryMb * 1024 * 1024`,
    `Binds: ["${hostServerPath}:/data"]`,
    `RestartPolicy: { Name: "unless-stopped" }`
  - `Healthcheck`: Built by `src/bedrock/healthcheck.ts`:
    - `auto` (default):
      `["CMD-SHELL", 'curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:${SERVER_PORT:-19132}/v1/join" || mc-monitor status-bedrock --host 127.0.0.1 --port "${SERVER_PORT:-19132}"']`
      (handles both NetherNet HTTP signalling and RakNet)
    - `custom`: validated command + interval/timeout/retries/startPeriod
      (converted to nanoseconds)
    - `disabled`: `{ Test: ["NONE"] }`

- **Declarative Recreation (`recreateContainer(serverId)`):**
  - Used uniformly by rename, version, memory, port, transport, and healthcheck
    updates: stop if running → remove old container → apply `server.properties`
    updates if needed → create from `buildContainerSpec()` → restart if it was
    previously running → broadcast update.

### 6.2 NetherNet, Port Allocation & WireGuard (`src/bedrock/`)

- **UDP Block Allocation (`nethernet.ts`):**
  - Constants: `UDP_RANGE_BASE = 20000`, `UDP_PORTS_PER_SERVER = 16` (BDS hard
    limit on `server-udp-ports`).
  - Allocation happens inside a SQLite transaction checking `servers.udp_start`
    and live Docker published ports to prevent overlap.
- **`server.properties` Updater (`properties.ts`):**
  - Preserves comments, ordering, and original EOL (`\n` vs `\r\n`).
  - Strips old `server-udp-ports=` lines and writes 16 lines:
    `server-udp-ports=${publicIp ? publicIp + ":" : ""}${p}:${p}`.
  - Sets `transport=nethernet` only if absent (respects explicit `raknet`).
  - Validates `publicIp` strictly as IPv4 (no hostnames).
- **WireGuard Config Generator (`wireguard.ts`):**
  - Computes active TCP/UDP game ports and UDP NetherNet blocks across all
    servers and renders ready-to-paste VPS (`wg0.conf` with `iptables`
    DNAT/MASQUERADE rules) and home peer configs.

### 6.3 Security & Filesystem Sandbox (`src/auth/`, `src/files/sandbox.ts`)

- **Auth:**
  - `POST /api/auth/login` verifies password using constant-time digest
    comparison (`crypto.subtle` SHA-256 + `timingSafeEqual` from `@std/crypto`),
    checks/updates `login_attempts` table, creates 32-byte random session token,
    stores SHA-256(token) in `sessions`, sets
    `Set-Cookie: bds_session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`
    (+ `Secure` when HTTPS).
  - Auth middleware runs on every `/api/*` route except `/api/auth/login`,
    `/api/auth/status`, and `/api/health`.
  - Mutating requests also validate `Origin` / `Referer` against `Host` when
    present.
- **Filesystem Containment (`resolveSafePath(rootDir, userRelPath)`):**
  1. Reject null bytes and Windows/POSIX drive-root escapes.
  2. Resolve `target = path.resolve(rootDir, "." + "/" + userRelPath)`.
  3. Verify `target === rootDir || target.startsWith(rootDir + path.sep)`.
  4. For existing paths (or nearest existing ancestor for writes), run
     `Deno.realPath()` and re-verify containment so symlinks inside `DATA_DIR`
     cannot escape to host files.

### 6.4 Streaming Uploads, Backups & Addons (`src/files/`, `src/bedrock/addons.ts`)

- **Streaming uploads:** Stream multipart file entries directly to disk under
  `${DATA_DIR}/.tmp/` using a size-counting `TransformStream` (enforcing
  `MAX_UPLOAD_MB`), then atomically move/extract. Never load 500 MB uploads into
  RAM.
- **Zip/Unzip & Backups:** Use `@zip.js/zip.js` with zip-slip protection (every
  extracted entry path passes through `resolveSafePath()` before writing).
  Backups stop the server only on restore, extract cleanly, and restart if
  previously running.
- **Addons & Worlds (`addons.ts`, `worlds.ts`):**
  - Tolerant manifest parser stripping `//` / `/* */` comments and trailing
    commas (common in community Bedrock packs).
  - Supports `.mcaddon` (nested packs), `.mcpack` (single BP/RP), `.mcworld`
    (world zip), and `.mctemplate`.
  - Combines matching BP and RP packs into a unified addon view
    (`type: "BP" | "RP" | "BP+RP"`).
  - Toggling updates `worlds/<activeWorld>/world_behavior_packs.json` and
    `world_resource_packs.json` atomically (write temp file + `Deno.rename`).

---

## 7. API & Real-Time Contract

All routes (except `/api/auth/login`, `/api/auth/status`, `/api/health`) require
a valid session cookie. All JSON bodies are validated with Zod; errors use
`{ error: string, code?: string }`.

| Group                  | Endpoints                                                                                                                                                                                                                                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Auth / Health**      | `GET /api/health`, `GET /api/auth/status`, `POST /api/auth/login`, `POST /api/auth/logout`                                                                                                                                                                                       |
| **Servers**            | `GET /api/servers`, `POST /api/servers`, `POST /api/servers/import`, `POST /api/servers/:id/{start,stop,restart,rename,version}`, `PUT /api/servers/:id/{memory,port,transport,healthcheck,config}`, `GET /api/servers/:id/{config,healthcheck,logs}`, `DELETE /api/servers/:id` |
| **Console & Players**  | `POST /api/servers/:id/command`, `GET /api/servers/:id/players`, `POST /api/servers/:id/players/:name/{kick,ban,op,deop}`                                                                                                                                                        |
| **Files**              | `GET /api/servers/:id/files`, `GET /api/servers/:id/files/content`, `PUT /api/servers/:id/files/content`, `GET /api/servers/:id/files/download`, `POST /api/servers/:id/files/upload`, `POST /api/servers/:id/files/{folder,rename,zip,unzip}`, `DELETE /api/servers/:id/files`  |
| **Backups**            | `GET /api/servers/:id/backups`, `POST /api/servers/:id/backups`, `POST /api/servers/:id/backups/:backupId/restore`, `DELETE /api/servers/:id/backups/:backupId`                                                                                                                  |
| **Addons & Worlds**    | `GET /api/servers/:id/addons`, `POST /api/servers/:id/addons/upload`, `POST /api/servers/:id/addons/:id/toggle`, `DELETE /api/servers/:id/addons/:id`, `GET /api/servers/:id/worlds`, `POST /api/servers/:id/worlds/:name/enable`, `DELETE /api/servers/:id/worlds/:name`        |
| **Settings & Network** | `GET /api/settings`, `PUT /api/settings`, `GET /api/wireguard`                                                                                                                                                                                                                   |
| **Real-time**          | `GET /api/events` (SSE: `server:status`, `server:health`, `server:players`, `server:updated`), `GET /api/servers/:id/console` (WebSocket: streams live container logs + accepts `{ type: "command", command: string }`)                                                          |

---

## 8. Frontend Architecture (`web/`)

- **Framework:** Preact (or React) + Vite + Tailwind CSS v4 + TypeScript.
- **Type sharing:** Import Hono's `AppType` into `web/src/api.ts` using
  `hc<AppType>("/")` so every endpoint path, payload, and response is statically
  type-checked across the stack.
- **Real-time:** One `EventSource("/api/events")` hook updates server
  cards/health badges automatically; the Console view opens a native `WebSocket`
  to `/api/servers/:id/console` with automatic fallback to HTTP log polling if
  blocked by a proxy.
- **Auth UX:** App checks `GET /api/auth/status` on mount; shows Login view
  until authenticated; 401 responses redirect cleanly to Login.
- **Build output:** `deno task web:build` emits static assets to `web/dist/`,
  served by Hono's static middleware with SPA fallback (`index.html`).

---

## 9. Testing Strategy (`deno test`)

1. **Unit tests (`tests/unit/`):**
   - `properties_test.ts`: round-trip formatting, EOL preservation,
     `server-udp-ports` updates, transport preservation.
   - `nethernet_test.ts`: 16-port block allocation, conflict detection, manual
     block validation, IPv4 validation.
   - `sandbox_test.ts`: `../` traversal, absolute path escapes, null bytes,
     symlink escape attempts, zip-slip entries.
   - `addons_test.ts`: JSONC manifest parsing, BP/RP pairing,
     `world_*_packs.json` toggling.
   - `docker_stream_test.ts`: 8-byte Docker log frame demuxing across split TCP
     chunks.
   - `auth_test.ts`: lockout after N failures, lockout expiration, session
     creation/expiry/logout.
2. **Integration tests (`tests/integration/`):**
   - Spin up `tests/helpers/mock_docker.ts` (a local `Deno.serve` server
     implementing the ~12 Docker Engine REST endpoints) and point `DOCKER_HOST`
     at it.
   - Exercise full HTTP flows via `app.request(...)` and real `Deno.serve`: auth
     guard enforcement (401 without cookie), create → inspect → update
     memory/port/healthcheck (verify container recreation spec) →
     upload/zip/backup/restore → delete.
3. **CI checks (`.github/workflows/ci.yml`):**
   - `deno ci` → `deno check` → `deno fmt --check` → `deno lint` → `deno test` →
     `deno task web:build`.

---

## 10. Docker & Distribution

### Multi-stage `Dockerfile` (`linux/amd64` + `linux/arm64`)

1. **Stage 1 (`builder`, `denoland/deno:alpine`):**
   - `COPY package.json deno.json deno.lock ./` → `RUN deno ci`
   - `COPY . .` → `RUN deno task web:build`
2. **Stage 2 (`runtime`, `denoland/deno:alpine`):**
   - `COPY package.json deno.json deno.lock ./` → `RUN deno ci --prod`
   - `COPY --from=builder /app/src ./src`
   - `COPY --from=builder /app/web/dist ./web/dist`
   - `RUN deno cache src/main.ts`
   - `ENV DATA_DIR=/app/minecraft-data NODE_ENV=production PORT=3001`
   - `EXPOSE 3001`
   - `CMD ["deno", "run", "--allow-env", "--allow-read", "--allow-write", "--allow-net", "src/main.ts"]`

_(Optional bare-metal release:
`deno compile --allow-env --allow-read --allow-write --allow-net --include web/dist --output bds-manager src/main.ts`.)_

---

## 11. Phased Implementation Roadmap

Build and ship in 5 small milestones—each milestone should pass `deno check`,
`deno lint`, `deno fmt --check`, and `deno test` before moving on:

1. **Milestone 1 — Core Skeleton, Auth & DB**
   - `deno.json`, `package.json`, `src/config.ts`, `src/db/`, `src/auth/`,
     `src/app.ts`, `src/main.ts`, CI workflow.
   - _Done when:_ Login/logout/lockout + session-protected routes +
     `/api/health` pass integration tests.
2. **Milestone 2 — Docker Client & Server Lifecycle**
   - `src/docker/` (REST client, log demuxer, `buildContainerSpec`,
     `recreateContainer`, `/events` watcher),
     `src/bedrock/{properties,nethernet,healthcheck,wireguard}.ts`,
     `src/routes/{servers,settings,stream}.ts`.
   - _Done when:_ Create/start/stop/restart/rename/recreate/import/delete + SSE
     events pass against `mock_docker.ts` and a real local Docker daemon.
3. **Milestone 3 — Console, Players, Files & Backups**
   - `src/files/{sandbox,archive}.ts`, `src/bedrock/players.ts`,
     `src/routes/{players,files,backups}.ts`, console WebSocket endpoint.
   - _Done when:_ Path-traversal & zip-slip tests pass; 100 MB+
     upload/backup/restore streams without RAM spikes; live console WS works.
4. **Milestone 4 — Addons & Worlds**
   - `src/bedrock/{addons,worlds}.ts`, `src/routes/{addons,worlds}.ts`.
   - _Done when:_ `.mcaddon`/`.mcpack`/`.mcworld`/`.mctemplate` uploads, BP+RP
     toggle, and world switching pass tests.
5. **Milestone 5 — Frontend SPA & Multi-Arch Docker**
   - `web/` Vite SPA consuming Hono RPC + SSE/WS, `Dockerfile`, `compose.yml`,
     `README.md`, end-to-end smoke test inside the built container.
