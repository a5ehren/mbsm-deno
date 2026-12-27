# BDS Manager (mbsm-deno)

Web-based manager for Minecraft Bedrock Dedicated Servers running in Docker
(`itzg/minecraft-bedrock-server`), built with Deno 2, Hono, Preact and
`node:sqlite`. Manages server lifecycle, live console, players, files, addons,
worlds, backups, and NetherNet/WireGuard networking.

## Quick start (Docker Compose)

1. **Create `.env`** with at least a dashboard password:

   ```bash
   cp .env.example .env
   ```

   Edit `.env` and set `LOGIN_PASSWORD` (required). Note that `compose.yml` only
   interpolates `LOGIN_PASSWORD` from `.env` by default — any additional
   overrides (`SESSION_SECRET`, `PUBLIC_IP`, `HOST_DATA_DIR`, `TRUST_PROXY`,
   `MAX_UPLOAD_MB`, etc.) must also be uncommented under `environment:` in
   `compose.yml`. Setting `SESSION_SECRET` is recommended so logins survive
   container restarts.

   _(The `DATA_DIR` value in `.env.example` is for running Deno directly on the
   host; inside the container `DATA_DIR` is already set to
   `/app/minecraft-data`.)_

2. **Check volume mounts in `compose.yml`**:

   - `/var/run/docker.sock:/var/run/docker.sock` — required so the manager can
     create and control Bedrock containers on the host Docker daemon.
   - `./minecraft-data:/app/minecraft-data` — persists `manager.db`, `servers/`,
     `backups/`, and `.tmp/`. To store data elsewhere on the host, change only
     the **left (host) side**, e.g.
     `/srv/bds/minecraft-data:/app/minecraft-data`, and keep the container path
     as `/app/minecraft-data`.
   - **`HOST_DATA_DIR`**: when starting a Bedrock server, the manager asks the
     host Docker daemon to bind-mount `<host-data-dir>/servers/<id>` into the
     new server container. The manager auto-detects the host path from its own
     `/app/minecraft-data` mount; if auto-detection fails (or you prefer to be
     explicit), uncomment `HOST_DATA_DIR` in `compose.yml` and set it to the
     **absolute host path** matching the left side of the volume mount.

3. **(Optional) Bind to a specific LAN IP**:

   By default `compose.yml` publishes `"3001:3001"` on all host interfaces. To
   bind only to a specific LAN IP (or loopback), change `ports` in `compose.yml`
   while keeping `HOST` at `0.0.0.0` inside the container (the container
   healthcheck probes `127.0.0.1:3001/api/health`):

   ```yaml
   ports:
     - "192.168.1.50:3001:3001"
   ```

4. **Start the manager**:

   ```bash
   docker compose up -d --build
   ```

   Open `http://localhost:3001` (or `http://<your-lan-ip>:3001`) and sign in.

## Development

Requires Deno 2.x and a reachable Docker daemon.

```bash
deno task dev          # backend with watch mode (port 3001)
deno task web:dev      # vite dev server with /api proxy + HMR
deno task web:build    # build the SPA into web/dist (served by the backend)
```

## Verification

```bash
deno task check        # type-check backend + tests
deno task web:check    # type-check frontend (tsc)
deno lint
deno fmt --check
deno task test
```

## Environment variables

| Variable                | Default                | Description                                                                                                         |
| ----------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `LOGIN_PASSWORD`        | _(required)_           | Password for the web UI                                                                                             |
| `DATA_DIR`              | _(required)_           | Server data, backups, SQLite DB (`/app/minecraft-data` in the Docker image)                                         |
| `HOST`                  | `0.0.0.0`              | HTTP bind address                                                                                                   |
| `PORT`                  | `3001`                 | HTTP listen port                                                                                                    |
| `NODE_ENV`              | `development`          | `production` in the Docker image                                                                                    |
| `SESSION_SECRET`        | random at boot         | HMAC secret for session cookies (set explicitly to keep sessions across restarts; sessions last 24 hours)           |
| `HOST_DATA_DIR`         | _(auto-detected)_      | Host-side path of `DATA_DIR`; needed when the manager itself runs in a container so bind mounts resolve on the host |
| `DOCKER_HOST`           | `/var/run/docker.sock` | Docker socket path or `tcp://host:port`                                                                             |
| `TRUST_PROXY`           | `false`                | Trust `X-Forwarded-*` headers (reverse proxy setups)                                                                |
| `MAX_LOGIN_ATTEMPTS`    | `5`                    | Attempts before IP lockout                                                                                          |
| `LOGIN_LOCKOUT_MINUTES` | `15`                   | Lockout duration                                                                                                    |
| `MAX_UPLOAD_MB`         | `500`                  | Multipart upload cap                                                                                                |
| `PUBLIC_IP`             | _(empty)_              | Public IPv4 written into server-udp-ports lines                                                                     |

Note: `udp_range_base` is not an env var — it is configured via the Settings UI
and persisted in the SQLite `settings` table.

## Permission model

The process runs with exactly:

```
--allow-env --allow-read --allow-write --allow-net
```

No `--allow-run` / `--allow-ffi`: all Docker interaction goes through the Engine
REST API over the unix socket or TCP, and archives are handled in process
(streaming zip.js) rather than shelling out.

## Docker image

Multi-arch images (`linux/amd64`, `linux/arm64`) are published to
`ghcr.io/<owner>/<repo>` on `main` and `v*` tags by
`.github/workflows/docker-publish.yml`.
