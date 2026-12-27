import { useEffect, useState } from "preact/hooks";
import { api, unwrap } from "../api.ts";
import { useToast } from "./Layout.tsx";

export function DeleteServerModal({ server, onClose, onDeleted }: {
  server: { id: string; name: string; status: string };
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [deleteData, setDeleteData] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose, busy]);

  const remove = async () => {
    setBusy(true);
    try {
      await unwrap(
        await api.api.servers[":id"].$delete({
          param: { id: server.id },
          query: deleteData ? { deleteData: "true" } : {},
        }),
      );
      toast(`Server "${server.name}" removed`);
      onDeleted();
    } catch (err) {
      toast((err as Error).message, "error");
      setBusy(false);
    }
  };

  return (
    <div
      class="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div class="bg-gray-900 border border-gray-700 rounded-lg w-full max-w-md shadow-2xl">
        <div class="flex items-center justify-between px-4 py-3 border-b border-gray-800">
          <h2 class="font-semibold">Remove Server "{server.name}"</h2>
          <button
            type="button"
            class="text-gray-500 hover:text-white"
            onClick={onClose}
            disabled={busy}
          >
            ×
          </button>
        </div>
        <div class="px-4 py-3 flex flex-col gap-3">
          <p class="text-sm text-gray-300">
            The Docker container will be{" "}
            {server.status === "running" ? "stopped and " : ""}
            removed. This cannot be undone.
          </p>
          <label class="flex items-center gap-2 text-sm text-gray-300 cursor-pointer">
            <input
              type="checkbox"
              checked={deleteData}
              onChange={(e) =>
                setDeleteData((e.target as HTMLInputElement).checked)}
            />
            Also delete world data & backups on disk (cannot be undone)
          </label>
        </div>
        <div class="flex justify-end gap-2 px-4 py-3 border-t border-gray-800">
          <button
            type="button"
            class="text-sm bg-gray-700 hover:bg-gray-600 rounded px-3 py-1.5"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            class="text-sm bg-red-700 hover:bg-red-600 disabled:bg-red-900 rounded px-3 py-1.5"
            onClick={remove}
            disabled={busy}
          >
            {busy ? "Removing…" : "Remove Server"}
          </button>
        </div>
      </div>
    </div>
  );
}
