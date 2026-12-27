import path from "node:path";
import { AppError } from "../errors.ts";
import { resolveSafePath } from "../files/sandbox.ts";
import { unzipSafe } from "../files/archive.ts";

export function parseJsonc<T = unknown>(text: string): T {
  let src = text;
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);

  // pass 1: strip comments outside string literals
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }

  // pass 2: strip trailing commas outside string literals
  let out2 = "";
  inString = false;
  escaped = false;
  i = 0;
  while (i < out.length) {
    const ch = out[i];
    if (inString) {
      out2 += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out2 += ch;
      i++;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") {
        i++; // drop the comma
        continue;
      }
    }
    out2 += ch;
    i++;
  }

  return JSON.parse(out2) as T;
}

export interface PackManifest {
  header: {
    uuid: string;
    name: string;
    description?: string;
    version?: number[];
  };
  modules?: { type?: string }[];
  dependencies?: { uuid?: string }[];
}

export interface PackRef {
  uuid: string;
  version: number[];
  folderName: string;
  name: string;
  description: string;
}

export interface AddonView {
  id: string;
  name: string;
  description: string;
  type: "BP" | "RP" | "BP+RP";
  enabled: boolean;
  bp?: PackRef;
  rp?: PackRef;
}

export function classifyPack(manifest: PackManifest): "BP" | "RP" {
  for (const module of manifest.modules ?? []) {
    const t = module.type?.toLowerCase();
    if (t === "data" || t === "script" || t === "javascript") return "BP";
    if (t === "resources") return "RP";
  }
  throw new AppError(
    400,
    "Pack manifest has no recognized module type",
    "INVALID_ADDON",
  );
}

function normalizeName(name: string): string {
  return name
    .replace(/[ _](BP|RP)\s*$/i, "")
    .trim()
    .toLowerCase();
}

interface WorldPackEntry {
  pack_id: string;
  version?: number[];
}

