import path from "node:path";
import { AppError } from "../errors.ts";
import {
  listDefaultAllowlistEntries,
  listDefaultPermissionEntries,
  writeAllowlistFile,
  writePermissionsFile,
} from "../bedrock/users.ts";
import {
  getLibraryItemWithPath,
  listDefaultLibraryAddons,
} from "../bedrock/library.ts";
import { installUploadedArchive, setPacksEnabled } from "../bedrock/addons.ts";
import { type AppConfig, isValidIpv4 } from "../config.ts";
import type { AppDatabase } from "../db/client.ts";
import { DockerApiError, DockerClient } from "./client.ts";
import {
  BDS_IMAGE,
  buildContainerSpec,
  type ContainerConfig,
  ContainerConfigSchema,
  parseContainerConfig,
  RESERVED_ENV_KEYS,
  SERVER_ID_LABEL,
} from "./spec.ts";
import {
  DEFAULT_HEALTHCHECK,
  type HealthcheckConfig,
  HealthcheckConfigSchema,
} from "../bedrock/healthcheck.ts";
import { allocateGamePort, allocateUdpBlock } from "../bedrock/nethernet.ts";
import {
  parseServerProperties,
  readServerPropertiesFile,
  updateServerProperties,
  writeServerPropertiesFile,
} from "../bedrock/properties.ts";
import {
  generateWireguardConfigs,
  type WireguardConfigs,
} from "../bedrock/wireguard.ts";
import type { RealtimeHub } from "../realtime/hub.ts";

export interface ServerRow {
  id: string;
  name: string;
  container_id: string | null;
  version: string;
  memory_mb: number;
  game_port: number;
  udp_start: number;
  transport: "nethernet" | "raknet";
  healthcheck_json: string;
  container_config_json: string;
  created_at: number;
  updated_at: number;
}

export type ServerStatus =
  | "running"
  | "stopped"
  | "exited"
  | "created"
  | "restarting"
  | "missing";
export type ServerHealth = "healthy" | "unhealthy" | "starting" | "none";

export interface ServerView
  extends Omit<ServerRow, "healthcheck_json" | "container_config_json"> {
  healthcheck: HealthcheckConfig;
  containerConfig: ContainerConfig;
  status: ServerStatus;
  health: ServerHealth;
}

export interface CreateServerInput {
  name: string;
  version?: string;
  memoryMb?: number;
  gamePort?: number;
  udpStart?: number;
  transport?: "nethernet" | "raknet";
  healthcheck?: HealthcheckConfig;
  autoStart?: boolean;
  containerConfig?: Partial<ContainerConfig>;
  properties?: Record<string, string>;
  applyDefaultAllowlist?: boolean;
  applyDefaultAddons?: boolean;
  libraryAddonIds?: string[];
  libraryWorldId?: string;
}

function slugify(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(
    /^-+|-+$/g,
    "",
  );
  return slug || "server";
}

function rowToView(
  row: ServerRow,
  status: ServerStatus,
  health: ServerHealth,
): ServerView {
  const { healthcheck_json, container_config_json, ...rest } = row;
  let healthcheck: HealthcheckConfig;
  try {
    healthcheck = JSON.parse(healthcheck_json) as HealthcheckConfig;
  } catch {
    healthcheck = DEFAULT_HEALTHCHECK;
  }
  return {
    ...rest,
    healthcheck,
    containerConfig: parseContainerConfig(container_config_json),
    status,
    health,
  };
}

async function copyDirRecursive(src: string, dest: string): Promise<void> {
  await Deno.mkdir(dest, { recursive: true });
  for await (const entry of Deno.readDir(src)) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory) {
      await copyDirRecursive(srcPath, destPath);
    } else if (entry.isFile) {
      await Deno.copyFile(srcPath, destPath);
    }
  }
}

export class ServerLifecycleService {
  private locks = new Map<string, Promise<unknown>>();
  private cachedHostDataDir: string | null = null;

