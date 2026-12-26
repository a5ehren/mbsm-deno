import { useEffect, useState } from "preact/hooks";
import { api, unwrap } from "../api.ts";
import { useToast } from "./Layout.tsx";

interface Backup {
  id: string;
  fileName: string;
  worldName: string;
  size: number;
  createdAt: number;
}

function fmtSize(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function BackupsTab({ serverId }: { serverId: string }) {
  const [backups, setBackups] = useState<Backup[]>([]);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const refresh = async () => {
    try {
      const res = await api.api.servers[":id"].backups.$get({
        param: { id: serverId },
      });
      const body = await unwrap<{ backups: Backup[] }>(res);
      setBackups(body.backups);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refresh();
  }, [serverId]);

  const create = async () => {
    setBusy(true);
    try {
      await unwrap(
        await api.api.servers[":id"].backups.$post({
          param: { id: serverId },
          json: {},
        }),
      );
      toast("Backup created");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const restore = async (b: Backup) => {
    if (
      !confirm(
        `Restore backup of "${b.worldName}"? The current world will be replaced and the server restarted if running.`,
      )
    ) return;
    try {
      await unwrap(
        await api.api.servers[":id"].backups[":backupId"].restore.$post({
          param: { id: serverId, backupId: b.id },
        }),
      );
      toast("Backup restored");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const del = async (b: Backup) => {
    if (!confirm(`Delete backup ${b.fileName}?`)) return;
    try {
      await unwrap(
        await api.api.servers[":id"].backups[":backupId"].$delete({
          param: { id: serverId, backupId: b.id },
        }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  return (
    <div>
      <div class="flex items-center justify-between mb-3">
        <h3 class="font-semibold">Backups</h3>
        <button
          type="button"
          class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 py-1 disabled:bg-gray-700"
          disabled={busy}
          onClick={create}
        >
          {busy ? "Creating…" : "+ Create Backup"}
        </button>
      </div>
      <div class="flex flex-col gap-2">
        {backups.map((b) => (
          <div
            key={b.id}
            class="bg-gray-900 border border-gray-800 rounded p-3 flex items-center gap-3"
          >
            <div class="flex-1">
              <div class="text-sm font-medium">{b.worldName}</div>
              <div class="text-xs text-gray-500">
                {new Date(b.createdAt).toLocaleString()} · {fmtSize(b.size)} ·
                {" "}
                {b.fileName}
              </div>
            </div>
            <button
              type="button"
              class="text-[10px] bg-yellow-800 hover:bg-yellow-700 rounded px-1.5 py-0.5"
              onClick={() => restore(b)}
            >
              Restore
            </button>
            <button
              type="button"
              class="text-[10px] bg-red-800 hover:bg-red-700 rounded px-1.5 py-0.5"
              onClick={() => del(b)}
            >
              Del
            </button>
          </div>
        ))}
        {backups.length === 0 && (
          <div class="text-xs text-gray-600 py-4 text-center">
            No backups yet
          </div>
        )}
      </div>
    </div>
  );
}