async function readWorldPacks(filePath: string): Promise<WorldPackEntry[]> {
  try {
    const parsed = JSON.parse(await Deno.readTextFile(filePath));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeWorldPacks(
  filePath: string,
  entries: WorldPackEntry[],
): Promise<void> {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  await Deno.writeTextFile(tmp, JSON.stringify(entries, null, 2));
  await Deno.rename(tmp, filePath);
}

async function scanPacks(
  packsDir: string,
): Promise<(PackRef & { manifest: PackManifest })[]> {
  const packs: (PackRef & { manifest: PackManifest })[] = [];
  const entries: Deno.DirEntry[] = [];
  try {
    for await (const entry of Deno.readDir(packsDir)) entries.push(entry);
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!entry.isDirectory) continue;
    const manifestPath = path.join(packsDir, entry.name, "manifest.json");
    try {
      const manifest = parseJsonc<PackManifest>(
        await Deno.readTextFile(manifestPath),
      );
      if (!manifest?.header?.uuid) continue;
      packs.push({
        uuid: manifest.header.uuid,
        version: manifest.header.version ?? [1, 0, 0],
        folderName: entry.name,
        name: manifest.header.name ?? entry.name,
        description: manifest.header.description ?? "",
        manifest,
      });
    } catch {
      // corrupt or non-pack directory — skip
    }
  }
  return packs;
}

interface DiscoveredPacks {
  bp: (PackRef & { manifest: PackManifest })[];
  rp: (PackRef & { manifest: PackManifest })[];
  bpEnabled: Set<string>;
  rpEnabled: Set<string>;
}

async function discover(
  serverDir: string,
  activeWorld: string,
): Promise<DiscoveredPacks> {
  const bp = await scanPacks(path.join(serverDir, "behavior_packs"));
  const rp = await scanPacks(path.join(serverDir, "resource_packs"));
  const worldDir = await resolveSafePath(
    serverDir,
    path.posix.join("worlds", activeWorld),
  );
  const bpFile = await readWorldPacks(
    path.join(worldDir, "world_behavior_packs.json"),
  );
  const rpFile = await readWorldPacks(
    path.join(worldDir, "world_resource_packs.json"),
  );
  return {
    bp,
    rp,
    bpEnabled: new Set(bpFile.map((e) => e.pack_id)),
    rpEnabled: new Set(rpFile.map((e) => e.pack_id)),
  };
}

export async function listAddons(
  serverDir: string,
  activeWorld: string,
): Promise<AddonView[]> {
  const { bp, rp, bpEnabled, rpEnabled } = await discover(
    serverDir,
    activeWorld,
  );

  const usedRp = new Set<string>();
  const addons: AddonView[] = [];

  const findLinkedRp = (pack: PackRef & { manifest: PackManifest }) => {
    const deps = (pack.manifest.dependencies ?? [])
      .map((d) => d.uuid?.toLowerCase())
      .filter(Boolean);
    return rp.find((candidate) =>
      !usedRp.has(candidate.uuid) && deps.includes(candidate.uuid.toLowerCase())
    );
  };

  // pass 1: dependency-linked pairs
  for (const pack of bp) {
    const linked = findLinkedRp(pack);
    if (linked) usedRp.add(linked.uuid);
    (pack as { linked?: PackRef }).linked = linked;
  }
  // also RP -> BP linkage
  for (const rpPack of rp) {
    if (usedRp.has(rpPack.uuid)) continue;
    const deps = (rpPack.manifest.dependencies ?? [])
      .map((d) => d.uuid?.toLowerCase())
      .filter(Boolean);
    const linkedBp = bp.find((candidate) =>
      !(candidate as { linked?: PackRef }).linked &&
      deps.includes(candidate.uuid.toLowerCase())
    );
    if (linkedBp) {
      (linkedBp as { linked?: PackRef }).linked = rpPack;
      usedRp.add(rpPack.uuid);
    }
  }

  // pass 2: name-heuristic pairing for unlinked packs
  for (const pack of bp) {
    if ((pack as { linked?: PackRef }).linked) continue;
    const normalized = normalizeName(pack.name);
    const match = rp.find(
      (candidate) =>
        !usedRp.has(candidate.uuid) &&
        normalizeName(candidate.name) === normalized,
    );
    if (match) {
      (pack as { linked?: PackRef }).linked = match;
      usedRp.add(match.uuid);
    }
  }

  const strip = (p: PackRef & { manifest: PackManifest }): PackRef => ({
    uuid: p.uuid,
    version: p.version,
    folderName: p.folderName,
    name: p.name,
    description: p.description,
  });

  for (const pack of bp) {
    const linked = (pack as { linked?: PackRef }).linked;
    const bpOn = bpEnabled.has(pack.uuid);
    const rpOn = linked ? rpEnabled.has(linked.uuid) : true;
    addons.push({
      id: pack.uuid,
      name: pack.name,
      description: pack.description,
      type: linked ? "BP+RP" : "BP",
      enabled: bpOn && rpOn,
      bp: strip(pack),
      ...(linked
        ? { rp: { ...strip(linked as PackRef & { manifest: PackManifest }) } }
        : {}),
    });
  }
  for (const rpPack of rp) {
    if (usedRp.has(rpPack.uuid)) continue;
    addons.push({
      id: rpPack.uuid,
      name: rpPack.name,
      description: rpPack.description,
      type: "RP",
      enabled: rpEnabled.has(rpPack.uuid),
      rp: strip(rpPack),
    });
  }

  addons.sort((a, b) => a.name.localeCompare(b.name));
  return addons;
}

function findAddon(
  addons: AddonView[],
  addonId: string,
): AddonView | undefined {
  return addons.find(
    (a) => a.id === addonId || a.bp?.uuid === addonId || a.rp?.uuid === addonId,
  );
}

export async function toggleAddon(
  serverDir: string,
  activeWorld: string,
  addonId: string,
  desiredEnabled?: boolean,
): Promise<AddonView> {
  const addons = await listAddons(serverDir, activeWorld);
  const addon = findAddon(addons, addonId);
  if (!addon) {
    throw new AppError(404, `Addon not found: ${addonId}`, "NOT_FOUND");
  }

  const nextEnabled = desiredEnabled ?? !addon.enabled;
  const worldDir = await resolveSafePath(
    serverDir,
    path.posix.join("worlds", activeWorld),
  );
  await Deno.mkdir(worldDir, { recursive: true });

  const update = async (kind: "behavior" | "resource", pack: PackRef) => {
    const filePath = path.join(worldDir, `world_${kind}_packs.json`);
    const entries = await readWorldPacks(filePath);
    const idx = entries.findIndex((e) => e.pack_id === pack.uuid);
    if (nextEnabled && idx === -1) {
      entries.push({ pack_id: pack.uuid, version: pack.version });
    } else if (!nextEnabled && idx !== -1) {
      entries.splice(idx, 1);
    } else {
      return; // no change needed — but still rewrite? no, skip
    }
    await writeWorldPacks(filePath, entries);
  };

  if (addon.bp) await update("behavior", addon.bp);
  if (addon.rp) await update("resource", addon.rp);

  const refreshed = await listAddons(serverDir, activeWorld);
  const updated = findAddon(refreshed, addonId);
  return updated ?? { ...addon, enabled: nextEnabled };
}

export async function deleteAddon(
  serverDir: string,
  activeWorld: string,
  addonId: string,
): Promise<void> {
  const addons = await listAddons(serverDir, activeWorld);
  const addon = findAddon(addons, addonId);
  if (!addon) {
    throw new AppError(404, `Addon not found: ${addonId}`, "NOT_FOUND");
  }

  const removedUuids: { kind: "behavior" | "resource"; uuid: string }[] = [];
  if (addon.bp) {
    const abs = await resolveSafePath(
      path.join(serverDir, "behavior_packs"),
      addon.bp.folderName,
    );
    await Deno.remove(abs, { recursive: true }).catch(() => {});
    removedUuids.push({ kind: "behavior", uuid: addon.bp.uuid });
  }
  if (addon.rp) {
    const abs = await resolveSafePath(
      path.join(serverDir, "resource_packs"),
      addon.rp.folderName,
    );
    await Deno.remove(abs, { recursive: true }).catch(() => {});
    removedUuids.push({ kind: "resource", uuid: addon.rp.uuid });
  }

  const worldDir = await resolveSafePath(
    serverDir,
    path.posix.join("worlds", activeWorld),
  );
  for (const { kind, uuid } of removedUuids) {
    const filePath = path.join(worldDir, `world_${kind}_packs.json`);
    const entries = await readWorldPacks(filePath);
    const filtered = entries.filter((e) => e.pack_id !== uuid);
    if (filtered.length !== entries.length) {
      await Deno.mkdir(worldDir, { recursive: true });
      await writeWorldPacks(filePath, filtered);
    }
  }
}

async function moveDirSafe(src: string, dest: string): Promise<void> {
  try {
    await Deno.rename(src, dest);
  } catch (err) {
    if (err instanceof Error && err.message.includes("cross-device")) {
      await copyDir(src, dest);
      await Deno.remove(src, { recursive: true });
      return;
    }
    throw err;
  }
}

async function copyDir(src: string, dest: string): Promise<void> {
  await Deno.mkdir(dest, { recursive: true });
  for await (const entry of Deno.readDir(src)) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory) await copyDir(s, d);
    else if (entry.isFile) await Deno.copyFile(s, d);
  }
}

