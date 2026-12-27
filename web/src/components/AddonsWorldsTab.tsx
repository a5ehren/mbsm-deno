import { useEffect, useRef, useState } from "preact/hooks";
import { api, unwrap, uploadWithProgress } from "../api.ts";
import { useToast } from "./Layout.tsx";
import { FieldLabel } from "./FieldTooltip.tsx";

interface PackRef {
  uuid: string;
  version: number[];
  name: string;
}

interface Addon {
  id: string;
  name: string;
  description: string;
  type: "BP" | "RP" | "BP+RP";
  enabled: boolean;
  bp?: PackRef;
  rp?: PackRef;
}

interface World {
  name: string;
  displayName: string;
  sizeBytes: number;
  active: boolean;
}

interface LibraryItem {
  id: string;
  kind: "addon" | "world";
  name: string;
}

function fmtSize(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const selectCls =
  "bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-gray-100 focus:outline-none focus:border-emerald-600";

export function AddonsWorldsTab(
  { serverId, serverStatus }: { serverId: string; serverStatus: string },
) {
  const [addons, setAddons] = useState<Addon[]>([]);
  const [activeWorld, setActiveWorld] = useState("");
  const [worlds, setWorlds] = useState<World[]>([]);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [restartNeeded, setRestartNeeded] = useState(false);
  const [libraryAddons, setLibraryAddons] = useState<LibraryItem[]>([]);
  const [libraryWorlds, setLibraryWorlds] = useState<LibraryItem[]>([]);
  const [selLibAddon, setSelLibAddon] = useState("");
  const [selLibWorld, setSelLibWorld] = useState("");
  const [confirmDeleteWorld, setConfirmDeleteWorld] = useState<string | null>(
    null,
  );
  const [confirmDeleteAddon, setConfirmDeleteAddon] = useState<string | null>(
    null,
  );
  const [confirmClearInactive, setConfirmClearInactive] = useState(false);
  const [deletingWorld, setDeletingWorld] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const refresh = async () => {
    try {
      const [aRes, wRes, lRes] = await Promise.all([
        api.api.servers[":id"].addons.$get({ param: { id: serverId } }),
        api.api.servers[":id"].worlds.$get({ param: { id: serverId } }),
        api.api.library.$get(),
      ]);
      const a = await unwrap<{ activeWorld: string; addons: Addon[] }>(aRes);
      const w = await unwrap<{ activeWorld: string; worlds: World[] }>(wRes);
      const l = await unwrap<{ items: LibraryItem[] }>(lRes);
      setAddons(a.addons);
      setActiveWorld(w.activeWorld);
      setWorlds(w.worlds);
      setLibraryAddons(l.items.filter((i) => i.kind === "addon"));
      setLibraryWorlds(l.items.filter((i) => i.kind === "world"));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refresh();
  }, [serverId]);

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setUploadPct(0);
    try {
      await uploadWithProgress(
        `/api/servers/${serverId}/addons/upload`,
        files,
        setUploadPct,
      );
      toast("Archive installed");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setUploadPct(null);
    }
  };

  const notePackChange = () => {
    if (serverStatus === "running") setRestartNeeded(true);
    refresh();
  };

  const toggle = async (addon: Addon) => {
    try {
      await unwrap(
        await api.api.servers[":id"].addons[":addonId"].toggle.$post({
          param: { id: serverId, addonId: addon.id },
        }),
      );
      notePackChange();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const toggleAll = async (enabled: boolean) => {
    try {
      for (const addon of addons) {
        if (addon.enabled !== enabled) {
          await unwrap(
            await api.api.servers[":id"].addons[":addonId"].toggle.$post({
              param: { id: serverId, addonId: addon.id },
              json: { enabled },
            } as never),
          );
        }
      }
      toast(enabled ? "All addons enabled" : "All addons disabled");
      notePackChange();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deleteAddon = async (addon: Addon) => {
    try {
      await unwrap(
        await api.api.servers[":id"].addons[":addonId"].$delete({
          param: { id: serverId, addonId: addon.id },
        }),
      );
      setConfirmDeleteAddon(null);
      toast(`Addon "${addon.name}" deleted`);
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deployLibrary = async (
    itemId: string,
    opts: { action?: string; activate?: boolean },
  ) => {
    try {
      const res = await api.api.library[":id"].deploy.$post({
        param: { id: itemId },
        json: {
          serverIds: [serverId],
          ...(opts.action ? { action: opts.action as "install_enable" } : {}),
          ...(opts.activate !== undefined ? { activate: opts.activate } : {}),
        },
      });
      const body = await unwrap<{
        results: { ok: boolean; error?: string; restarted?: boolean }[];
      }>(res);
      const r = body.results[0];
      if (!r?.ok) {
        toast(r?.error ?? "Deploy failed", "error");
      } else {
        toast(r.restarted ? "Deployed — server restarted" : "Deployed");
        notePackChange();
        refresh();
      }
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const restartServer = async () => {
    try {
      await unwrap(
        await api.api.servers[":id"].restart.$post({
          param: { id: serverId },
        }),
      );
      setRestartNeeded(false);
      toast("Server restarting");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const enableWorld = async (w: World) => {
    const warning = serverStatus === "running"
      ? "\n\nThe server is running and will restart automatically."
      : "";
    if (!confirm(`Switch active world to ${w.displayName}?${warning}`)) return;
    try {
      await unwrap(
        await api.api.servers[":id"].worlds[":name"].enable.$post({
          param: { id: serverId, name: w.name },
        }),
      );
      toast(`Active world: ${w.displayName}`);
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const saveToLibrary = async (w: World) => {
    try {
      const res = await api.api.servers[":id"].worlds[":name"][
        "save-to-library"
      ].$post({
        param: { id: serverId, name: w.name },
      });
      await unwrap(res);
      toast(`${w.displayName} saved to the library`);
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deleteWorld = async (w: World, force = false) => {
    setDeletingWorld(w.name);
    try {
      const res = await api.api.servers[":id"].worlds[":name"].$delete({
        param: { id: serverId, name: w.name },
        query: force ? { force: "true" } : {},
      });
      const body = await unwrap<{ restarted?: boolean }>(res);
      if (force) {
        toast(
          `Active world deleted${
            body.restarted ? " — server restarted with a fresh world" : ""
          }`,
        );
      } else {
        toast(`World "${w.displayName}" deleted`);
      }
      setConfirmDeleteWorld(null);
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setDeletingWorld(null);
    }
  };

  const removeInactiveWorlds = async () => {
    const inactive = worlds.filter((w) => !w.active);
    let removed = 0;
    for (const w of inactive) {
      try {
        await unwrap(
          await api.api.servers[":id"].worlds[":name"].$delete({
            param: { id: serverId, name: w.name },
            query: {},
          }),
        );
        removed++;
      } catch (err) {
        toast((err as Error).message, "error");
      }
    }
    toast(`Removed ${removed} inactive world(s)`);
    setConfirmClearInactive(false);
    refresh();
  };

  return (
    <div class="flex flex-col gap-4">
      {/* DROPZONE */}
      <div
        class={`border-2 border-dashed rounded-lg px-4 py-5 text-center text-sm transition-colors cursor-pointer ${
          dragOver
            ? "border-emerald-500 bg-emerald-900/10 text-emerald-200"
            : "border-gray-700 bg-gray-900/50 text-gray-400 hover:border-gray-500"
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          upload([...(e.dataTransfer?.files ?? [])]);
        }}
        onClick={() => fileInput.current?.click()}
      >
        Drop .mcaddon/.mcpack/.mcworld/.zip here — or click to upload
        {uploadPct !== null && (
          <div class="h-1.5 bg-gray-800 rounded overflow-hidden max-w-md mx-auto mt-2">
            <div
              class="h-full bg-emerald-500 transition-all"
              style={{ width: `${uploadPct}%` }}
            />
          </div>
        )}
        <input
          ref={fileInput}
          type="file"
          multiple
          class="hidden"
          accept=".mcaddon,.mcpack,.mcworld,.mctemplate,.zip"
          onChange={(e) => {
            upload(Array.from((e.target as HTMLInputElement).files ?? []));
            (e.target as HTMLInputElement).value = "";
          }}
        />
      </div>

      {/* RESTART REMINDER */}
      {restartNeeded && serverStatus === "running" && (
        <div class="flex items-center gap-3 text-xs bg-yellow-900/30 border border-yellow-800 text-yellow-200 rounded px-3 py-2">
          <span class="flex-1">
            Pack changes only apply after a restart on a running server.
          </span>
          <button
            type="button"
            class="bg-yellow-700 hover:bg-yellow-600 rounded px-2 py-1"
            onClick={restartServer}
          >
            Restart Server
          </button>
          <button
            type="button"
            class="text-yellow-400 hover:text-yellow-200"
            onClick={() => setRestartNeeded(false)}
          >
            ✕
          </button>
        </div>
      )}

      <div class="grid gap-6 lg:grid-cols-2">
        {/* ADDONS */}
        <div>
          <div class="flex items-center justify-between mb-2">
            <h3 class="font-semibold">
              Addons{" "}
              <span class="text-xs text-gray-500">(world: {activeWorld})</span>
            </h3>
            {addons.length > 0 && (
              <div class="flex gap-1.5">
                <button
                  type="button"
                  class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                  onClick={() => toggleAll(true)}
                >
                  Enable All
                </button>
                <button
                  type="button"
                  class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                  onClick={() => toggleAll(false)}
                >
                  Disable All
                </button>
              </div>
            )}
          </div>

          {libraryAddons.length > 0 && (
            <div class="flex items-center gap-1.5 mb-3">
              <select
                class={`${selectCls} flex-1`}
                value={selLibAddon}
                onChange={(e) =>
                  setSelLibAddon((e.target as HTMLSelectElement).value)}
              >
                <option value="">Install from Library…</option>
                {libraryAddons.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
              <button
                type="button"
                class="text-xs bg-emerald-700 hover:bg-emerald-600 disabled:bg-gray-700 rounded px-2 py-1 whitespace-nowrap"
                disabled={!selLibAddon}
                onClick={() => {
                  deployLibrary(selLibAddon, { action: "install_enable" });
                  setSelLibAddon("");
                }}
              >
                Install & Enable
              </button>
            </div>
          )}

          <div class="flex flex-col gap-2">
            {addons.map((a) => (
              <div
                key={a.id}
                class="bg-gray-900 border border-gray-800 rounded p-3 flex items-center gap-3"
              >
                <span
                  class={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                    a.type === "BP+RP"
                      ? "bg-purple-900 text-purple-300"
                      : a.type === "BP"
                      ? "bg-blue-900 text-blue-300"
                      : "bg-orange-900 text-orange-300"
                  }`}
                >
                  {a.type}
                </span>
                <div class="flex-1 min-w-0">
                  <div class="text-sm font-medium truncate flex items-center gap-2">
                    {a.name}
                    {a.bp && (
                      <span class="text-[10px] text-gray-500 font-mono">
                        v{a.bp.version.join(".")}
                      </span>
                    )}
                    <span
                      class={`text-[10px] px-1.5 py-0.5 rounded ${
                        a.enabled
                          ? "bg-emerald-900 text-emerald-300"
                          : "bg-gray-800 text-gray-400"
                      }`}
                    >
                      {a.enabled ? "Enabled" : "Disabled"}
                    </span>
                  </div>
                  {a.description && (
                    <div class="text-xs text-gray-500 truncate">
                      {a.description}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  class={`w-10 h-5 rounded-full relative transition-colors ${
                    a.enabled ? "bg-emerald-600" : "bg-gray-700"
                  }`}
                  onClick={() => toggle(a)}
                  title={a.enabled
                    ? "Enabled — click to disable"
                    : "Disabled — click to enable"}
                >
                  <span
                    class={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${
                      a.enabled ? "left-5" : "left-0.5"
                    }`}
                  />
                </button>
                {confirmDeleteAddon === a.id
                  ? (
                    <span class="flex items-center gap-1">
                      <span class="text-[10px] text-red-300">
                        Delete addon?
                      </span>
                      <button
                        type="button"
                        class="text-[10px] bg-red-700 hover:bg-red-600 rounded px-1.5 py-0.5"
                        onClick={() => deleteAddon(a)}
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                        onClick={() => setConfirmDeleteAddon(null)}
                      >
                        Cancel
                      </button>
                    </span>
                  )
                  : (
                    <button
                      type="button"
                      class="text-xs bg-red-800 hover:bg-red-700 rounded px-2 py-0.5"
                      onClick={() => setConfirmDeleteAddon(a.id)}
                    >
                      Delete
                    </button>
                  )}
              </div>
            ))}
            {addons.length === 0 && (
              <div class="text-xs text-gray-600 py-4 text-center">
                No addons installed
              </div>
            )}
          </div>
        </div>

        {/* WORLDS */}
        <div>
          <div class="flex items-center justify-between mb-2">
            <h3 class="font-semibold">Worlds</h3>
            {worlds.filter((w) => !w.active).length >= 2 && (
              confirmClearInactive
                ? (
                  <span class="flex items-center gap-1.5">
                    <button
                      type="button"
                      class="text-[10px] bg-red-700 hover:bg-red-600 rounded px-1.5 py-0.5"
                      onClick={removeInactiveWorlds}
                    >
                      Confirm remove all inactive
                    </button>
                    <button
                      type="button"
                      class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                      onClick={() => setConfirmClearInactive(false)}
                    >
                      Cancel
                    </button>
                  </span>
                )
                : (
                  <button
                    type="button"
                    class="text-[10px] bg-red-900/80 hover:bg-red-700 text-red-100 rounded px-2 py-0.5"
                    onClick={() => setConfirmClearInactive(true)}
                  >
                    Remove {worlds.filter((w) => !w.active).length} inactive
                  </button>
                )
            )}
          </div>

          {libraryWorlds.length > 0 && (
            <div class="flex items-center gap-1.5 mb-3">
              <select
                class={`${selectCls} flex-1`}
                value={selLibWorld}
                onChange={(e) =>
                  setSelLibWorld((e.target as HTMLSelectElement).value)}
              >
                <option value="">Install World from Library…</option>
                {libraryWorlds.map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </select>
              <button
                type="button"
                class="text-xs bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 rounded px-2 py-1 whitespace-nowrap"
                disabled={!selLibWorld}
                onClick={() => {
                  deployLibrary(selLibWorld, { activate: false });
                  setSelLibWorld("");
                }}
              >
                Install
              </button>
              <button
                type="button"
                class="text-xs bg-emerald-700 hover:bg-emerald-600 disabled:bg-gray-700 rounded px-2 py-1 whitespace-nowrap"
                disabled={!selLibWorld}
                title="Install and switch the active world immediately — restarts a running server"
                onClick={() => {
                  deployLibrary(selLibWorld, { activate: true });
                  setSelLibWorld("");
                }}
              >
                Install & Switch
              </button>
            </div>
          )}

          <div class="flex flex-col gap-2">
            {worlds.map((w) => (
              <div
                key={w.name}
                class="bg-gray-900 border border-gray-800 rounded p-3 flex flex-col gap-2"
              >
                <div class="flex items-center gap-3">
                  <div class="flex-1 min-w-0">
                    <div class="text-sm font-medium flex items-center gap-2">
                      {w.displayName}
                      {w.active && (
                        <span class="text-[10px] bg-emerald-900 text-emerald-300 px-1.5 py-0.5 rounded">
                          active
                        </span>
                      )}
                    </div>
                    <div class="text-xs text-gray-500">
                      {w.name} · {fmtSize(w.sizeBytes)}
                    </div>
                  </div>
                  {!w.active && (
                    <button
                      type="button"
                      class="text-[10px] bg-emerald-800 hover:bg-emerald-700 rounded px-1.5 py-0.5"
                      onClick={() => enableWorld(w)}
                    >
                      Switch{serverStatus === "running" ? " (restarts)" : ""}
                    </button>
                  )}
                  <a
                    href={`/api/servers/${serverId}/worlds/${
                      encodeURIComponent(w.name)
                    }/download`}
                    class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                    title="Download as .mcworld"
                  >
                    DL
                  </a>
                  <button
                    type="button"
                    class="text-[10px] bg-blue-800 hover:bg-blue-700 rounded px-1.5 py-0.5"
                    title="Save a copy of this world into the global library"
                    onClick={() => saveToLibrary(w)}
                  >
                    <FieldLabel
                      asSpan
                      label="Save to Library"
                      hint="Zips this world into a reusable .mcworld in the global Packs & Worlds library, so you can deploy it to other servers or use it as a starting world for new servers."
                    />
                  </button>
                  <button
                    type="button"
                    class="text-xs bg-red-800 hover:bg-red-700 rounded px-2 py-0.5"
                    title={w.active
                      ? "Delete & reset the active world"
                      : "Delete world"}
                    onClick={() =>
                      setConfirmDeleteWorld(
                        confirmDeleteWorld === w.name ? null : w.name,
                      )}
                  >
                    Delete
                  </button>
                </div>
                {confirmDeleteWorld === w.name && (
                  w.active
                    ? (
                      <div class="flex flex-col gap-1.5 bg-red-950/40 border border-red-900 rounded px-2.5 py-2">
                        <span class="text-xs text-red-200">
                          This is the active world. Removing it will stop the
                          server (if running), delete worlds/{w.name}, and
                          generate a fresh world on next start.
                        </span>
                        <div class="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            class="text-[10px] bg-blue-800 hover:bg-blue-700 rounded px-1.5 py-0.5"
                            onClick={() => saveToLibrary(w)}
                          >
                            Save to Library first
                          </button>
                          <button
                            type="button"
                            class="text-[10px] bg-red-700 hover:bg-red-600 rounded px-1.5 py-0.5 disabled:opacity-50"
                            disabled={deletingWorld === w.name}
                            onClick={() => deleteWorld(w, true)}
                          >
                            {deletingWorld === w.name
                              ? "Deleting…"
                              : "Delete & Reset World"}
                          </button>
                          <button
                            type="button"
                            class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                            onClick={() => setConfirmDeleteWorld(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )
                    : (
                      <div class="flex items-center gap-1.5 bg-gray-800/60 border border-gray-700 rounded px-2.5 py-1.5 flex-wrap">
                        <span class="text-xs text-gray-300">
                          Delete world "{w.displayName}" permanently?
                        </span>
                        <button
                          type="button"
                          class="text-[10px] bg-red-700 hover:bg-red-600 rounded px-1.5 py-0.5 disabled:opacity-50"
                          disabled={deletingWorld === w.name}
                          onClick={() => deleteWorld(w)}
                        >
                          {deletingWorld === w.name
                            ? "Deleting…"
                            : "Confirm Delete"}
                        </button>
                        <button
                          type="button"
                          class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                          onClick={() => setConfirmDeleteWorld(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    )
                )}
              </div>
            ))}
            {worlds.length === 0 && (
              <div class="text-xs text-gray-600 py-4 text-center">
                No worlds yet — upload a .mcworld
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
