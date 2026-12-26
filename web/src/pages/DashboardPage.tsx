import { useEffect, useState } from "preact/hooks";
import { api, unwrap, useServerEvents } from "../api.ts";
import { navigate } from "../router.ts";
import { useToast } from "../components/Layout.tsx";

interface ServerView {
  id: string;
  name: string;
  version: string;
  status: string;
  health: string;
  game_port: number;
  udp_start: number;
  transport: string;
  memory_mb: number;
}

export function DashboardPage() {
  const [servers, setServers] = useState<ServerView[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const toast = useToast();

  const refresh = async () => {
    try {
      const res = await api.api.servers.$get();
      const body = await unwrap<{ servers: ServerView[] }>(res);
      setServers(body.servers);
    } catch {
      // unauth handled globally
    }
  };

  useEffect(() => {
    refresh();
  }, []);
  useServerEvents(true, () => refresh());

  const action = async (id: string, act: "start" | "stop" | "restart") => {
    try {
      await unwrap(await api.api.servers[":id"][act].$post({ param: { id } }));
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  return (
    <div>
      <div class="flex items-center justify-between mb-4">
        <h1 class="text-2xl font-bold">Servers</h1>
        <div class="flex gap-2">
          <button
            type="button"
            class="bg-gray-700 hover:bg-gray-600 rounded px-3 py-1.5 text-sm"
            onClick={() => setShowImport(true)}
          >
            Import Container
          </button>
          <button
            type="button"
            class="bg-emerald-600 hover:bg-emerald-500 rounded px-3 py-1.5 text-sm font-medium"
            onClick={() => setShowCreate(true)}
          >
            + Create Server
          </button>
        </div>
      </div>

      {servers.length === 0 && (
        <div class="text-gray-500 text-center py-12">
          No servers yet — create one!
        </div>
      )}

      <div class="grid gap-3 md:grid-cols-2">
        {servers.map((s) => (
          <div
            key={s.id}
            class="bg-gray-900 border border-gray-800 rounded-lg p-4"
          >
            <div class="flex items-center justify-between">
              <button
                type="button"
                class="text-lg font-semibold text-emerald-300 hover:underline"
                onClick={() => navigate(`/servers/${s.id}`)}
              >
                {s.name}
              </button>
              <div class="flex gap-1.5">
                <span
                  class={`text-xs px-2 py-0.5 rounded ${
                    s.status === "running"
                      ? "bg-emerald-900 text-emerald-300"
                      : "bg-gray-800 text-gray-400"
                  }`}
                >
                  {s.status}
                </span>
                {s.status === "running" && (
                  <span
                    class={`text-xs px-2 py-0.5 rounded ${
                      s.health === "healthy"
                        ? "bg-emerald-900 text-emerald-300"
                        : s.health === "unhealthy"
                        ? "bg-red-900 text-red-300"
                        : "bg-yellow-900 text-yellow-300"
                    }`}
                  >
                    {s.health}
                  </span>
                )}
              </div>
            </div>
            <div class="text-sm text-gray-400 mt-1 grid grid-cols-2 gap-x-4">
              <span>Version: {s.version}</span>
              <span>Port: {s.game_port}</span>
              <span>UDP: {s.udp_start}–{s.udp_start + 15}</span>
              <span>Transport: {s.transport}</span>
              <span>Memory: {s.memory_mb} MB</span>
            </div>
            <div class="flex gap-2 mt-3">
              {s.status !== "running"
                ? (
                  <button
                    type="button"
                    class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 py-1"
                    onClick={() => action(s.id, "start")}
                  >
                    Start
                  </button>
                )
                : (
                  <>
                    <button
                      type="button"
                      class="text-xs bg-yellow-700 hover:bg-yellow-600 rounded px-2 py-1"
                      onClick={() => action(s.id, "restart")}
                    >
                      Restart
                    </button>
                    <button
                      type="button"
                      class="text-xs bg-red-800 hover:bg-red-700 rounded px-2 py-1"
                      onClick={() => action(s.id, "stop")}
                    >
                      Stop
                    </button>
                  </>
                )}
              <button
                type="button"
                class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
                onClick={() => navigate(`/servers/${s.id}`)}
              >
                Manage
              </button>
            </div>
          </div>
        ))}
      </div>

      {showCreate && (
        <CreateModal
          onClose={() => setShowCreate(false)}
          onCreated={() => {
            setShowCreate(false);
            refresh();
          }}
        />
      )}
      {showImport && (
        <ImportModal
          onClose={() => setShowImport(false)}
          onImported={() => {
            setShowImport(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function Modal(
  { title, children, onClose }: {
    title: string;
    children: preact.ComponentChildren;
    onClose: () => void;
  },
) {
  return (
    <div
      class="fixed inset-0 bg-black/60 flex items-center justify-center z-40"
      onClick={onClose}
    >
      <div
        class="bg-gray-900 border border-gray-700 rounded-lg p-6 w-96"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 class="text-lg font-bold mb-4">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function CreateModal(
  { onClose, onCreated }: { onClose: () => void; onCreated: () => void },
) {
  const [name, setName] = useState("");
  const [version, setVersion] = useState("LATEST");
  const [memory, setMemory] = useState("2048");
  const [gamePort, setGamePort] = useState("");
  const [transport, setTransport] = useState<"nethernet" | "raknet">(
    "nethernet",
  );
  const [autoStart, setAutoStart] = useState(true);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const submit = async () => {
    setBusy(true);
    try {
      await unwrap(
        await api.api.servers.$post({
          json: {
            name,
            version: version.trim() || undefined,
            memoryMb: Number(memory) || undefined,
            gamePort: gamePort.trim() ? Number(gamePort) : undefined,
            transport,
            autoStart,
          },
        }),
      );
      toast("Server created");
      onCreated();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Create Server" onClose={onClose}>
      <div class="flex flex-col gap-3">
        <input
          class="bg-gray-800 border border-gray-700 rounded px-3 py-2"
          placeholder="Server name"
          value={name}
          onInput={(e) => setName((e.target as HTMLInputElement).value)}
        />
        <input
          class="bg-gray-800 border border-gray-700 rounded px-3 py-2"
          placeholder="Version (LATEST, PREVIEW, or pinned)"
          value={version}
          onInput={(e) => setVersion((e.target as HTMLInputElement).value)}
        />
        <div class="grid grid-cols-2 gap-2">
          <input
            class="bg-gray-800 border border-gray-700 rounded px-3 py-2"
            placeholder="Memory (MB)"
            value={memory}
            onInput={(e) => setMemory((e.target as HTMLInputElement).value)}
          />
          <input
            class="bg-gray-800 border border-gray-700 rounded px-3 py-2"
            placeholder="Game Port (auto)"
            value={gamePort}
            onInput={(e) => setGamePort((e.target as HTMLInputElement).value)}
          />
        </div>
        <select
          class="bg-gray-800 border border-gray-700 rounded px-3 py-2"
          value={transport}
          onChange={(e) =>
            setTransport(
              (e.target as HTMLSelectElement).value as "nethernet" | "raknet",
            )}
        >
          <option value="nethernet">NetherNet</option>
          <option value="raknet">RakNet</option>
        </select>
        <label class="flex items-center gap-2 text-sm text-gray-300">
          <input
            type="checkbox"
            checked={autoStart}
            onChange={(e) =>
              setAutoStart((e.target as HTMLInputElement).checked)}
          />
          Start server immediately
        </label>
        <div class="flex gap-2 justify-end">
          <button
            type="button"
            class="text-gray-400 px-3 py-1.5"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            class="bg-emerald-600 hover:bg-emerald-500 rounded px-3 py-1.5 disabled:bg-gray-700"
            disabled={!name || busy}
            onClick={submit}
          >
            Create
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ImportModal(
  { onClose, onImported }: { onClose: () => void; onImported: () => void },
) {
  const [ref, setRef] = useState("");
  const [name, setName] = useState("");
  const [copyData, setCopyData] = useState(true);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const submit = async () => {
    setBusy(true);
    try {
      await unwrap(
        await api.api.servers.import.$post({
          json: {
            container: ref,
            name: name.trim() || undefined,
            copyData,
          },
        }),
      );
      toast("Container imported");
      onImported();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Import Existing Container" onClose={onClose}>
      <div class="flex flex-col gap-3">
        <input
          class="bg-gray-800 border border-gray-700 rounded px-3 py-2"
          placeholder="Container name or ID"
          value={ref}
          onInput={(e) => setRef((e.target as HTMLInputElement).value)}
        />
        <input
          class="bg-gray-800 border border-gray-700 rounded px-3 py-2"
          placeholder="Display name (optional)"
          value={name}
          onInput={(e) => setName((e.target as HTMLInputElement).value)}
        />
        <label class="flex items-center gap-2 text-sm text-gray-300">
          <input
            type="checkbox"
            checked={copyData}
            onChange={(e) =>
              setCopyData((e.target as HTMLInputElement).checked)}
          />
          Copy existing /data mount contents
        </label>
        <div class="flex gap-2 justify-end">
          <button
            type="button"
            class="text-gray-400 px-3 py-1.5"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            class="bg-emerald-600 hover:bg-emerald-500 rounded px-3 py-1.5 disabled:bg-gray-700"
            disabled={!ref || busy}
            onClick={submit}
          >
            Import
          </button>
        </div>
      </div>
    </Modal>
  );
}