function sanitizeFolderName(name: string): string {
  const cleaned = name.replace(/[^\w.\- ]/g, "_").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "pack";
  return cleaned;
}

async function dedupeFolder(baseDir: string, wanted: string): Promise<string> {
  let candidate = wanted;
  let n = 2;
  for (;;) {
    try {
      await Deno.lstat(path.join(baseDir, candidate));
      candidate = `${wanted}-${n++}`;
    } catch {
      return candidate;
    }
  }
}

async function findWorldRoot(stagingDir: string): Promise<string | null> {
  const isWorldRoot = async (dir: string): Promise<boolean> => {
    for (const marker of ["level.dat", "levelname.txt", "db"]) {
      try {
        await Deno.lstat(path.join(dir, marker));
        return true;
      } catch {
        // keep looking
      }
    }
    return false;
  };
  if (await isWorldRoot(stagingDir)) return stagingDir;
  for await (const entry of Deno.readDir(stagingDir)) {
    if (
      entry.isDirectory && await isWorldRoot(path.join(stagingDir, entry.name))
    ) {
      return path.join(stagingDir, entry.name);
    }
  }
  return null;
}

async function extractNestedArchives(dir: string): Promise<void> {
  const nested: string[] = [];
  const walk = async (d: string) => {
    for await (const entry of Deno.readDir(d)) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory) await walk(p);
      else if (/\.(mcpack|zip)$/i.test(entry.name)) nested.push(p);
    }
  };
  await walk(dir);
  for (const archivePath of nested) {
    const target = `${archivePath}.extracted`;
    await Deno.mkdir(target, { recursive: true });
    try {
      await unzipSafe(archivePath, target);
    } catch {
      // not a valid zip — ignore nested extraction failure
      await Deno.remove(target, { recursive: true }).catch(() => {});
    }
  }
}