  constructor(
    private config: AppConfig,
    private db: AppDatabase,
    private docker: DockerClient,
    private hub: RealtimeHub,
  ) {}

  withServerLock<T>(serverId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(serverId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.locks.set(serverId, next);
    next.finally(() => {
      if (this.locks.get(serverId) === next) this.locks.delete(serverId);
    }).catch(() => {});
    return next;
  }

  private serverDir(id: string): string {
    return path.join(this.config.dataDir, "servers", id);
  }

  getServerDir(id: string): Promise<string> {
    this.getRow(id);
    return Promise.resolve(this.serverDir(id));
  }

  private propertiesPath(id: string): string {
    return path.join(this.serverDir(id), "server.properties");
  }

  async resolveHostDataDir(): Promise<string> {
    if (this.config.hostDataDir) return this.config.hostDataDir;
    if (this.cachedHostDataDir) return this.cachedHostDataDir;
    let resolved = this.config.dataDir;
    try {
      const containers = await this.docker.listContainers(true);
      for (const summary of containers) {
        try {
          const inspect = await this.docker.inspectContainer(summary.Id);
          for (const mount of inspect.Mounts ?? []) {
            if (mount.Destination === this.config.dataDir) {
              resolved = mount.Source;
              break;
            }
          }
        } catch {
          // skip uninspectable container
        }
      }
    } catch {
      // docker unreachable; fall back to local path
    }
    this.cachedHostDataDir = resolved;
    return resolved;
  }

  async reconcileContainers(): Promise<void> {
    const containers = await this.docker.listContainers(true, {
      label: [SERVER_ID_LABEL],
    });
    const byId = new Map<string, string>();
    for (const c of containers) {
      const serverId = c.Labels?.[SERVER_ID_LABEL];
      if (serverId) byId.set(serverId, c.Id);
    }
    const rows = this.db.raw.prepare("SELECT id, container_id FROM servers")
      .all() as {
        id: string;
        container_id: string | null;
      }[];
    const update = this.db.raw.prepare(
      "UPDATE servers SET container_id = ?, updated_at = ? WHERE id = ?",
    );
    for (const row of rows) {
      const live = byId.get(row.id) ?? null;
      if (live !== row.container_id) update.run(live, Date.now(), row.id);
    }
  }

  private getRow(id: string): ServerRow {
    const row = this.db.raw.prepare("SELECT * FROM servers WHERE id = ?").get(
      id,
    ) as
      | ServerRow
      | undefined;
    if (!row) throw new AppError(404, `Server not found: ${id}`, "NOT_FOUND");
    return row;
  }

  private async liveState(
    row: ServerRow,
  ): Promise<{ status: ServerStatus; health: ServerHealth }> {
    if (!row.container_id) return { status: "missing", health: "none" };
    try {
      const inspect = await this.docker.inspectContainer(row.container_id);
      const raw = inspect.State?.Status ?? "missing";
      const status: ServerStatus = inspect.State?.Running
        ? "running"
        : raw === "restarting"
        ? "restarting"
        : raw === "created"
        ? "created"
        : raw === "exited"
        ? "exited"
        : "stopped";
      const healthRaw = inspect.State?.Health?.Status;
      const health: ServerHealth = healthRaw === "healthy"
        ? "healthy"
        : healthRaw === "unhealthy"
        ? "unhealthy"
        : healthRaw === "starting"
        ? "starting"
        : "none";
      return { status, health };
    } catch (err) {
      if (err instanceof DockerApiError && err.statusCode === 404) {
        return { status: "missing", health: "none" };
      }
      throw err;
    }
  }

  private async toView(row: ServerRow): Promise<ServerView> {
    const { status, health } = await this.liveState(row);
    return rowToView(row, status, health);
  }

  listServers(): Promise<ServerView[]> {
    const rows = this.db.raw.prepare(
      "SELECT * FROM servers ORDER BY created_at ASC",
    ).all() as unknown as ServerRow[];
    return Promise.all(rows.map((row) => this.toView(row)));
  }

  getServer(id: string): Promise<ServerView> {
    return this.toView(this.getRow(id));
  }

  private ensureUniqueSlug(base: string): string {
    void base;
    let slug = base;
    let n = 2;
    while (
      this.db.raw.prepare("SELECT 1 FROM servers WHERE id = ? OR name = ?").get(
        slug,
        slug,
      )
    ) {
      slug = `${base}-${n++}`;
    }
    return slug;
  }

  async createServer(input: CreateServerInput): Promise<ServerView> {
    const id = await this.ensureUniqueSlug(slugify(input.name));
    return this.withServerLock(id, async () => {
      const live = await this.docker.listContainers(true);
      const udpBase = Number(this.getSettingValue("udp_range_base") ?? "20000");

      const parsedConfig = ContainerConfigSchema.safeParse(
        input.containerConfig ?? {},
      );
      if (!parsedConfig.success) {
        throw new AppError(
          400,
          parsedConfig.error.issues.map((i) => i.message).join("; "),
          "VALIDATION_ERROR",
        );
      }
      const containerConfig = parsedConfig.data;
      for (const key of Object.keys(containerConfig.env)) {
        if (RESERVED_ENV_KEYS.has(key)) {
          throw new AppError(
            400,
            `Environment variable ${key} is managed by the server manager and cannot be overridden`,
            "RESERVED_ENV_KEY",
          );
        }
      }

      const row = this.db.transaction(() => {
        const gamePort = allocateGamePort(this.db, live, {
          requestedPort: input.gamePort,
        });
        const udpStart = allocateUdpBlock(this.db, live, {
          requestedStart: input.udpStart,
          basePort: udpBase,
        });
        const now = Date.now();
        const healthcheck = input.healthcheck ?? DEFAULT_HEALTHCHECK;
        this.db.raw.prepare(
          `INSERT INTO servers (id, name, container_id, version, memory_mb, game_port, udp_start, transport, healthcheck_json, container_config_json, created_at, updated_at)
           VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.name,
          input.version ?? "LATEST",
          input.memoryMb ?? 2048,
          gamePort,
          udpStart,
          input.transport ?? "nethernet",
          JSON.stringify(healthcheck),
          JSON.stringify(containerConfig),
          now,
          now,
        );
        return this.getRow(id);
      });

      await Deno.mkdir(this.serverDir(id), { recursive: true });
      if (input.applyDefaultAllowlist !== false) {
        const defaultAllowlist = listDefaultAllowlistEntries(this.db);
        if (defaultAllowlist.length > 0) {
          await writeAllowlistFile(this.serverDir(id), defaultAllowlist);
        }
        const defaultPerms = listDefaultPermissionEntries(this.db);
        if (defaultPerms.length > 0) {
          await writePermissionsFile(this.serverDir(id), defaultPerms);
        }
      }
      const initialProps: Record<string, string> = {};
      for (const [key, value] of Object.entries(input.properties ?? {})) {
        if (
          key === "server-udp-ports" || key === "transport" ||
          key === "server-public-ip"
        ) continue;
        initialProps[key] = value;
      }

      const tmpDir = path.join(this.config.dataDir, ".tmp");
      await Deno.mkdir(tmpDir, { recursive: true });
      if (input.libraryWorldId) {
        const worldItem = getLibraryItemWithPath(
          this.db,
          input.libraryWorldId,
        );
        if (!worldItem) {
          throw new AppError(
            404,
            `Library item not found: ${input.libraryWorldId}`,
            "NOT_FOUND",
          );
        }
        if (worldItem.kind !== "world") {
          throw new AppError(
            400,
            "libraryWorldId must reference a library world",
            "VALIDATION_ERROR",
          );
        }
        const worldAbs = path.join(
          this.config.dataDir,
          "library",
          worldItem.storedPath,
        );
        const installed = await installUploadedArchive(
          this.serverDir(id),
          tmpDir,
          worldAbs,
          worldItem.fileName,
        );
        if (installed.kind !== "world") {
          throw new AppError(
            400,
            "Library world archive did not install as a world",
            "INVALID_WORLD",
          );
        }
        initialProps["level-name"] = installed.worldName;
      }

      const propsContent = updateServerProperties("", initialProps, {
        udpStart: row.udp_start,
        publicIp: this.effectivePublicIp(row),
        transport: row.transport,
      });
      await writeServerPropertiesFile(this.propertiesPath(id), propsContent);

      const activeWorld = initialProps["level-name"] || "Bedrock level";
      const addonsToInstall: {
        storedPath: string;
        fileName: string;
        packs: { type: "BP" | "RP"; uuid: string; version: number[] }[];
      }[] = [];
      if (input.libraryAddonIds) {
        for (const addonId of input.libraryAddonIds) {
          const item = getLibraryItemWithPath(this.db, addonId);
          if (!item) {
            throw new AppError(
              404,
              `Library item not found: ${addonId}`,
              "NOT_FOUND",
            );
          }
          if (item.kind !== "addon") {
            throw new AppError(
              400,
              `Library item ${addonId} is not an addon`,
              "VALIDATION_ERROR",
            );
          }
          addonsToInstall.push(item);
        }
      } else if (input.applyDefaultAddons !== false) {
        addonsToInstall.push(...listDefaultLibraryAddons(this.db));
      }
      for (const addon of addonsToInstall) {
        const absPath = path.join(
          this.config.dataDir,
          "library",
          addon.storedPath,
        );
        await installUploadedArchive(
          this.serverDir(id),
          tmpDir,
          absPath,
          addon.fileName,
        );
        await setPacksEnabled(
          this.serverDir(id),
          activeWorld,
          addon.packs,
          true,
        );
      }

      const containerId = await this.createManagedContainer(row);
      this.db.raw.prepare(
        "UPDATE servers SET container_id = ?, updated_at = ? WHERE id = ?",
      )
        .run(containerId, Date.now(), id);

      if (input.autoStart !== false) {
        await this.docker.startContainer(containerId);
      }
      const finalRow = this.getRow(id);
      this.hub.emit({ type: "server:updated", serverId: id });
      return this.toView(finalRow);
    });
  }

  private async createManagedContainer(row: ServerRow): Promise<string> {
    const hostDataDir = await this.resolveHostDataDir();
    const hostServerPath = path.join(hostDataDir, "servers", row.id);
    const spec = buildContainerSpec(
      {
        id: row.id,
        name: row.name,
        version: row.version,
        memoryMb: row.memory_mb,
        gamePort: row.game_port,
        udpStart: row.udp_start,
        transport: row.transport,
        healthcheck: rowToView(row, "missing", "none").healthcheck,
        containerConfig: parseContainerConfig(row.container_config_json),
        publicIp: this.effectivePublicIp(row),
      },
      hostServerPath,
    );
    try {
      const created = await this.docker.createContainer(row.name, spec);
      return created.Id;
    } catch (err) {
      if (err instanceof DockerApiError && err.statusCode === 404) {
        const containerConfig = parseContainerConfig(row.container_config_json);
        await this.docker.pullImage(BDS_IMAGE, containerConfig.imageTag);
        const created = await this.docker.createContainer(row.name, spec);
        return created.Id;
      }
      throw err;
    }
  }

  private effectivePublicIp(row: ServerRow): string {
    return parseContainerConfig(row.container_config_json).publicIp ||
      this.getSettingValue("public_ip") ||
      "";
  }

  private async rewriteProperties(
    row: ServerRow,
    forceTransport = false,
  ): Promise<void> {
    const current = await readServerPropertiesFile(this.propertiesPath(row.id));
    const updated = updateServerProperties(current, {}, {
      udpStart: row.udp_start,
      publicIp: this.effectivePublicIp(row),
      transport: row.transport,
      forceTransport,
    });
    await writeServerPropertiesFile(this.propertiesPath(row.id), updated);
  }

  private async containerRunning(containerId: string | null): Promise<boolean> {
    if (!containerId) return false;
    try {
      const inspect = await this.docker.inspectContainer(containerId);
      return inspect.State?.Running === true;
    } catch {
      return false;
    }
  }

  startServer(id: string): Promise<ServerView> {
    return this.withServerLock(id, async () => {
      const row = this.getRow(id);
      if (!row.container_id) {
        throw new AppError(409, "Server has no container", "NO_CONTAINER");
      }
      await this.docker.startContainer(row.container_id);
      this.hub.emit({ type: "server:updated", serverId: id });
      return this.toView(this.getRow(id));
    });
  }

  stopServer(id: string): Promise<ServerView> {
    return this.withServerLock(id, async () => {
      const row = this.getRow(id);
      if (!row.container_id) {
        throw new AppError(409, "Server has no container", "NO_CONTAINER");
      }
      await this.docker.stopContainer(row.container_id);
      this.hub.emit({ type: "server:updated", serverId: id });
      return this.toView(this.getRow(id));
    });
  }

  restartServer(id: string): Promise<ServerView> {
    return this.withServerLock(id, async () => {
      const row = this.getRow(id);
      if (!row.container_id) {
        throw new AppError(409, "Server has no container", "NO_CONTAINER");
      }
      await this.docker.restartContainer(row.container_id);
      this.hub.emit({ type: "server:updated", serverId: id });
      return this.toView(this.getRow(id));
    });
  }

  recreateContainer(
    id: string,
    opts: { forceTransport?: boolean } = {},
  ): Promise<ServerView> {
    return this.withServerLock(
      id,
      () => this.recreateContainerUnlocked(id, opts),
    );
  }

  private async recreateContainerUnlocked(
    id: string,
    opts: { forceTransport?: boolean } = {},
  ): Promise<ServerView> {
    {
      const row = this.getRow(id);
      const wasRunning = await this.containerRunning(row.container_id);
      if (row.container_id) {
        if (wasRunning) {
          await this.docker.stopContainer(row.container_id).catch((err) => {
            if (!(err instanceof DockerApiError && err.statusCode === 404)) {
              throw err;
            }
          });
        }
        await this.docker.removeContainer(row.container_id, true).catch(
          (err) => {
            if (!(err instanceof DockerApiError && err.statusCode === 404)) {
              throw err;
            }
          },
        );
      }

      await this.rewriteProperties(row, opts.forceTransport ?? false);

      const containerId = await this.createManagedContainer(row);
      this.db.raw.prepare(
        "UPDATE servers SET container_id = ?, updated_at = ? WHERE id = ?",
      )
        .run(containerId, Date.now(), id);
      if (wasRunning) {
        await this.docker.startContainer(containerId);
      }
      this.hub.emit({ type: "server:updated", serverId: id });
      return this.toView(this.getRow(id));
    }
  }

  renameServer(id: string, name: string): Promise<ServerView> {
    return this.withServerLock(id, () => {
      this.getRow(id);
      const existing = this.db.raw.prepare(
        "SELECT 1 FROM servers WHERE name = ? AND id != ?",
      ).get(name, id);
      if (existing) {
        throw new AppError(
          409,
          `Name already in use: ${name}`,
          "NAME_CONFLICT",
        );
      }
      this.db.raw.prepare(
        "UPDATE servers SET name = ?, updated_at = ? WHERE id = ?",
      ).run(name, Date.now(), id);
      return this.recreateContainerUnlocked(id);
    });
  }

  updateVersion(id: string, version: string): Promise<ServerView> {
    return this.withServerLock(id, () => {
      this.getRow(id);
      this.db.raw.prepare(
        "UPDATE servers SET version = ?, updated_at = ? WHERE id = ?",
      ).run(version, Date.now(), id);
      return this.recreateContainerUnlocked(id);
    });
  }

  updateMemory(id: string, memoryMb: number): Promise<ServerView> {
    return this.withServerLock(id, () => {
      this.getRow(id);
      this.db.raw.prepare(
        "UPDATE servers SET memory_mb = ?, updated_at = ? WHERE id = ?",
      ).run(memoryMb, Date.now(), id);
      return this.recreateContainerUnlocked(id);
    });
  }

  updatePort(id: string, gamePort: number): Promise<ServerView> {
    return this.withServerLock(id, async () => {
      this.getRow(id);
      const live = await this.docker.listContainers(true);
      const allocated = allocateGamePort(this.db, live, {
        requestedPort: gamePort,
        excludeServerId: id,
      });
      this.db.raw.prepare(
        "UPDATE servers SET game_port = ?, updated_at = ? WHERE id = ?",
      )
        .run(allocated, Date.now(), id);
      return this.recreateContainerUnlocked(id);
    });
  }

  updateTransport(
    id: string,
    transport: "nethernet" | "raknet",
  ): Promise<ServerView> {
    return this.withServerLock(id, () => {
      this.getRow(id);
      this.db.raw.prepare(
        "UPDATE servers SET transport = ?, updated_at = ? WHERE id = ?",
      )
        .run(transport, Date.now(), id);
      return this.recreateContainerUnlocked(id, { forceTransport: true });
    });
  }

  updateHealthcheck(
    id: string,
    healthcheck: HealthcheckConfig,
  ): Promise<ServerView> {
    return this.withServerLock(id, () => {
      this.getRow(id);
      const parsed = HealthcheckConfigSchema.parse(healthcheck);
      this.db.raw.prepare(
        "UPDATE servers SET healthcheck_json = ?, updated_at = ? WHERE id = ?",
      )
        .run(JSON.stringify(parsed), Date.now(), id);
      return this.recreateContainerUnlocked(id);
    });
  }

  async getConfig(
    id: string,
  ): Promise<{ content: string; properties: Record<string, string> }> {
    const row = this.getRow(id);
    const content = await readServerPropertiesFile(this.propertiesPath(row.id));
    return { content, properties: parseServerProperties(content) };
  }

  async updateConfig(
    id: string,
    updates: Record<string, string>,
  ): Promise<{ content: string; properties: Record<string, string> }> {
    const row = this.getRow(id);
    const current = await readServerPropertiesFile(this.propertiesPath(row.id));
    const updated = updateServerProperties(current, updates);
    await writeServerPropertiesFile(this.propertiesPath(row.id), updated);
    this.hub.emit({ type: "server:updated", serverId: id });
    return this.getConfig(id);
  }

  getLogs(id: string, tail = 200): Promise<string> {
    const row = this.getRow(id);
    if (!row.container_id) {
      throw new AppError(409, "Server has no container", "NO_CONTAINER");
    }
    return this.docker.getContainerLogs(row.container_id, { tail });
  }

  async importContainer(
    containerRef: string,
    opts: { name?: string; copyData?: boolean } = {},
  ): Promise<ServerView> {
    const inspect = await this.docker.inspectContainer(containerRef);
    if (inspect.Config?.Labels?.["bds-manager.managed"] === "true") {
      throw new AppError(
        409,
        "Container is already managed",
        "ALREADY_MANAGED",
      );
    }

    const env = Object.fromEntries(
      (inspect.Config?.Env ?? []).map((e) => {
        const eq = e.indexOf("=");
        return [e.slice(0, eq), e.slice(eq + 1)];
      }),
    );
    const version = env.VERSION ?? "LATEST";
    const memoryBytes = inspect.HostConfig?.Memory ?? 0;
    const memoryMb = memoryBytes > 0
      ? Math.round(memoryBytes / (1024 * 1024))
      : 2048;
    const displayName = opts.name ?? inspect.Name.replace(/^\//, "") ??
      "imported";

    const dataMount = (inspect.Mounts ?? []).find((m) =>
      m.Destination === "/data"
    );

    const baseSlug = slugify(displayName);
    const id = await this.ensureUniqueSlug(baseSlug);

    return this.withServerLock(id, async () => {
      const live = (await this.docker.listContainers(true)).filter(
        (c) => c.Id !== inspect.Id,
      );
      const udpBase = Number(this.getSettingValue("udp_range_base") ?? "20000");

      const requestedGamePort = env.SERVER_PORT
        ? Number(env.SERVER_PORT)
        : undefined;
      this.db.transaction(() => {
        const gamePort = allocateGamePort(this.db, live, {
          requestedPort:
            requestedGamePort && Number.isInteger(requestedGamePort)
              ? requestedGamePort
              : undefined,
        });
        const udpStart = allocateUdpBlock(this.db, live, { basePort: udpBase });
        const now = Date.now();
        const importedConfig: Record<string, unknown> = {};
        if (env.SERVER_PUBLIC_IP && isValidIpv4(env.SERVER_PUBLIC_IP)) {
          importedConfig.publicIp = env.SERVER_PUBLIC_IP;
        }
        this.db.raw.prepare(
          `INSERT INTO servers (id, name, container_id, version, memory_mb, game_port, udp_start, transport, healthcheck_json, container_config_json, created_at, updated_at)
           VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          displayName,
          version,
          memoryMb,
          gamePort,
          udpStart,
          "nethernet",
          JSON.stringify(DEFAULT_HEALTHCHECK),
          JSON.stringify(importedConfig),
          now,
          now,
        );
        return this.getRow(id);
      });

      await Deno.mkdir(this.serverDir(id), { recursive: true });
      if (opts.copyData !== false && dataMount?.Source) {
        try {
          await copyDirRecursive(dataMount.Source, this.serverDir(id));
        } catch {
          // host path not accessible from this process; start empty
        }
      }

      const inserted = this.getRow(id);
      await this.rewriteProperties(inserted);

      // preserve explicit raknet transport if present in imported properties
      const props = parseServerProperties(
        await readServerPropertiesFile(this.propertiesPath(id)),
      );
      if (props.transport === "raknet") {
        this.db.raw.prepare("UPDATE servers SET transport = ? WHERE id = ?")
          .run("raknet", id);
      }

      const wasRunning = inspect.State?.Running === true;
      if (wasRunning) await this.docker.stopContainer(inspect.Id);
      await this.docker.removeContainer(inspect.Id, true);

      const finalRow = this.getRow(id);
      const containerId = await this.createManagedContainer(finalRow);
      this.db.raw.prepare(
        "UPDATE servers SET container_id = ?, updated_at = ? WHERE id = ?",
      )
        .run(containerId, Date.now(), id);
      if (wasRunning) await this.docker.startContainer(containerId);

      this.hub.emit({ type: "server:updated", serverId: id });
      return this.toView(this.getRow(id));
    });
  }

  deleteServer(
    id: string,
    opts: { deleteData?: boolean } = {},
  ): Promise<void> {
    return this.withServerLock(id, async () => {
      const row = this.getRow(id);
      if (row.container_id) {
        if (await this.containerRunning(row.container_id)) {
          await this.docker.stopContainer(row.container_id).catch((err) => {
            if (!(err instanceof DockerApiError && err.statusCode === 404)) {
              throw err;
            }
          });
        }
        await this.docker.removeContainer(row.container_id, true).catch(
          (err) => {
            if (!(err instanceof DockerApiError && err.statusCode === 404)) {
              throw err;
            }
          },
        );
      }
      this.db.raw.prepare("DELETE FROM servers WHERE id = ?").run(id);
      if (opts.deleteData === true) {
        await Deno.remove(this.serverDir(id), { recursive: true }).catch(
          () => {},
        );
        await Deno.remove(path.join(this.config.dataDir, "backups", id), {
          recursive: true,
        }).catch(() => {});
      }
      this.hub.emit({ type: "server:updated", serverId: id });
    });
  }

  getSettings(): Record<string, string> {
    const rows = this.db.raw.prepare("SELECT key, value FROM settings")
      .all() as {
        key: string;
        value: string;
      }[];
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  private getSettingValue(key: string): string | undefined {
    const row = this.db.raw.prepare("SELECT value FROM settings WHERE key = ?")
      .get(key) as
        | { value: string }
        | undefined;
    return row?.value;
  }

  updateContainerConfig(
    id: string,
    patch: Partial<ContainerConfig>,
  ): Promise<ServerView> {
    return this.withServerLock(id, async () => {
      const row = this.getRow(id);
      const existing = parseContainerConfig(row.container_config_json);
      const merged: Record<string, unknown> = {
        ...existing,
        ...patch,
        env: patch.env !== undefined ? patch.env : existing.env,
      };
      const parsed = ContainerConfigSchema.safeParse(merged);
      if (!parsed.success) {
        throw new AppError(
          400,
          parsed.error.issues.map((i) => i.message).join("; "),
          "VALIDATION_ERROR",
        );
      }
      for (const key of Object.keys(parsed.data.env)) {
        if (RESERVED_ENV_KEYS.has(key)) {
          throw new AppError(
            400,
            `Environment variable ${key} is managed by the server manager and cannot be overridden`,
            "RESERVED_ENV_KEY",
          );
        }
      }
      this.db.raw.prepare(
        "UPDATE servers SET container_config_json = ?, updated_at = ? WHERE id = ?",
      ).run(JSON.stringify(parsed.data), Date.now(), id);
      return await this.recreateContainerUnlocked(id);
    });
  }

  async updateSettings(
    patch: Record<string, string>,
  ): Promise<Record<string, string>> {
    if (
      patch.public_ip !== undefined && patch.public_ip !== "" &&
      !isValidIpv4(patch.public_ip)
    ) {
      throw new AppError(
        400,
        `Invalid public_ip: ${patch.public_ip}`,
        "INVALID_PUBLIC_IP",
      );
    }
    if (patch.udp_range_base !== undefined) {
      const base = Number(patch.udp_range_base);
      if (!Number.isInteger(base) || base < 1024 || base > 65520) {
        throw new AppError(
          400,
          "udp_range_base must be an integer between 1024 and 65520",
          "INVALID_UDP_RANGE_BASE",
        );
      }
    }
    if (patch.wg_home_ip !== undefined && !isValidIpv4(patch.wg_home_ip)) {
      throw new AppError(
        400,
        `Invalid wg_home_ip: ${patch.wg_home_ip}`,
        "INVALID_WG_HOME_IP",
      );
    }
    const before = this.getSettingValue("public_ip") ?? "";
    const upsert = this.db.raw.prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
    this.db.transaction(() => {
      for (const [key, value] of Object.entries(patch)) upsert.run(key, value);
    });

    const after = this.getSettingValue("public_ip") ?? "";
    if (patch.public_ip !== undefined && before !== after) {
      const rows = this.db.raw.prepare("SELECT * FROM servers")
        .all() as unknown as ServerRow[];
      for (const row of rows) {
        if (parseContainerConfig(row.container_config_json).publicIp === "") {
          // inherits the global ip — recreate so BOTH server.properties and
          // the container's SERVER_PUBLIC_IP env var pick up the change
          // (recreateContainer preserves running/stopped state)
          await this.recreateContainer(row.id);
        } else {
          await this.rewriteProperties(row);
          this.hub.emit({ type: "server:updated", serverId: row.id });
        }
      }
    }
    return this.getSettings();
  }

  getWireguard(): WireguardConfigs {
    const settings = this.getSettings();
    const rows = this.db.raw.prepare(
      "SELECT id, name, game_port, udp_start FROM servers",
    ).all() as {
      id: string;
      name: string;
      game_port: number;
      udp_start: number;
    }[];
    return generateWireguardConfigs(
      {
        public_ip: settings.public_ip ?? "",
        wg_public_iface: settings.wg_public_iface ?? "eth0",
        wg_interface: settings.wg_interface ?? "wg0",
        wg_home_ip: settings.wg_home_ip ?? "10.8.0.2",
      },
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        gamePort: r.game_port,
        udpStart: r.udp_start,
      })),
    );
  }
}
