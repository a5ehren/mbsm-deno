import { useEffect, useRef, useState } from "preact/hooks";
import { api, untyped, unwrap, uploadWithProgress } from "../api.ts";
import { useToast } from "./Layout.tsx";

interface Entry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: number;
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function FilesTab({ serverId }: { serverId: string }) {
  const [cwd, setCwd] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [editFile, setEditFile] = useState<
    { path: string; content: string } | null
  >(null);
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const refresh = async () => {
    try {
      const res = await untyped(api.api.servers[":id"].files.$get)({
        param: { id: serverId },
        query: { path: cwd || "/" },
      });
      const body = await unwrap<{ entries: Entry[] }>(res);
      setEntries(body.entries);
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  useEffect(() => {
    refresh();
  }, [serverId, cwd]);

  const crumbs = cwd ? cwd.split("/").filter(Boolean) : [];
  const goUp = (idx: number) =>
    setCwd(idx < 0 ? "" : crumbs.slice(0, idx + 1).join("/"));

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setUploadPct(0);
    try {
      await uploadWithProgress(
        `/api/servers/${serverId}/files/upload?path=${
          encodeURIComponent(cwd || "/")
        }`,
        files,
        setUploadPct,
      );
      toast(`Uploaded ${files.length} file(s)`);
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setUploadPct(null);
    }
  };

  const openEditor = async (path: string) => {
    try {
      const res = await untyped(api.api.servers[":id"].files.content.$get)({
        param: { id: serverId },
        query: { path },
      });
      const body = await unwrap<{ path: string; content: string }>(res);
      setEditFile(body);
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const saveEditor = async () => {
    if (!editFile) return;
    try {
      await unwrap(
        await api.api.servers[":id"].files.content.$put({
          param: { id: serverId },
          json: { path: editFile.path, content: editFile.content },
        }),
      );
      toast("Saved");
      setEditFile(null);
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const doRename = async (entry: Entry) => {
    const next = prompt(`Rename ${entry.name} to:`, entry.name);
    if (!next || next === entry.name) return;
    try {
      await unwrap(
        await api.api.servers[":id"].files.rename.$post({
          param: { id: serverId },
          json: { from: entry.path, to: next },
        }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const doDelete = async (entry: Entry) => {
    if (!confirm(`Delete ${entry.name}?`)) return;
    try {
      await unwrap(
        await untyped(api.api.servers[":id"].files.$delete)({
          param: { id: serverId },
          query: { path: entry.path },
        }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const doZip = async (entry: Entry) => {
    try {
      await unwrap(
        await api.api.servers[":id"].files.zip.$post({
          param: { id: serverId },
          json: {
            paths: [entry.path],
            outputPath: `${cwd ? `${cwd}/` : ""}${entry.name}.zip`,
          },
        }),
      );
      toast("Archive created");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const doUnzip = async (entry: Entry) => {
    try {
      await unwrap(
        await api.api.servers[":id"].files.unzip.$post({
          param: { id: serverId },
          json: { path: entry.path },
        }),
      );
      toast("Extracted");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        upload(Array.from(e.dataTransfer?.files ?? []));
      }}
      class={dragOver
        ? "outline-dashed outline-2 outline-emerald-500 rounded"
        : ""}
    >
      <div class="flex items-center gap-2 mb-3 text-sm flex-wrap">
        <button
          type="button"
          class="text-emerald-400 hover:underline"
          onClick={() => setCwd("")}
        >
          root
        </button>
        {crumbs.map((c, i) => (
          <span key={i}>
            <span class="text-gray-600">/</span>
            <button
              type="button"
              class="text-emerald-400 hover:underline"
              onClick={() => goUp(i)}
            >
              {c}
            </button>
          </span>
        ))}
        <div class="flex-1" />
        <button
          type="button"
          class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
          onClick={() => setShowNewFolder(true)}
        >
          New Folder
        </button>
        <button
          type="button"
          class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 py-1"
          onClick={() => fileInput.current?.click()}
        >
          Upload
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          class="hidden"
          onChange={(e) => {
            upload(Array.from((e.target as HTMLInputElement).files ?? []));
            (e.target as HTMLInputElement).value = "";
          }}
        />
      </div>

      {uploadPct !== null && (
        <div class="h-1.5 bg-gray-800 rounded mb-3 overflow-hidden">
          <div
            class="h-full bg-emerald-500 transition-all"
            style={{ width: `${uploadPct}%` }}
          />
        </div>
      )}

      <table class="w-full text-sm">
        <thead>
          <tr class="text-left text-gray-500 text-xs border-b border-gray-800">
            <th class="py-1">Name</th>
            <th>Size</th>
            <th>Modified</th>
            <th class="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr
              key={e.path}
              class="border-b border-gray-800/50 hover:bg-gray-900"
            >
              <td class="py-1.5">
                {e.isDirectory
                  ? (
                    <button
                      type="button"
                      class="text-emerald-300 hover:underline"
                      onClick={() => setCwd(e.path)}
                    >
                      📁 {e.name}
                    </button>
                  )
                  : (
                    <button
                      type="button"
                      class="text-gray-200 hover:underline"
                      onClick={() => openEditor(e.path)}
                    >
                      📄 {e.name}
                    </button>
                  )}
              </td>
              <td class="text-gray-400">
                {e.isDirectory ? "—" : fmtSize(e.size)}
              </td>
              <td class="text-gray-500 text-xs">
                {e.modifiedAt ? new Date(e.modifiedAt).toLocaleString() : ""}
              </td>
              <td class="text-right">
                <div class="flex gap-1 justify-end">
                  {!e.isDirectory && (
                    <a
                      class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                      href={`/api/servers/${serverId}/files/download?path=${
                        encodeURIComponent(e.path)
                      }`}
                    >
                      DL
                    </a>
                  )}
                  <button
                    type="button"
                    class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                    onClick={() => doRename(e)}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                    onClick={() => doZip(e)}
                  >
                    Zip
                  </button>
                  {!e.isDirectory && e.name.endsWith(".zip") && (
                    <button
                      type="button"
                      class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                      onClick={() => doUnzip(e)}
                    >
                      Unzip
                    </button>
                  )}
                  <button
                    type="button"
                    class="text-[10px] bg-red-800 hover:bg-red-700 rounded px-1.5 py-0.5"
                    onClick={() => doDelete(e)}
                  >
                    Del
                  </button>
                </div>
              </td>
            </tr>
          ))}
          {entries.length === 0 && (
            <tr>
              <td colSpan={4} class="text-center text-gray-600 py-6">
                Empty directory — drop files to upload
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {showNewFolder && (
        <div
          class="fixed inset-0 bg-black/60 flex items-center justify-center z-40"
          onClick={() => setShowNewFolder(false)}
        >
          <div
            class="bg-gray-900 border border-gray-700 rounded-lg p-6 w-80"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 class="font-bold mb-3">New Folder</h2>
            <input
              class="w-full bg-gray-800 border border-gray-700 rounded px-3 py-2 mb-3"
              placeholder="folder-name"
              value={folderName}
              onInput={(e) =>
                setFolderName((e.target as HTMLInputElement).value)}
            />
            <div class="flex gap-2 justify-end">
              <button
                type="button"
                class="text-gray-400"
                onClick={() => setShowNewFolder(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                class="bg-emerald-600 rounded px-3 py-1.5 disabled:bg-gray-700"
                disabled={!folderName}
                onClick={async () => {
                  try {
                    await unwrap(
                      await api.api.servers[":id"].files.folder.$post({
                        param: { id: serverId },
                        json: { path: `${cwd ? `${cwd}/` : ""}${folderName}` },
                      }),
                    );
                    setShowNewFolder(false);
                    setFolderName("");
                    refresh();
                  } catch (err) {
                    toast((err as Error).message, "error");
                  }
                }}
              >
                Create
              </button>
            </div>
          </div>
        </div>
      )}

      {editFile && (
        <div
          class="fixed inset-0 bg-black/60 flex items-center justify-center z-40"
          onClick={() => setEditFile(null)}
        >
          <div
            class="bg-gray-900 border border-gray-700 rounded-lg p-4 w-[42rem] max-w-full"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 class="font-bold mb-2 text-sm">{editFile.path}</h2>
            <textarea
              class="w-full h-96 bg-black border border-gray-700 rounded font-mono text-xs p-3"
              value={editFile.content}
              onInput={(e) =>
                setEditFile({
                  ...editFile,
                  content: (e.target as HTMLTextAreaElement).value,
                })}
            />
            <div class="flex gap-2 justify-end mt-2">
              <button
                type="button"
                class="text-gray-400"
                onClick={() => setEditFile(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                class="bg-emerald-600 rounded px-3 py-1.5"
                onClick={saveEditor}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