async function discoverPackDirs(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (d: string) => {
    let hasManifest = false;
    try {
      await Deno.lstat(path.join(d, "manifest.json"));
      hasManifest = true;
    } catch {
      // no manifest
    }
    if (hasManifest) {
      found.push(d);
      return; // don't descend into matched pack dirs
    }
    for await (const entry of Deno.readDir(d)) {
      if (entry.isDirectory) await walk(path.join(d, entry.name));
    }
  };
  await walk(dir);
  return found;
}

export type InstallResult =
  | { kind: "world"; worldName: string }
  | {
    kind: "addon";
    installed: {
      type: "BP" | "RP";
      uuid: string;
      name: string;
      folderName: string;
    }[];
  };

export async function installUploadedArchive(
  serverDir: string,
  tmpDir: string,
  archivePath: string,
  originalFileName: string,
): Promise<InstallResult> {
  const ext = originalFileName.toLowerCase().match(
    /\.(mcpack|mcaddon|mcworld|mctemplate|zip)$/,
  )?.[1];
  if (!ext) {
    throw new AppError(
      400,
      `Unsupported archive type: ${originalFileName}`,
      "INVALID_ADDON",
    );
  }

  const staging = path.join(tmpDir, `addon-${crypto.randomUUID()}`);
  await Deno.mkdir(staging, { recursive: true });
  try {
    await unzipSafe(archivePath, staging);

    if (ext === "mcworld" || ext === "mctemplate") {
      const worldRoot = await findWorldRoot(staging);
      if (!worldRoot) {
        throw new AppError(
          400,
          "Archive does not contain a valid world",
          "INVALID_WORLD",
        );
      }
      let baseName = "";
      try {
        baseName =
          (await Deno.readTextFile(path.join(worldRoot, "levelname.txt")))
            .trim();
      } catch {
        // no levelname
      }
      if (!baseName) {
        baseName = originalFileName.replace(/\.(mcworld|mctemplate)$/i, "");
      }
      const safeName = sanitizeFolderName(baseName);
      const worldsDir = path.join(serverDir, "worlds");
      await Deno.mkdir(worldsDir, { recursive: true });
      const folderName = await dedupeFolder(worldsDir, safeName);
      await moveDirSafe(worldRoot, path.join(worldsDir, folderName));
      return { kind: "world", worldName: folderName };
    }

    // .mcpack / .mcaddon / .zip
    await extractNestedArchives(staging);
    const packDirs = await discoverPackDirs(staging);
    if (packDirs.length === 0) {
      throw new AppError(
        400,
        "Archive contains no packs (no manifest.json found)",
        "INVALID_ADDON",
      );
    }

    const installed: {
      type: "BP" | "RP";
      uuid: string;
      name: string;
      folderName: string;
    }[] = [];
    for (const packDir of packDirs) {
      let manifest: PackManifest;
      try {
        manifest = parseJsonc<PackManifest>(
          await Deno.readTextFile(path.join(packDir, "manifest.json")),
        );
      } catch {
        throw new AppError(
          400,
          `Invalid manifest.json in ${path.basename(packDir)}`,
          "INVALID_ADDON",
        );
      }
      if (!manifest?.header?.uuid) {
        throw new AppError(
          400,
          "Manifest missing header.uuid",
          "INVALID_ADDON",
        );
      }
      const type = classifyPack(manifest);
      const targetBase = path.join(
        serverDir,
        type === "BP" ? "behavior_packs" : "resource_packs",
      );
      await Deno.mkdir(targetBase, { recursive: true });

      // replace existing pack with the same uuid
      let replacedFolder: string | null = null;
      for (const existing of await scanPacks(targetBase)) {
        if (
          existing.uuid.toLowerCase() === manifest.header.uuid.toLowerCase()
        ) {
          await Deno.remove(path.join(targetBase, existing.folderName), {
            recursive: true,
          }).catch(() => {});
          replacedFolder = existing.folderName;
        }
      }

      const wanted = replacedFolder ??
        sanitizeFolderName(manifest.header.name || manifest.header.uuid);
      const folderName = replacedFolder ??
        await dedupeFolder(targetBase, wanted);
      await moveDirSafe(packDir, path.join(targetBase, folderName));
      installed.push({
        type,
        uuid: manifest.header.uuid,
        name: manifest.header.name ?? folderName,
        folderName,
      });
    }
    return { kind: "addon", installed };
  } finally {
    await Deno.remove(staging, { recursive: true }).catch(() => {});
  }
}

