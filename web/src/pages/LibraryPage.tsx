import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, unwrap, uploadWithProgress } from "../api.ts";
import { useToast } from "../components/Layout.tsx";
import { FieldLabel } from "../components/FieldTooltip.tsx";

interface LibraryPackMeta {
  type: "BP" | "RP";
  uuid: string;
  version: number[];
  name: string;
  description: string;
}

interface LibraryItem {
  id: string;
  kind: "addon" | "world";
  name: string;
  description: string;
  fileName: string;
  sizeBytes: number;
  packType: "BP" | "RP" | "BP+RP" | null;
  packs: LibraryPackMeta[];
  defaultEnabled: boolean;
}

interface ServerInfo {
  id: string;
  name: string;
  status: string;
}

interface DeployResult {
  serverId: string;
  serverName: string;
  ok: boolean;
  detail?: string;
  worldName?: string;
  restarted?: boolean;
  error?: string;
}

function fmtSize(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const inputCls =
  "bg-gray-800 border border-gray-700 rounded px-2.5 py-1.5 text-sm text-gray-100 focus:outline-none focus:border-emerald-600";

export function LibraryPage() {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [servers, setServers] = useState<ServerInfo[]>([]);
  const [tab, setTab] = useState<"addon" | "world">("addon");
  const [search, setSearch] = useState("");
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [manageItem, setManageItem] = useState<string | null>(null);
  const [deploySel, setDeploySel] = useState<Set<string>>(new Set());
  const [deployActivate, setDeployActivate] = useState(true);
  const [deployResults, setDeployResults] = useState<
    Record<string, DeployResult[]>
  >({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(
    null,
  );
  const fileInput = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const refresh = async () => {
    try {
      const [lRes, sRes] = await Promise.all([
        api.api.library.$get(),
        api.api.servers.$get(),
      ]);
      const l = await unwrap<{ items: LibraryItem[] }>(lRes);
      const s = await unwrap<{ servers: ServerInfo[] }>(sRes);
      setItems(l.items);
      setServers(s.servers);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const addons = useMemo(
    () =>
      items.filter((i) =>
        i.kind === "addon" &&
        i.name.toLowerCase().includes(search.toLowerCase())
      ),
    [items, search],
  );
  const worlds = useMemo(
    () =>
      items.filter((i) =>
        i.kind === "world" &&
        i.name.toLowerCase().includes(search.toLowerCase())
      ),
    [items, search],
  );
  const counts = useMemo(() => ({
    addons: items.filter((i) => i.kind === "addon").length,
    defaults: items.filter((i) =>
      i.kind === "addon" && i.defaultEnabled
    ).length,
    worlds: items.filter((i) => i.kind === "world").length,
  }), [items]);

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setUploadPct(0);
    try {
      await uploadWithProgress("/api/library/upload", files, setUploadPct);
      toast(`Added ${files.length} item(s) to the library`);
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setUploadPct(null);
    }
  };

  const toggleDefault = async (item: LibraryItem) => {
    try {
      await unwrap(
        await api.api.library[":id"].$put({
          param: { id: item.id },
          json: { defaultEnabled: !item.defaultEnabled },
        }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deleteItem = async (item: LibraryItem) => {
    try {
      await unwrap(
        await api.api.library[":id"].$delete({ param: { id: item.id } }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deploy = async (
    item: LibraryItem,
    action?: string,
  ) => {
    const serverIds = deploySel.size
      ? [...deploySel]
      : servers.map((s) => s.id);
    try {
      const res = await api.api.library[":id"].deploy.$post({
        param: { id: item.id },
        json: {
          serverIds,
          ...(item.kind === "addon" && action
            ? { action: action as "install_enable" }
            : {}),
          ...(item.kind === "world" ? { activate: deployActivate } : {}),
        },
      });
      const body = await unwrap<{ results: DeployResult[] }>(res);
      setDeployResults((prev) => ({ ...prev, [item.id]: body.results }));
      const failed = body.results.filter((r) => !r.ok);
      if (failed.length) toast(`${failed.length} server(s) failed`, "error");
      else toast("Deployed");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const serverSelector = () => (
    <div class="flex flex-wrap gap-1.5 my-2">
      {servers.map((s) => (
        <label
          key={s.id}
          class={`text-xs px-2 py-1 rounded border cursor-pointer ${
            deploySel.has(s.id) || deploySel.size === 0
              ? "border-emerald-600 bg-emerald-900/30 text-emerald-200"
              : "border-gray-700 text-gray-400"
          }`}
        >
          <input
            type="checkbox"
            class="hidden"
            checked={deploySel.has(s.id)}
            onChange={(e) => {
              const next = new Set(deploySel);
              if ((e.target as HTMLInputElement).checked) next.add(s.id);
              else next.delete(s.id);
              setDeploySel(next);
            }}
          />
          {s.name}
        </label>
      ))}
      {servers.length === 0 && (
        <span class="text-xs text-gray-600">No servers yet</span>
      )}
      {deploySel.size === 0 && servers.length > 0 && (
        <span class="text-[10px] text-gray-500 self-center">
          (none selected = all servers)
        </span>
      )}
    </div>
  );

  const resultChips = (item: LibraryItem) => {
    const results = deployResults[item.id];
    if (!results) return null;
    return (
      <div class="flex flex-wrap gap-1.5 mt-2">
        {results.map((r) => (
          <span
            key={r.serverId}
            class={`text-xs px-2 py-0.5 rounded ${
              r.ok ? "bg-gray-800 text-gray-300" : "bg-red-900 text-red-200"
            }`}
            title={r.error ?? ""}
          >
            {r.serverName}: {r.ok
              ? (r.worldName
                ? `installed${r.restarted ? " + restarted" : ""}`
                : r.detail ?? "ok")
              : "error"}
          </span>
        ))}
      </div>
    );
  };

  return (
    <div class="flex flex-col gap-5">
      <div class="flex items-center gap-3 flex-wrap">
        <h1 class="text-2xl font-bold">Packs & Worlds Library</h1>
        <span class="text-xs bg-gray-800 text-gray-300 px-2 py-1 rounded">
          {counts.addons} addons
        </span>
        <span class="text-xs bg-emerald-900 text-emerald-300 px-2 py-1 rounded">
          {counts.defaults} default on new servers
        </span>
        <span class="text-xs bg-blue-900 text-blue-300 px-2 py-1 rounded">
          {counts.worlds} saved worlds
        </span>
      </div>

      {/* DROPZONE */}
      <div
        class={`border-2 border-dashed rounded-lg p-8 text-center transition-colors cursor-pointer ${
          dragOver
            ? "border-emerald-500 bg-emerald-900/10"
            : "border-gray-700 bg-gray-900 hover:border-gray-500"
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          upload([...e.dataTransfer!.files]);
        }}
        onClick={() => fileInput.current?.click()}
      >
        <FieldLabel
          asSpan
          label="Drop .mcaddon, .mcpack, .mcworld, .mctemplate or .zip archives here — or click to browse"
          hint="Bedrock pack archives (.mcpack/.mcaddon) are inspected for manifest.json and stored as reusable addons. World archives (.mcworld/.mctemplate) become reusable starting worlds you can deploy or assign to new servers."
        />
        {uploadPct !== null && (
          <div class="mt-3 h-1.5 bg-gray-800 rounded overflow-hidden max-w-md mx-auto">
            <div
              class="h-full bg-emerald-600 transition-all"
              style={`width:${uploadPct}%`}
            />
          </div>
        )}
        <input
          ref={fileInput}
          type="file"
          multiple
          accept=".mcaddon,.mcpack,.mcworld,.mctemplate,.zip"
          class="hidden"
          onChange={(e) => {
            const files = [...((e.target as HTMLInputElement).files ?? [])];
            (e.target as HTMLInputElement).value = "";
            upload(files);
          }}
        />
      </div>

      {/* TABS */}
      <div class="flex items-center gap-3">
        <div class="flex gap-1 bg-gray-900 border border-gray-800 rounded p-0.5">
          {([["addon", `Packs / Addons (${counts.addons})`], [
            "world",
            `Worlds (${counts.worlds})`,
          ]] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              class={`text-sm px-3 py-1 rounded ${
                tab === key
                  ? "bg-emerald-700 text-white"
                  : "text-gray-400 hover:text-white"
              }`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          class={`${inputCls} w-48 ml-auto`}
          placeholder="Search…"
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
        />
      </div>

      {/* ADDON CARDS */}
      {tab === "addon" && (
        <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {addons.map((item) => (
            <div
              key={item.id}
              class="bg-gray-900 border border-gray-800 rounded-lg p-4 flex flex-col gap-2"
            >
              <div class="flex items-start gap-2">
                <span
                  class={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                    item.packType === "BP+RP"
                      ? "bg-purple-900 text-purple-300"
                      : item.packType === "BP"
                      ? "bg-orange-900 text-orange-300"
                      : "bg-cyan-900 text-cyan-300"
                  }`}
                >
                  {item.packType}
                </span>
                <div class="flex-1 min-w-0">
                  <div class="font-medium truncate">{item.name}</div>
                  <div class="text-xs text-gray-500 truncate">
                    {item.description || item.fileName}
                  </div>
                </div>
                <span class="text-xs text-gray-500 whitespace-nowrap">
                  {fmtSize(item.sizeBytes)}
                </span>
              </div>
              <div class="text-xs text-gray-500">
                {item.packs.length} pack(s)
                {item.packs.map((p) => ` · v${p.version.join(".")}`).slice(
                  0,
                  1,
                )}
              </div>

              <label class="flex items-center gap-2 text-xs text-gray-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={item.defaultEnabled}
                  onChange={() => toggleDefault(item)}
                />
                <FieldLabel
                  asSpan
                  label="Default on new servers"
                  hint="When enabled, this addon is automatically installed and enabled in the active world of every newly created server."
                  defaultHint="off"
                />
              </label>

              <div class="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 py-1"
                  onClick={() => {
                    setManageItem(manageItem === item.id ? null : item.id);
                    setDeploySel(new Set());
                  }}
                >
                  {manageItem === item.id ? "Close" : "Manage on Servers"}
                </button>
                <a
                  href={`/api/library/${item.id}/download`}
                  class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
                >
                  Download
                </a>
                {confirmDeleteId === item.id
                  ? (
                    <span class="flex items-center gap-1 ml-auto">
                      <button
                        type="button"
                        class="text-xs bg-red-700 hover:bg-red-600 rounded px-2 py-1"
                        onClick={() => deleteItem(item)}
                      >
                        Confirm Delete
                      </button>
                      <button
                        type="button"
                        class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </button>
                    </span>
                  )
                  : (
                    <button
                      type="button"
                      class="text-xs bg-red-800 hover:bg-red-700 rounded px-2 py-1 ml-auto"
                      onClick={() => setConfirmDeleteId(item.id)}
                    >
                      Delete
                    </button>
                  )}
              </div>

              {manageItem === item.id && (
                <div class="border-t border-gray-800 pt-2">
                  {serverSelector()}
                  <div class="flex flex-wrap gap-1.5">
                    {[
                      ["install_enable", "Install & Enable"],
                      ["install_only", "Install Only"],
                      ["enable", "Enable"],
                      ["disable", "Disable"],
                      ["remove", "Remove"],
                    ].map(([action, label]) => (
                      <button
                        key={action}
                        type="button"
                        class={`text-xs rounded px-2 py-1 ${
                          action === "remove"
                            ? "bg-red-800 hover:bg-red-700"
                            : "bg-gray-700 hover:bg-gray-600"
                        }`}
                        onClick={() => deploy(item, action)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {resultChips(item)}
                </div>
              )}
            </div>
          ))}
          {addons.length === 0 && (
            <div class="text-gray-600 text-sm col-span-full text-center py-8">
              No addons in the library yet — drop a .mcaddon/.mcpack above
            </div>
          )}
        </div>
      )}

      {/* WORLD CARDS */}
      {tab === "world" && (
        <div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {worlds.map((item) => (
            <div
              key={item.id}
              class="bg-gray-900 border border-gray-800 rounded-lg p-4 flex flex-col gap-2"
            >
              <div class="flex items-start gap-2">
                <span class="text-[10px] px-1.5 py-0.5 rounded font-mono bg-blue-900 text-blue-300">
                  WORLD
                </span>
                <div class="flex-1 min-w-0">
                  <div class="font-medium truncate">{item.name}</div>
                  <div class="text-xs text-gray-500 truncate">
                    {item.fileName}
                  </div>
                </div>
                <span class="text-xs text-gray-500 whitespace-nowrap">
                  {fmtSize(item.sizeBytes)}
                </span>
              </div>

              <div class="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 py-1"
                  onClick={() => {
                    setManageItem(manageItem === item.id ? null : item.id);
                    setDeploySel(new Set());
                  }}
                >
                  {manageItem === item.id ? "Close" : "Deploy to Server"}
                </button>
                <a
                  href={`/api/library/${item.id}/download`}
                  class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
                >
                  Download .mcworld
                </a>
                {confirmDeleteId === item.id
                  ? (
                    <span class="flex items-center gap-1 ml-auto">
                      <button
                        type="button"
                        class="text-xs bg-red-700 hover:bg-red-600 rounded px-2 py-1"
                        onClick={() => deleteItem(item)}
                      >
                        Confirm Delete
                      </button>
                      <button
                        type="button"
                        class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Cancel
                      </button>
                    </span>
                  )
                  : (
                    <button
                      type="button"
                      class="text-xs bg-red-800 hover:bg-red-700 rounded px-2 py-1 ml-auto"
                      onClick={() => setConfirmDeleteId(item.id)}
                    >
                      Delete
                    </button>
                  )}
              </div>

              {manageItem === item.id && (
                <div class="border-t border-gray-800 pt-2">
                  {serverSelector()}
                  <label class="flex items-center gap-2 text-xs text-gray-300 cursor-pointer my-2">
                    <input
                      type="checkbox"
                      checked={deployActivate}
                      onChange={(e) =>
                        setDeployActivate(
                          (e.target as HTMLInputElement).checked,
                        )}
                    />
                    <FieldLabel
                      asSpan
                      label="Activate & switch immediately (restarts running server)"
                      hint="Sets level-name to the deployed world in server.properties and restarts the server if it is running, so players join the new world right away."
                      defaultHint="on"
                    />
                  </label>
                  <button
                    type="button"
                    class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-3 py-1.5"
                    onClick={() => deploy(item)}
                  >
                    Deploy
                  </button>
                  {resultChips(item)}
                </div>
              )}
            </div>
          ))}
          {worlds.length === 0 && (
            <div class="text-gray-600 text-sm col-span-full text-center py-8">
              No saved worlds yet — upload a .mcworld or save one from a
              server's Worlds section
            </div>
          )}
        </div>
      )}
    </div>
  );
}
