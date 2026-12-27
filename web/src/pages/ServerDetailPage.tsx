import { useEffect, useState } from "preact/hooks";
import { api, unwrap, useServerEvents } from "../api.ts";
import { navigate } from "../router.ts";
import { ConsoleTab } from "../components/ConsoleTab.tsx";
import { FilesTab } from "../components/FilesTab.tsx";
import { AddonsWorldsTab } from "../components/AddonsWorldsTab.tsx";
import { BackupsTab } from "../components/BackupsTab.tsx";
import { ConfigTab } from "../components/ConfigTab.tsx";
import { AllowListTab } from "../components/AllowListTab.tsx";
import { DeleteServerModal } from "../components/DeleteServerModal.tsx";
import { useToast } from "../components/Layout.tsx";

interface ServerView {
  id: string;
  name: string;
  version: string;
  memory_mb: number;
  game_port: number;
  transport: string;
  status: string;
  health: string;
  [key: string]: unknown;
}

const TABS = [
  "Console",
  "Allow-List",
  "Files",
  "Addons & Worlds",
  "Backups",
  "Config",
] as const;

export function ServerDetailPage({ serverId }: { serverId: string }) {
  const toast = useToast();
  const serverAction = async (act: "start" | "stop" | "restart") => {
    try {
      await unwrap(
        await api.api.servers[":id"][act].$post({ param: { id: serverId } }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };
  const [server, setServer] = useState<ServerView | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>("Console");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [notFound, setNotFound] = useState(false);

  const refresh = async () => {
    try {
      const res = await api.api.servers.$get();
      const body = await unwrap<{ servers: ServerView[] }>(res);
      const found = body.servers.find((s) => s.id === serverId);
      if (found) setServer(found);
      else setNotFound(true);
    } catch {
      // auth errors handled globally
    }
  };

  useEffect(() => {
    setServer(null);
    setNotFound(false);
    refresh();
  }, [serverId]);
  useServerEvents(true, (e) => {
    if (!e.serverId || e.serverId === serverId) refresh();
  });

  if (notFound) {
    return (
      <div class="text-center py-12">
        <div class="text-gray-400 mb-4">Server not found</div>
        <button
          type="button"
          class="text-emerald-400 hover:underline"
          onClick={() => navigate("/")}
        >
          ← Back to dashboard
        </button>
      </div>
    );
  }

  if (!server) {
    return <div class="text-gray-500 py-12 text-center">Loading…</div>;
  }

  return (
    <div>
      <div class="flex items-center gap-3 mb-4">
        <button
          type="button"
          class="text-gray-400 hover:text-white"
          onClick={() => navigate("/")}
        >
          ←
        </button>
        <h1 class="text-2xl font-bold">{server.name}</h1>
        <span
          class={`text-xs px-2 py-0.5 rounded ${
            server.status === "running"
              ? "bg-emerald-900 text-emerald-300"
              : "bg-gray-800 text-gray-400"
          }`}
        >
          {server.status}
        </span>
        {server.status === "running" && (
          <span
            class={`text-xs px-2 py-0.5 rounded ${
              server.health === "healthy"
                ? "bg-emerald-900 text-emerald-300"
                : server.health === "unhealthy"
                ? "bg-red-900 text-red-300"
                : "bg-yellow-900 text-yellow-300"
            }`}
          >
            {server.health}
          </span>
        )}
        <div class="ml-auto flex gap-2">
          {server.status !== "running" && (
            <button
              type="button"
              class="bg-emerald-700 hover:bg-emerald-600 rounded px-2.5 py-1 text-xs"
              onClick={() => serverAction("start")}
            >
              Start
            </button>
          )}
          {server.status === "running" && (
            <>
              <button
                type="button"
                class="bg-yellow-700 hover:bg-yellow-600 rounded px-2.5 py-1 text-xs"
                onClick={() => serverAction("restart")}
              >
                Restart
              </button>
              <button
                type="button"
                class="bg-red-800 hover:bg-red-700 rounded px-2.5 py-1 text-xs"
                onClick={() => serverAction("stop")}
              >
                Stop
              </button>
            </>
          )}
          <button
            type="button"
            class="bg-red-900/80 hover:bg-red-700 text-red-100 rounded px-2.5 py-1 text-xs"
            onClick={() => setDeleteOpen(true)}
          >
            Remove Server
          </button>
        </div>
      </div>

      <div class="flex gap-1 border-b border-gray-800 mb-4">
        {TABS.map((t) => (
          <button
            type="button"
            key={t}
            class={`px-3 py-1.5 text-sm rounded-t ${
              tab === t
                ? "bg-gray-800 text-white border-b-2 border-emerald-500"
                : "text-gray-400 hover:text-white"
            }`}
            onClick={() => setTab(t)}
          >
            {t}
          </button>
        ))}
      </div>

      {deleteOpen && server && (
        <DeleteServerModal
          server={server}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => navigate("/")}
        />
      )}
      {tab === "Console" && (
        <ConsoleTab serverId={serverId} running={server.status === "running"} />
      )}
      {tab === "Allow-List" && <AllowListTab serverId={serverId} />}
      {tab === "Files" && <FilesTab serverId={serverId} />}
      {tab === "Addons & Worlds" && (
        <AddonsWorldsTab serverId={serverId} serverStatus={server.status} />
      )}
      {tab === "Backups" && <BackupsTab serverId={serverId} />}
      {tab === "Config" && (
        <ConfigTab serverId={serverId} server={server} onChanged={refresh} />
      )}
    </div>
  );
}