export interface InspectedPack {
  type: "BP" | "RP";
  uuid: string;
  version: number[];
  name: string;
  description: string;
}

export type InspectResult =
  | { kind: "world"; name: string; description: "" }
  | {
    kind: "addon";
    name: string;
    description: string;
    packType: "BP" | "RP" | "BP+RP";
    packs: InspectedPack[];
  };

export async function inspectArchive(
  tmpDir: string,
  archivePath: string,
  originalFileName: string,
): Promise<InspectResult> {
  const ext = originalFileName.toLowerCase().match(
    /\.(mcpack|mcaddon|mcworld|mctemplate|zip)$/,
  )?.[1];
  if (!ext) {
    throw new AppError(
      400,
      `Unsupported archive type: ${originalFileName}`,
      "INVALID_ADDON",
    );
  }

  const staging = path.join(tmpDir, `inspect-${crypto.randomUUID()}`);
  await Deno.mkdir(staging, { recursive: true });
  try {
    await unzipSafe(archivePath, staging);

    if (ext === "mcworld" || ext === "mctemplate") {
      const worldRoot = await findWorldRoot(staging);
      if (!worldRoot) {
        throw new AppError(
          400,
          "Archive does not contain a valid world",
          "INVALID_WORLD",
        );
      }
      let name = "";
      try {
        name = (await Deno.readTextFile(path.join(worldRoot, "levelname.txt")))
          .trim();
      } catch {
        // no levelname
      }
      if (!name) {
        name = originalFileName.replace(/\.(mcworld|mctemplate)$/i, "");
      }
      return { kind: "world", name, description: "" };
    }

    await extractNestedArchives(staging);
    const packDirs = await discoverPackDirs(staging);
    if (packDirs.length === 0) {
      throw new AppError(
        400,
        "Archive contains no packs (no manifest.json found)",
        "INVALID_ADDON",
      );
    }

    const packs: InspectedPack[] = [];
    for (const packDir of packDirs) {
      let manifest: PackManifest;
      try {
        manifest = parseJsonc<PackManifest>(
          await Deno.readTextFile(path.join(packDir, "manifest.json")),
        );
      } catch {
        throw new AppError(
          400,
          `Invalid manifest.json in ${path.basename(packDir)}`,
          "INVALID_ADDON",
        );
      }
      if (!manifest?.header?.uuid) {
        throw new AppError(
          400,
          "Manifest missing header.uuid",
          "INVALID_ADDON",
        );
      }
      packs.push({
        type: classifyPack(manifest),
        uuid: manifest.header.uuid,
        version: manifest.header.version ?? [1, 0, 0],
        name: manifest.header.name ?? path.basename(packDir),
        description: manifest.header.description ?? "",
      });
    }

    const hasBp = packs.some((p) => p.type === "BP");
    const hasRp = packs.some((p) => p.type === "RP");
    const packType = hasBp && hasRp ? "BP+RP" : hasBp ? "BP" : "RP";
    const first = packs[0];
    return {
      kind: "addon",
      name: first.name,
      description: first.description,
      packType,
      packs,
    };
  } finally {
    await Deno.remove(staging, { recursive: true }).catch(() => {});
  }
}

