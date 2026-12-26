# BDS Manager (mbsm-deno)

Web-based manager for Minecraft Bedrock Dedicated Servers running in Docker
(`itzg/minecraft-bedrock-server`), built with Deno 2, Hono, Preact and
`node:sqlite`. Manages server lifecycle, live console, players, files, addons,
worlds, backups, and NetherNet/WireGuard networking.

## Quick start (Docker Compose)

```bash
cp .env.example .env   # set LOGIN_PASSWORD
docker compose up -d --build
```

Open http://localhost:3001 and sign in. The compose setup mounts the host Docker
socket (`/var/run/docker.sock`) and persists everything under
`./minecraft-data`.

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
