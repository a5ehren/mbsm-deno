import path from "node:path";
import type { AppConfig } from "../config.ts";
import type { AppDatabase } from "../db/client.ts";
import { AppError } from "../errors.ts";
import { assertSafeName, resolveSafePath } from "../files/sandbox.ts";
import { zipPaths } from "../files/archive.ts";
import { moveFileSafe } from "../files/upload.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import type { DockerClient } from "../docker/client.ts";
import type { RealtimeHub } from "../realtime/hub.ts";
import {
  inspectArchive,
  installUploadedArchive,
  removePacksByUuid,
  setPacksEnabled,
} from "./addons.ts";
import { enableWorld, getActiveWorldName } from "./worlds.ts";

export interface LibraryPackMeta {
  type: "BP" | "RP";
  uuid: string;
  version: number[];
  name: string;
  description: string;
}

export interface LibraryItem {
  id: string;
  kind: "addon" | "world";
  name: string;
  description: string;
  fileName: string;
  sizeBytes: number;
  packType: "BP" | "RP" | "BP+RP" | null;
  packs: LibraryPackMeta[];
  defaultEnabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type AddonDeployAction =
  | "install_enable"
  | "install_only"
  | "enable"
  | "disable"
  | "remove";

export interface LibraryDeployResult {
  serverId: string;
  serverName: string;
  ok: boolean;
  detail?: string;
  worldName?: string;
  restarted?: boolean;
  error?: string;
}

interface LibraryRow {
  id: string;
  kind: "addon" | "world";
  name: string;
  description: string;
  file_name: string;
  stored_path: string;
  size_bytes: number;
  pack_type: "BP" | "RP" | "BP+RP" | null;
  packs_json: string;
  default_enabled: number;
  created_at: number;
  updated_at: number;
}

function rowToItem(row: LibraryRow): LibraryItem {
  let packs: LibraryPackMeta[] = [];
  try {
    const parsed = JSON.parse(row.packs_json);
    if (Array.isArray(parsed)) packs = parsed;
  } catch {
    // corrupt — treat as no packs
  }
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    fileName: row.file_name,
    sizeBytes: row.size_bytes,
    packType: row.pack_type,
    packs,
    defaultEnabled: row.default_enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listDefaultLibraryAddons(
  db: AppDatabase,
): (LibraryItem & { storedPath: string })[] {
  const rows = db.raw.prepare(
    `SELECT * FROM library_items WHERE kind = 'addon' AND default_enabled = 1 ORDER BY created_at ASC`,
  ).all() as unknown as LibraryRow[];
  return rows.map((row) => ({
    ...rowToItem(row),
    storedPath: row.stored_path,
  }));
}

export function getLibraryItemWithPath(
  db: AppDatabase,
  id: string,
): (LibraryItem & { storedPath: string }) | null {
  const row = db.raw.prepare("SELECT * FROM library_items WHERE id = ?").get(
    id,
  ) as unknown as LibraryRow | undefined;
  if (!row) return null;
  return { ...rowToItem(row), storedPath: row.stored_path };
}

export class LibraryService {
  readonly libraryDir: string;

  constructor(
    private config: AppConfig,
    private db: AppDatabase,
    private lifecycle: ServerLifecycleService,
    private docker: DockerClient,
    private hub: RealtimeHub,
  ) {
    this.libraryDir = path.join(config.dataDir, "library");
  }

  listItems(kind?: "addon" | "world"): LibraryItem[] {
    const rows = (kind
      ? this.db.raw.prepare(
        "SELECT * FROM library_items WHERE kind = ? ORDER BY created_at DESC",
      ).all(kind)
      : this.db.raw.prepare(
        "SELECT * FROM library_items ORDER BY created_at DESC",
      ).all()) as unknown as LibraryRow[];
    return rows.map(rowToItem);
  }

  getItem(id: string): LibraryItem {
    const item = getLibraryItemWithPath(this.db, id);
    if (!item) {
      throw new AppError(404, `Library item not found: ${id}`, "NOT_FOUND");
    }
    return item;
  }

  async uploadItem(
    tmpPath: string,
    originalFileName: string,
    opts: { defaultEnabled?: boolean } = {},
  ): Promise<LibraryItem> {
    const tmpDir = path.join(this.config.dataDir, ".tmp");
    const inspected = await inspectArchive(tmpDir, tmpPath, originalFileName);

    const id = crypto.randomUUID();
    const ext = originalFileName.toLowerCase().match(
      /\.(mcpack|mcaddon|mcworld|mctemplate|zip)$/,
    )?.[1] ?? "zip";
    const storedPath = `${id}.${ext}`;
    await Deno.mkdir(this.libraryDir, { recursive: true });
    const dest = path.join(this.libraryDir, storedPath);
    await moveFileSafe(tmpPath, dest);
    const stat = await Deno.stat(dest);

    const now = Date.now();
    const defaultEnabled = inspected.kind === "addon" &&
      opts.defaultEnabled === true;
    this.db.raw.prepare(
      `INSERT INTO library_items (id, kind, name, description, file_name, stored_path, size_bytes, pack_type, packs_json, default_enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      inspected.kind,
      inspected.name,
      inspected.kind === "addon" ? inspected.description : "",
      originalFileName,
      storedPath,
      stat.size,
      inspected.kind === "addon" ? inspected.packType : null,
      JSON.stringify(inspected.kind === "addon" ? inspected.packs : []),
      defaultEnabled ? 1 : 0,
      now,
      now,
    );
    return this.getItem(id);
  }

  updateItem(
    id: string,
    patch: { name?: string; description?: string; defaultEnabled?: boolean },
  ): LibraryItem {
    const item = this.getItem(id);
    const name = patch.name !== undefined ? patch.name.trim() : item.name;
    if (!name) {
      throw new AppError(400, "Name cannot be empty", "VALIDATION_ERROR");
    }
    const description = patch.description ?? item.description;
    const defaultEnabled = item.kind === "addon"
      ? (patch.defaultEnabled ?? item.defaultEnabled)
      : false;
    this.db.raw.prepare(
      "UPDATE library_items SET name = ?, description = ?, default_enabled = ?, updated_at = ? WHERE id = ?",
    ).run(name, description, defaultEnabled ? 1 : 0, Date.now(), id);
    return this.getItem(id);
  }

  async deleteItem(id: string): Promise<void> {
    const item = getLibraryItemWithPath(this.db, id);
    if (!item) {
      throw new AppError(404, `Library item not found: ${id}`, "NOT_FOUND");
    }
    this.db.raw.prepare("DELETE FROM library_items WHERE id = ?").run(id);
    const abs = await resolveSafePath(this.libraryDir, item.storedPath).catch(
      () => null,
    );
    if (abs) await Deno.remove(abs).catch(() => {});
  }

  async getDownloadFile(
    id: string,
  ): Promise<{ absPath: string; fileName: string; sizeBytes: number }> {
    const item = getLibraryItemWithPath(this.db, id);
    if (!item) {
      throw new AppError(404, `Library item not found: ${id}`, "NOT_FOUND");
    }
    const abs = await resolveSafePath(this.libraryDir, item.storedPath);
    const stat = await Deno.stat(abs).catch(() => null);
    if (!stat?.isFile) {
      throw new AppError(404, "Library file missing on disk", "NOT_FOUND");
    }
    return { absPath: abs, fileName: item.fileName, sizeBytes: stat.size };
  }

  async deployItemToServers(
    itemId: string,
    opts: {
      serverIds?: string[];
      action?: AddonDeployAction;
      activate?: boolean;
    } = {},
  ): Promise<{ results: LibraryDeployResult[] }> {
    const item = getLibraryItemWithPath(this.db, itemId);
    if (!item) {
      throw new AppError(404, `Library item not found: ${itemId}`, "NOT_FOUND");
    }
    const absPath = await resolveSafePath(this.libraryDir, item.storedPath);
    const tmpDir = path.join(this.config.dataDir, ".tmp");

    const all = await this.lifecycle.listServers();
    const targets = opts.serverIds?.length
      ? all.filter((s) => opts.serverIds!.includes(s.id))
      : all;

    const results: LibraryDeployResult[] = [];
    for (const server of targets) {
      const base = { serverId: server.id, serverName: server.name };
      try {
        const serverDir = await this.lifecycle.getServerDir(server.id);
        if (item.kind === "addon") {
          const action = opts.action ?? "install_enable";
          const activeWorld = await getActiveWorldName(serverDir);
          const detail = await this.lifecycle.withServerLock(
            server.id,
            async () => {
              if (action === "install_enable" || action === "install_only") {
                await installUploadedArchive(
                  serverDir,
                  tmpDir,
                  absPath,
                  item.fileName,
                );
              }
              if (action === "install_enable" || action === "enable") {
                await setPacksEnabled(serverDir, activeWorld, item.packs, true);
              } else if (action === "disable") {
                await setPacksEnabled(
                  serverDir,
                  activeWorld,
                  item.packs,
                  false,
                );
              } else if (action === "remove") {
                const n = await removePacksByUuid(
                  serverDir,
                  activeWorld,
                  item.packs,
                );
                return `removed ${n} pack(s)`;
              }
              return action;
            },
          );
          this.hub.emit({ type: "server:updated", serverId: server.id });
          results.push({ ...base, ok: true, detail });
        } else {
          // world — install under lock, then activate OUTSIDE the lock to
          // avoid deadlocking on enableWorld's own withServerLock
          const installed = await this.lifecycle.withServerLock(
            server.id,
            async () => {
              return await installUploadedArchive(
                serverDir,
                tmpDir,
                absPath,
                item.fileName,
              );
            },
          );
          if (installed.kind !== "world") {
            throw new AppError(
              400,
              "Archive did not install as a world",
              "INVALID_WORLD",
            );
          }
          let restarted = false;
          if (opts.activate === true) {
            const res = await enableWorld(
              this.lifecycle,
              this.docker,
              this.hub,
              server.id,
              installed.worldName,
            );
            restarted = res.restarted;
          }
          this.hub.emit({ type: "server:updated", serverId: server.id });
          results.push({
            ...base,
            ok: true,
            worldName: installed.worldName,
            restarted,
          });
        }
      } catch (err) {
        results.push({ ...base, ok: false, error: (err as Error).message });
      }
    }
    return { results };
  }

  async saveServerWorldToLibrary(
    serverId: string,
    worldName: string,
    displayName?: string,
  ): Promise<LibraryItem> {
    assertSafeName(worldName);
    const serverDir = await this.lifecycle.getServerDir(serverId);
    const worldAbs = await resolveSafePath(
      serverDir,
      path.posix.join("worlds", worldName),
    );
    const stat = await Deno.stat(worldAbs).catch(() => null);
    if (!stat?.isDirectory) {
      throw new AppError(404, `World not found: ${worldName}`, "NOT_FOUND");
    }

    let levelName = "";
    try {
      levelName =
        (await Deno.readTextFile(path.join(worldAbs, "levelname.txt"))).trim();
    } catch {
      // no levelname.txt
    }

    const id = crypto.randomUUID();
    const storedPath = `${id}.mcworld`;
    await Deno.mkdir(this.libraryDir, { recursive: true });
    const destZip = path.join(this.libraryDir, storedPath);

    // zip the world directory *contents* so level.dat/levelname.txt sit at
    // the archive root, as .mcworld consumers expect
    const entries: string[] = [];
    for await (const entry of Deno.readDir(worldAbs)) entries.push(entry.name);
    await zipPaths(worldAbs, entries, destZip);

    const zipStat = await Deno.stat(destZip);
    const now = Date.now();
    this.db.raw.prepare(
      `INSERT INTO library_items (id, kind, name, description, file_name, stored_path, size_bytes, pack_type, packs_json, default_enabled, created_at, updated_at)
       VALUES (?, 'world', ?, '', ?, ?, ?, NULL, '[]', 0, ?, ?)`,
    ).run(
      id,
      displayName?.trim() || levelName || worldName,
      `${worldName}.mcworld`,
      storedPath,
      zipStat.size,
      now,
      now,
    );
    return this.getItem(id);
  }
}
