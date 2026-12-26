import { AppError } from "../errors.ts";
import type { AppDatabase } from "../db/client.ts";
import type { DockerContainerSummary } from "../docker/client.ts";
import { SERVER_ID_LABEL } from "../docker/spec.ts";

export const DEFAULT_UDP_RANGE_BASE = 20000;
export const UDP_PORTS_PER_SERVER = 16;
export const DEFAULT_GAME_PORT_BASE = 19132;

export function extractPublishedPorts(
  containers: DockerContainerSummary[],
  excludeServerId?: string,
): Set<number> {
  const ports = new Set<number>();
  for (const container of containers) {
    if (
      excludeServerId && container.Labels?.[SERVER_ID_LABEL] === excludeServerId
    ) continue;
    for (const port of container.Ports ?? []) {
      if (typeof port.PublicPort === "number") ports.add(port.PublicPort);
    }
  }
  return ports;
}

interface DbPortRow {
  id: string;
  game_port: number;
  udp_start: number;
}

function collectDbPorts(
  db: AppDatabase,
  excludeServerId?: string,
): Set<number> {
  const rows = db.raw.prepare("SELECT id, game_port, udp_start FROM servers")
    .all() as unknown as DbPortRow[];
  const used = new Set<number>();
  for (const row of rows) {
    if (excludeServerId && row.id === excludeServerId) continue;
    used.add(row.game_port);
    for (let i = 0; i < UDP_PORTS_PER_SERVER; i++) used.add(row.udp_start + i);
  }
  return used;
}

function blockOverlaps(start: number, used: Set<number>): boolean {
  for (let i = 0; i < UDP_PORTS_PER_SERVER; i++) {
    if (used.has(start + i)) return true;
  }
  return false;
}

export function allocateUdpBlock(
  db: AppDatabase,
  liveContainers: DockerContainerSummary[],
  opts: {
    requestedStart?: number;
    excludeServerId?: string;
    basePort?: number;
  } = {},
): number {
  const used = collectDbPorts(db, opts.excludeServerId);
  for (const p of extractPublishedPorts(liveContainers, opts.excludeServerId)) {
    used.add(p);
  }

  if (opts.requestedStart !== undefined) {
    const start = opts.requestedStart;
    if (
      !Number.isInteger(start) || start < 1024 ||
      start > 65535 - UDP_PORTS_PER_SERVER + 1
    ) {
      throw new AppError(
        400,
        `UDP block start must be between 1024 and ${
          65535 - UDP_PORTS_PER_SERVER + 1
        }`,
        "INVALID_PORT",
      );
    }
    if (blockOverlaps(start, used)) {
      throw new AppError(
        409,
        `UDP port block ${start}-${
          start + 15
        } conflicts with existing allocation`,
        "PORT_CONFLICT",
      );
    }
    return start;
  }

  const base = opts.basePort ?? DEFAULT_UDP_RANGE_BASE;
  for (
    let start = Math.max(1024, base);
    start <= 65535 - UDP_PORTS_PER_SERVER + 1;
    start++
  ) {
    if (!blockOverlaps(start, used)) return start;
  }
  throw new AppError(409, "No free UDP port block available", "PORT_CONFLICT");
}

export function allocateGamePort(
  db: AppDatabase,
  liveContainers: DockerContainerSummary[],
  opts: { requestedPort?: number; excludeServerId?: string } = {},
): number {
  const used = collectDbPorts(db, opts.excludeServerId);
  for (const p of extractPublishedPorts(liveContainers, opts.excludeServerId)) {
    used.add(p);
  }

  if (opts.requestedPort !== undefined) {
    const port = opts.requestedPort;
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new AppError(
        400,
        "Game port must be between 1024 and 65535",
        "INVALID_PORT",
      );
    }
    if (used.has(port)) {
      throw new AppError(
        409,
        `Game port ${port} is already in use`,
        "PORT_CONFLICT",
      );
    }
    return port;
  }

  for (let port = DEFAULT_GAME_PORT_BASE; port <= 65535; port++) {
    if (!used.has(port)) return port;
  }
  throw new AppError(409, "No free game port available", "PORT_CONFLICT");
}
