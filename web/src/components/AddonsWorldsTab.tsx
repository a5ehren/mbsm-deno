import { useEffect, useRef, useState } from "preact/hooks";
import { api, unwrap, uploadWithProgress } from "../api.ts";
import { useToast } from "./Layout.tsx";

interface Addon {
  id: string;
  name: string;
  description: string;
  type: "BP" | "RP" | "BP+RP";
  enabled: boolean;
}

interface World {
  name: string;
  displayName: string;
  sizeBytes: number;
  active: boolean;
}

function fmtSize(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function AddonsWorldsTab(
  { serverId, serverStatus }: { serverId: string; serverStatus: string },
) {
  const [addons, setAddons] = useState<Addon[]>([]);
  const [activeWorld, setActiveWorld] = useState("");
  const [worlds, setWorlds] = useState<World[]>([]);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const refresh = async () => {
    try {
      const [aRes, wRes] = await Promise.all([
        api.api.servers[":id"].addons.$get({ param: { id: serverId } }),
        api.api.servers[":id"].worlds.$get({ param: { id: serverId } }),
      ]);
      const a = await unwrap<{ activeWorld: string; addons: Addon[] }>(aRes);
      const w = await unwrap<{ activeWorld: string; worlds: World[] }>(wRes);
      setAddons(a.addons);
      setActiveWorld(w.activeWorld);
      setWorlds(w.worlds);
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

  const toggle = async (addon: Addon) => {
    try {
      await unwrap(
        await api.api.servers[":id"].addons[":addonId"].toggle.$post({
          param: { id: serverId, addonId: addon.id },
        }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deleteAddon = async (addon: Addon) => {
    if (!confirm(`Delete addon ${addon.name}?`)) return;
    try {
      await unwrap(
        await api.api.servers[":id"].addons[":addonId"].$delete({
          param: { id: serverId, addonId: addon.id },
        }),
      );
      refresh();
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

  const deleteWorld = async (w: World) => {
    if (!confirm(`Delete world ${w.displayName} permanently?`)) return;
    try {
      await unwrap(
        await api.api.servers[":id"].worlds[":name"].$delete({
          param: { id: serverId, name: w.name },
        }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  return (
    <div class="grid gap-6 lg:grid-cols-2">
      <div>
        <div class="flex items-center justify-between mb-2">
          <h3 class="font-semibold">
            Addons{" "}
            <span class="text-xs text-gray-500">(world: {activeWorld})</span>
          </h3>
          <div>
            <button
              type="button"
              class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 py-1"
              onClick={() => fileInput.current?.click()}
            >
              Upload .mcaddon/.mcpack/.mcworld
            </button>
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
        </div>
        {uploadPct !== null && (
          <div class="h-1.5 bg-gray-800 rounded mb-2 overflow-hidden">
            <div
              class="h-full bg-emerald-500 transition-all"
              style={{ width: `${uploadPct}%` }}
            />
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
                <div class="text-sm font-medium truncate">{a.name}</div>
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
              <button
                type="button"
                class="text-[10px] bg-red-800 hover:bg-red-700 rounded px-1.5 py-0.5"
                onClick={() => deleteAddon(a)}
              >
                Del
              </button>
            </div>
          ))}
          {addons.length === 0 && (
            <div class="text-xs text-gray-600 py-4 text-center">
              No addons installed
            </div>
          )}
        </div>
      </div>

      <div>
        <h3 class="font-semibold mb-2">Worlds</h3>
        <div class="flex flex-col gap-2">
          {worlds.map((w) => (
            <div
              key={w.name}
              class="bg-gray-900 border border-gray-800 rounded p-3 flex items-center gap-3"
            >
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
              <button
                type="button"
                class="text-[10px] bg-red-800 hover:bg-red-700 rounded px-1.5 py-0.5 disabled:opacity-40"
                disabled={w.active}
                title={w.active
                  ? "Cannot delete the active world"
                  : "Delete world"}
                onClick={() => deleteWorld(w)}
              >
                Del
              </button>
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
  );
}
