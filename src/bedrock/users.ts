import path from "node:path";
import { AppError } from "../errors.ts";
import type { AppDatabase } from "../db/client.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import type { DockerClient } from "../docker/client.ts";
import { sanitizePlayerName } from "./players.ts";
import {
  parseServerProperties,
  readServerPropertiesFile,
  updateServerProperties,
  writeServerPropertiesFile,
} from "./properties.ts";

export type PlayerPermission = "visitor" | "member" | "operator";

export interface ManagedUser {
  id: string;
  gamertag: string;
  xuid: string | null;
  defaultAllowlist: boolean;
  ignoresPlayerLimit: boolean;
  defaultPermission: PlayerPermission;
  notes: string;
  createdAt: number;
  updatedAt: number;
}

export interface AllowlistEntry {
  name: string;
  xuid?: string;
  ignoresPlayerLimit: boolean;
}

export interface PermissionEntry {
  permission: PlayerPermission;
  xuid: string;
}

export interface SyncResult {
  serverId: string;
  serverName: string;
  count: number;
  permissionsCount: number;
  reloaded: boolean;
  allowListEnabled?: boolean;
  error?: string;
}

interface UserRow {
  id: string;
  gamertag: string;
  xuid: string | null;
  default_allowlist: number;
  ignores_player_limit: number;
  default_permission: PlayerPermission;
  notes: string;
  created_at: number;
  updated_at: number;
}

