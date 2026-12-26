import path from "node:path";
import { AppError } from "../errors.ts";
import type { DockerClient } from "../docker/client.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import type { RealtimeHub } from "../realtime/hub.ts";

export function sanitizeCommandInput(cmd: string): string {
  // deno-lint-ignore no-control-regex -- intentionally rejecting control characters
  if (!cmd || /[\x00-\x1f\x7f]/.test(cmd)) {
    throw new AppError(400, "Invalid command", "VALIDATION_ERROR");
  }
  return cmd;
}

export function sanitizePlayerName(name: string): string {
  if (
    !name ||
    name.length > 64 ||
    // deno-lint-ignore no-control-regex -- intentionally rejecting control characters
    /[\x00-\x1f\x7f]/.test(name) ||
    name.includes('"') ||
    name.includes("\\")
  ) {
    throw new AppError(400, "Invalid player name", "VALIDATION_ERROR");
  }
  return name;
}

export interface PlayerListResult {
  count: number;
  max: number;
  players: string[];
}

export function parsePlayerListOutput(output: string): PlayerListResult {
  const match = output.match(/There are (\d+)\/(\d+) players online/);
  if (!match) return { count: 0, max: 0, players: [] };
  const count = Number(match[1]);
  const max = Number(match[2]);
  const afterIndex = output.indexOf(match[0]) + match[0].length;
  const rest = output.slice(afterIndex);
  const players: string[] = [];
  // names are comma-separated on the line(s) after the colon
  const colonIdx = rest.indexOf(":");
  if (count > 0 && colonIdx >= 0) {
    const namesText = rest.slice(colonIdx + 1);
    for (const piece of namesText.split(/,|\n/)) {
      // strip log prefixes/timestamps and whitespace
      const cleaned = piece.replace(/^\s*\[[^\]]*\]\s*/g, "").trim();
      if (cleaned) players.push(cleaned);
    }
  }
  return { count, max, players: players.slice(0, count || players.length) };
}

export interface PlayerProfile {
  gamertag: string;
  xuid?: string;
  fetchedAt?: number;
}

interface CacheEntry {
  profile: PlayerProfile | null;
  expiresAt: number;
}

export interface PlayerInfo {
  name: string;
  xuid?: string;
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  await Deno.writeTextFile(tmp, JSON.stringify(data, null, 2));
  await Deno.rename(tmp, filePath);
}

export class PlayerService {
  private cache = new Map<string, CacheEntry>();
  private fetchFn: typeof fetch;
  private cacheTtlMs: number;
  private profileTimeoutMs: number;

  constructor(
    private lifecycle: ServerLifecycleService,
    private docker: DockerClient,
    private hub: RealtimeHub,
    opts: {
      fetchFn?: typeof fetch;
      cacheTtlMs?: number;
      profileTimeoutMs?: number;
    } = {},
  ) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.cacheTtlMs = opts.cacheTtlMs ?? 60 * 60 * 1000;
    this.profileTimeoutMs = opts.profileTimeoutMs ?? 3000;
  }

  private async resolveContainerId(serverId: string): Promise<string> {
    const server = await this.lifecycle.getServer(serverId);
    if (!server.container_id) {
      throw new AppError(409, "Server has no container", "NO_CONTAINER");
    }
    return server.container_id;
  }

  async sendCommand(
    serverId: string,
    command: string,
  ): Promise<{ exitCode: number; output: string }> {
    sanitizeCommandInput(command);
    const containerId = await this.resolveContainerId(serverId);
    return this.docker.execCommand(containerId, ["send-command", command]);
  }

  private async lookupProfile(name: string): Promise<PlayerProfile | null> {
    const cached = this.cache.get(name);
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.profile;
    let profile: PlayerProfile | null = null;
    try {
      const res = await this.fetchFn(
        `https://mcprofile.io/api/v1/bedrock/gamertag/${
          encodeURIComponent(name)
        }`,
        { signal: AbortSignal.timeout(this.profileTimeoutMs) },
      );
      if (res.ok) {
        const body = await res.json() as {
          gamertag?: string;
          xuid?: string | number;
        };
        profile = {
          gamertag: body.gamertag ?? name,
          xuid: body.xuid !== undefined ? String(body.xuid) : undefined,
          fetchedAt: now,
        };
      }
    } catch {
      // network/timeout — graceful fallback
    }
    this.cache.set(name, { profile, expiresAt: now + this.cacheTtlMs });
    return profile;
  }

  async listPlayers(
    serverId: string,
  ): Promise<{ count: number; max: number; players: PlayerInfo[] }> {
    const { output } = await this.sendCommand(serverId, "list");
    const parsed = parsePlayerListOutput(output);
    const players: PlayerInfo[] = await Promise.all(
      parsed.players.map(async (name) => {
        const profile = await this.lookupProfile(name);
        return { name, xuid: profile?.xuid };
      }),
    );
    const result = { count: parsed.count, max: parsed.max, players };
    this.hub.emit({ type: "server:players", serverId, data: result });
    return result;
  }

  kickPlayer(
    serverId: string,
    name: string,
    reason?: string,
  ): Promise<{ exitCode: number; output: string }> {
    sanitizePlayerName(name);
    if (reason !== undefined) sanitizeCommandInput(reason);
    const cmd = reason ? `kick "${name}" ${reason}` : `kick "${name}"`;
    return this.sendCommand(serverId, cmd);
  }

  opPlayer(
    serverId: string,
    name: string,
  ): Promise<{ exitCode: number; output: string }> {
    sanitizePlayerName(name);
    return this.sendCommand(serverId, `op "${name}"`);
  }

  deopPlayer(
    serverId: string,
    name: string,
  ): Promise<{ exitCode: number; output: string }> {
    sanitizePlayerName(name);
    return this.sendCommand(serverId, `deop "${name}"`);
  }

  async banPlayer(
    serverId: string,
    name: string,
    reason?: string,
  ): Promise<{ exitCode: number; output: string }> {
    sanitizePlayerName(name);
    if (reason !== undefined) sanitizeCommandInput(reason);
    const dir = await this.lifecycle.getServerDir(serverId);

    const banFile = path.join(dir, "banned-players.json");
    let bans: { name: string; reason?: string; bannedAt: number }[] = [];
    try {
      bans = JSON.parse(await Deno.readTextFile(banFile));
    } catch {
      // missing or corrupt — start fresh
    }
    if (!bans.some((b) => b.name === name)) {
      bans.push({ name, reason, bannedAt: Date.now() });
    }
    await atomicWriteJson(banFile, bans);

    const allowlistFile = path.join(dir, "allowlist.json");
    try {
      const allowlist = JSON.parse(await Deno.readTextFile(allowlistFile)) as {
        name?: string;
      }[];
      const filtered = allowlist.filter((e) => e.name !== name);
      if (filtered.length !== allowlist.length) {
        await atomicWriteJson(allowlistFile, filtered);
      }
    } catch {
      // no allowlist — fine
    }

    const cmd = reason ? `kick "${name}" ${reason}` : `kick "${name}"`;
    return this.sendCommand(serverId, cmd);
  }
}