export async function setPacksEnabled(
  serverDir: string,
  activeWorld: string,
  packs: { type: "BP" | "RP"; uuid: string; version: number[] }[],
  enabled: boolean,
): Promise<void> {
  const worldDir = await resolveSafePath(
    serverDir,
    path.posix.join("worlds", activeWorld),
  );
  await Deno.mkdir(worldDir, { recursive: true });

  for (const pack of packs) {
    const kind = pack.type === "BP" ? "behavior" : "resource";
    const filePath = path.join(worldDir, `world_${kind}_packs.json`);
    const entries = await readWorldPacks(filePath);
    const idx = entries.findIndex((e) => e.pack_id === pack.uuid);
    if (enabled && idx === -1) {
      entries.push({ pack_id: pack.uuid, version: pack.version });
      await writeWorldPacks(filePath, entries);
    } else if (!enabled && idx !== -1) {
      entries.splice(idx, 1);
      await writeWorldPacks(filePath, entries);
    }
  }
}

export async function removePacksByUuid(
  serverDir: string,
  activeWorld: string,
  packs: { type: "BP" | "RP"; uuid: string }[],
): Promise<number> {
  let removed = 0;
  const wanted = new Map<string, "BP" | "RP">();
  for (const pack of packs) wanted.set(pack.uuid.toLowerCase(), pack.type);

  const worldDir = await resolveSafePath(
    serverDir,
    path.posix.join("worlds", activeWorld),
  );

  for (const type of ["BP", "RP"] as const) {
    const packsDir = path.join(
      serverDir,
      type === "BP" ? "behavior_packs" : "resource_packs",
    );
    const kind = type === "BP" ? "behavior" : "resource";
    const prunedUuids: string[] = [];
    for (const existing of await scanPacks(packsDir)) {
      if (!wanted.has(existing.uuid.toLowerCase())) continue;
      if (wanted.get(existing.uuid.toLowerCase()) !== type) continue;
      await Deno.remove(path.join(packsDir, existing.folderName), {
        recursive: true,
      }).catch(() => {});
      prunedUuids.push(existing.uuid);
      removed++;
    }
    if (prunedUuids.length > 0) {
      const filePath = path.join(worldDir, `world_${kind}_packs.json`);
      const entries = await readWorldPacks(filePath);
      const pruneSet = new Set(prunedUuids);
      const filtered = entries.filter((e) => !pruneSet.has(e.pack_id));
      if (filtered.length !== entries.length) {
        await Deno.mkdir(worldDir, { recursive: true });
        await writeWorldPacks(filePath, filtered);
      }
    }
  }
  return removed;
}