function rowToUser(row: UserRow): ManagedUser {
  return {
    id: row.id,
    gamertag: row.gamertag,
    xuid: row.xuid,
    defaultAllowlist: row.default_allowlist === 1,
    ignoresPlayerLimit: row.ignores_player_limit === 1,
    defaultPermission: row.default_permission,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listDefaultAllowlistEntries(db: AppDatabase): AllowlistEntry[] {
  const rows = db.raw.prepare(
    "SELECT gamertag, xuid, ignores_player_limit FROM users WHERE default_allowlist = 1 ORDER BY gamertag COLLATE NOCASE ASC",
  ).all() as unknown as {
    gamertag: string;
    xuid: string | null;
    ignores_player_limit: number;
  }[];
  return rows.map((row) => ({
    name: row.gamertag,
    ...(row.xuid ? { xuid: row.xuid } : {}),
    ignoresPlayerLimit: row.ignores_player_limit === 1,
  }));
}

export function listDefaultPermissionEntries(
  db: AppDatabase,
): PermissionEntry[] {
  const rows = db.raw.prepare(
    `SELECT xuid, default_permission FROM users
     WHERE xuid IS NOT NULL AND xuid != '' AND default_permission IN ('operator', 'visitor')
     ORDER BY gamertag COLLATE NOCASE ASC`,
  ).all() as unknown as {
    xuid: string;
    default_permission: PlayerPermission;
  }[];
  return rows.map((row) => ({
    permission: row.default_permission,
    xuid: row.xuid,
  }));
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  await Deno.writeTextFile(tmp, JSON.stringify(data, null, 2));
  await Deno.rename(tmp, filePath);
}

export async function writeAllowlistFile(
  serverDir: string,
  entries: AllowlistEntry[],
): Promise<void> {
  await atomicWriteJson(path.join(serverDir, "allowlist.json"), entries);
}

export async function writePermissionsFile(
  serverDir: string,
  entries: PermissionEntry[],
): Promise<void> {
  await atomicWriteJson(path.join(serverDir, "permissions.json"), entries);
}

function validateXuid(xuid: string | null | undefined): string | null {
  if (xuid === undefined || xuid === null || xuid === "") return null;
  if (!/^\d{1,32}$/.test(xuid)) {
    throw new AppError(400, "XUID must be 1-32 digits", "VALIDATION_ERROR");
  }
  return xuid;
}

export class UserService {
  private fetchFn: typeof fetch;
  private profileTimeoutMs: number;

  constructor(
    private db: AppDatabase,
    private lifecycle: ServerLifecycleService,
    private docker: DockerClient,
    opts: { fetchFn?: typeof fetch; profileTimeoutMs?: number } = {},
  ) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.profileTimeoutMs = opts.profileTimeoutMs ?? 3000;
  }

  async lookupXuid(
    gamertag: string,
  ): Promise<{ gamertag: string; xuid: string | null }> {
    try {
      const res = await this.fetchFn(
        `https://mcprofile.io/api/v1/bedrock/gamertag/${
          encodeURIComponent(gamertag)
        }`,
        { signal: AbortSignal.timeout(this.profileTimeoutMs) },
      );
      if (!res.ok) return { gamertag, xuid: null };
      const body = await res.json() as { xuid?: string | number };
      const xuid = body.xuid != null ? String(body.xuid) : null;
      return { gamertag, xuid };
    } catch {
      return { gamertag, xuid: null };
    }
  }

  listUsers(): ManagedUser[] {
    const rows = this.db.raw.prepare(
      "SELECT * FROM users ORDER BY gamertag COLLATE NOCASE ASC",
    ).all() as unknown as UserRow[];
    return rows.map(rowToUser);
  }

  getUser(id: string): ManagedUser {
    const row = this.db.raw.prepare("SELECT * FROM users WHERE id = ?").get(
      id,
    ) as
      | UserRow
      | undefined;
    if (!row) throw new AppError(404, `User not found: ${id}`, "NOT_FOUND");
    return rowToUser(row);
  }

  async createUser(input: {
    gamertag: string;
    xuid?: string | null;
    resolveXuid?: boolean;
    defaultAllowlist?: boolean;
    ignoresPlayerLimit?: boolean;
    defaultPermission?: PlayerPermission;
    notes?: string;
  }): Promise<ManagedUser> {
    const gamertag = sanitizePlayerName(input.gamertag.trim());
    let xuid = validateXuid(input.xuid);
    const existing = this.db.raw.prepare(
      "SELECT id FROM users WHERE gamertag = ? COLLATE NOCASE",
    ).get(gamertag);
    if (existing) {
      throw new AppError(
        409,
        `User already exists: ${gamertag}`,
        "USER_EXISTS",
      );
    }
    if (!xuid && input.resolveXuid !== false) {
      const lookup = await this.lookupXuid(gamertag);
      if (lookup.xuid) xuid = lookup.xuid;
    }
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db.raw.prepare(
      `INSERT INTO users (id, gamertag, xuid, default_allowlist, ignores_player_limit, default_permission, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      gamertag,
      xuid,
      input.defaultAllowlist === false ? 0 : 1,
      input.ignoresPlayerLimit ? 1 : 0,
      input.defaultPermission ?? "member",
      input.notes ?? "",
      now,
      now,
    );
    return this.getUser(id);
  }

  async bulkCreateUsers(
    entries: {
      gamertag: string;
      xuid?: string | null;
      defaultAllowlist?: boolean;
      ignoresPlayerLimit?: boolean;
      defaultPermission?: PlayerPermission;
      notes?: string;
    }[],
    resolveXuid = true,
  ): Promise<
    { created: ManagedUser[]; skipped: { gamertag: string; reason: string }[] }
  > {
    const created: ManagedUser[] = [];
    const skipped: { gamertag: string; reason: string }[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      const key = entry.gamertag.trim().toLowerCase();
      if (!key) {
        skipped.push({ gamertag: entry.gamertag, reason: "Empty gamertag" });
        continue;
      }
      if (seen.has(key)) {
        skipped.push({
          gamertag: entry.gamertag,
          reason: "Duplicate in batch",
        });
        continue;
      }
      seen.add(key);
      try {
        created.push(await this.createUser({ ...entry, resolveXuid }));
      } catch (err) {
        skipped.push({
          gamertag: entry.gamertag,
          reason: err instanceof Error ? err.message : "Invalid entry",
        });
      }
    }
    return { created, skipped };
  }

  updateUser(
    id: string,
    patch: {
      gamertag?: string;
      xuid?: string | null;
      defaultAllowlist?: boolean;
      ignoresPlayerLimit?: boolean;
      defaultPermission?: PlayerPermission;
      notes?: string;
    },
  ): ManagedUser {
    const user = this.getUser(id);
    const gamertag = patch.gamertag !== undefined
      ? sanitizePlayerName(patch.gamertag.trim())
      : user.gamertag;
    if (patch.gamertag !== undefined) {
      const collision = this.db.raw.prepare(
        "SELECT id FROM users WHERE gamertag = ? COLLATE NOCASE AND id != ?",
      ).get(gamertag, id);
      if (collision) {
        throw new AppError(
          409,
          `User already exists: ${gamertag}`,
          "USER_EXISTS",
        );
      }
    }
    const xuid = patch.xuid !== undefined
      ? validateXuid(patch.xuid)
      : user.xuid;
    this.db.raw.prepare(
      `UPDATE users SET gamertag = ?, xuid = ?, default_allowlist = ?, ignores_player_limit = ?, default_permission = ?, notes = ?, updated_at = ? WHERE id = ?`,
    ).run(
      gamertag,
      xuid,
      (patch.defaultAllowlist ?? user.defaultAllowlist) ? 1 : 0,
      (patch.ignoresPlayerLimit ?? user.ignoresPlayerLimit) ? 1 : 0,
      patch.defaultPermission ?? user.defaultPermission,
      patch.notes ?? user.notes,
      Date.now(),
      id,
    );
    return this.getUser(id);
  }

  deleteUser(id: string): void {
    this.getUser(id);
    this.db.raw.prepare("DELETE FROM users WHERE id = ?").run(id);
  }

  async resolveUserXuid(id: string): Promise<ManagedUser> {
    const user = this.getUser(id);
    const lookup = await this.lookupXuid(user.gamertag);
    if (!lookup.xuid) {
      throw new AppError(
        404,
        "Could not resolve XUID for gamertag",
        "XUID_NOT_FOUND",
      );
    }
    this.db.raw.prepare(
      "UPDATE users SET xuid = ?, updated_at = ? WHERE id = ?",
    ).run(
      lookup.xuid,
      Date.now(),
      id,
    );
    return this.getUser(id);
  }

  private serverDirFor(serverId: string): Promise<string> {
    return this.lifecycle.getServerDir(serverId);
  }

  private async readAllowlistFile(
    serverDir: string,
  ): Promise<AllowlistEntry[]> {
    try {
      const parsed = JSON.parse(
        await Deno.readTextFile(path.join(serverDir, "allowlist.json")),
      );
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((e) => e && typeof e.name === "string").map((e) => ({
        name: e.name as string,
        ...(typeof e.xuid === "string" || typeof e.xuid === "number"
          ? { xuid: String(e.xuid) }
          : {}),
        ignoresPlayerLimit: e.ignoresPlayerLimit === true,
      }));
    } catch {
      return [];
    }
  }

  private async readPermissionsFile(
    serverDir: string,
  ): Promise<PermissionEntry[]> {
    try {
      const parsed = JSON.parse(
        await Deno.readTextFile(path.join(serverDir, "permissions.json")),
      );
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((e) => e && typeof e.xuid === "string").map((e) => ({
        permission: e.permission as PlayerPermission,
        xuid: String(e.xuid),
      }));
    } catch {
      return [];
    }
  }

  async getServerAllowlist(
    serverId: string,
  ): Promise<{ allowListEnabled: boolean; entries: AllowlistEntry[] }> {
    const serverDir = await this.serverDirFor(serverId);
    const entries = await this.readAllowlistFile(serverDir);
    const props = parseServerProperties(
      await readServerPropertiesFile(path.join(serverDir, "server.properties")),
    );
    return { allowListEnabled: props["allow-list"] === "true", entries };
  }

  private async execReload(
    containerId: string | null,
    running: boolean,
    command: string,
  ): Promise<boolean> {
    if (!containerId || !running) return false;
    try {
      await this.docker.execCommand(containerId, ["send-command", command]);
      return true;
    } catch {
      return false;
    }
  }

  async updateServerAllowlist(
    serverId: string,
    entries: AllowlistEntry[],
  ): Promise<{ entries: AllowlistEntry[]; reloaded: boolean }> {
    const serverDir = await this.serverDirFor(serverId);
    return this.lifecycle.withServerLock(serverId, async () => {
      const deduped = new Map<string, AllowlistEntry>();
      for (const entry of entries) {
        const name = sanitizePlayerName(entry.name.trim());
        const key = name.toLowerCase();
        deduped.set(key, {
          name,
          ...(validateXuid(entry.xuid)
            ? { xuid: validateXuid(entry.xuid)! }
            : {}),
          ignoresPlayerLimit: entry.ignoresPlayerLimit === true,
        });
      }
      const finalEntries = [...deduped.values()];
      await writeAllowlistFile(serverDir, finalEntries);
      const server = await this.lifecycle.getServer(serverId);
      const reloaded = await this.execReload(
        server.container_id,
        server.status === "running",
        "allowlist reload",
      );
      return { entries: finalEntries, reloaded };
    });
  }

  async syncDefaultAllowlistToServer(
    serverId: string,
    opts: {
      mode?: "replace" | "merge";
      syncPermissions?: boolean;
      enableAllowList?: boolean;
    } = {},
  ): Promise<SyncResult> {
    const serverDir = await this.serverDirFor(serverId);
    const server = await this.lifecycle.getServer(serverId);
    const mode = opts.mode ?? "replace";
    return this.lifecycle.withServerLock(serverId, async () => {
      const defaults = listDefaultAllowlistEntries(this.db);
      let finalEntries: AllowlistEntry[];
      if (mode === "merge") {
        const existing = await this.readAllowlistFile(serverDir);
        const merged = new Map<string, AllowlistEntry>();
        for (const e of existing) merged.set(e.name.toLowerCase(), e);
        for (const d of defaults) {
          const key = d.name.toLowerCase();
          const existingEntry = merged.get(key);
          if (
            existingEntry && d.xuid && existingEntry.xuid &&
            d.xuid !== existingEntry.xuid
          ) {
            // xuid conflict — default wins on exact name match
          }
          merged.set(key, {
            ...existingEntry,
            ...d,
            ignoresPlayerLimit: d.ignoresPlayerLimit ||
              existingEntry?.ignoresPlayerLimit === true,
          });
        }
        // also merge by xuid for entries whose names may differ
        finalEntries = [...merged.values()];
        const seenXuids = new Set<string>();
        finalEntries = finalEntries.filter((e) => {
          if (!e.xuid) return true;
          if (seenXuids.has(e.xuid)) return false;
          seenXuids.add(e.xuid);
          return true;
        });
      } else {
        finalEntries = defaults;
      }
      await writeAllowlistFile(serverDir, finalEntries);

      let permissionsCount = 0;
      if (opts.syncPermissions) {
        const defaultPerms = listDefaultPermissionEntries(this.db);
        let finalPerms: PermissionEntry[];
        if (mode === "merge") {
          const existing = await this.readPermissionsFile(serverDir);
          const merged = new Map<string, PermissionEntry>();
          for (const e of existing) merged.set(e.xuid, e);
          for (const d of defaultPerms) merged.set(d.xuid, d);
          finalPerms = [...merged.values()];
        } else {
          finalPerms = defaultPerms;
        }
        await writePermissionsFile(serverDir, finalPerms);
        permissionsCount = finalPerms.length;
      }

      let allowListEnabled: boolean | undefined;
      if (opts.enableAllowList) {
        const propsPath = path.join(serverDir, "server.properties");
        const current = await readServerPropertiesFile(propsPath);
        const updated = updateServerProperties(current, {
          "allow-list": "true",
        });
        await writeServerPropertiesFile(propsPath, updated);
        allowListEnabled = true;
      } else {
        const props = parseServerProperties(
          await readServerPropertiesFile(
            path.join(serverDir, "server.properties"),
          ),
        );
        allowListEnabled = props["allow-list"] === "true";
      }

      const running = server.status === "running";
      let reloaded = await this.execReload(
        server.container_id,
        running,
        "allowlist reload",
      );
      if (opts.syncPermissions && reloaded) {
        reloaded = await this.execReload(
          server.container_id,
          running,
          "permission reload",
        ) && reloaded;
      }

      return {
        serverId,
        serverName: server.name,
        count: finalEntries.length,
        permissionsCount,
        reloaded,
        allowListEnabled,
      };
    });
  }

  async syncDefaultAllowlistToServers(
    opts: {
      mode?: "replace" | "merge";
      syncPermissions?: boolean;
      enableAllowList?: boolean;
      serverIds?: string[];
    } = {},
  ): Promise<{ results: SyncResult[] }> {
    const servers = await this.lifecycle.listServers();
    const targets = opts.serverIds
      ? servers.filter((s) => opts.serverIds!.includes(s.id))
      : servers;
    const results: SyncResult[] = [];
    for (const server of targets) {
      try {
        results.push(
          await this.syncDefaultAllowlistToServer(server.id, {
            mode: opts.mode,
            syncPermissions: opts.syncPermissions,
            enableAllowList: opts.enableAllowList,
          }),
        );
      } catch (err) {
        results.push({
          serverId: server.id,
          serverName: server.name,
          count: 0,
          permissionsCount: 0,
          reloaded: false,
          error: err instanceof Error ? err.message : "Sync failed",
        });
      }
    }
    return { results };
  }
}
