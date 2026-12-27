import { useEffect, useMemo, useState } from "preact/hooks";
import { api, unwrap } from "../api.ts";
import { useToast } from "../components/Layout.tsx";
import { FieldLabel } from "../components/FieldTooltip.tsx";

interface ManagedUser {
  id: string;
  gamertag: string;
  xuid: string | null;
  defaultAllowlist: boolean;
  ignoresPlayerLimit: boolean;
  defaultPermission: "visitor" | "member" | "operator";
  notes: string;
}

interface ServerInfo {
  id: string;
  name: string;
}

interface SyncResult {
  serverId: string;
  serverName: string;
  count: number;
  permissionsCount: number;
  reloaded: boolean;
  error?: string;
}

const inputCls =
  "bg-gray-800 border border-gray-700 rounded px-2.5 py-1.5 text-sm text-gray-100 focus:outline-none focus:border-emerald-600";

export function UsersPage() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [servers, setServers] = useState<ServerInfo[]>([]);
  const [search, setSearch] = useState("");
  const toast = useToast();

  // add form
  const [gamertag, setGamertag] = useState("");
  const [xuid, setXuid] = useState("");
  const [role, setRole] = useState<"visitor" | "member" | "operator">("member");
  const [inAllowlist, setInAllowlist] = useState(true);
  const [bypassLimit, setBypassLimit] = useState(false);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");

  // sync form
  const [syncMode, setSyncMode] = useState<"replace" | "merge">("replace");
  const [syncPerms, setSyncPerms] = useState(true);
  const [enableAllowList, setEnableAllowList] = useState(false);
  const [selectedServers, setSelectedServers] = useState<Set<string>>(
    new Set(),
  );
  const [syncResults, setSyncResults] = useState<SyncResult[]>([]);

  const refresh = async () => {
    try {
      const [uRes, sRes] = await Promise.all([
        api.api.users.$get(),
        api.api.servers.$get(),
      ]);
      const u = await unwrap<{ users: ManagedUser[] }>(uRes);
      const s = await unwrap<{ servers: ServerInfo[] }>(sRes);
      setUsers(u.users);
      setServers(s.servers);
      setSelectedServers((prev) => {
        if (prev.size > 0 || s.servers.length === 0) return prev;
        return new Set(s.servers.map((x) => x.id));
      });
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const filtered = useMemo(
    () =>
      users.filter((u) =>
        u.gamertag.toLowerCase().includes(search.toLowerCase())
      ),
    [users, search],
  );

  const counts = useMemo(() => ({
    total: users.length,
    allowlist: users.filter((u) => u.defaultAllowlist).length,
    operators: users.filter((u) => u.defaultPermission === "operator").length,
  }), [users]);

  const lookupXuid = async () => {
    if (!gamertag) return;
    try {
      const res = await api.api.users.lookup.$post({ json: { gamertag } });
      const body = await unwrap<{ xuid: string | null }>(res);
      if (body.xuid) {
        setXuid(body.xuid);
        toast(`XUID resolved: ${body.xuid}`);
      } else {
        toast("Could not resolve XUID — the player may not exist", "error");
      }
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const addUser = async () => {
    if (!gamertag.trim()) return;
    setBusy(true);
    try {
      await unwrap(
        await api.api.users.$post({
          json: {
            gamertag: gamertag.trim(),
            xuid: xuid || null,
            resolveXuid: !xuid,
            defaultAllowlist: inAllowlist,
            ignoresPlayerLimit: bypassLimit,
            defaultPermission: role,
            notes,
          },
        }),
      );
      toast(`${gamertag} added`);
      setGamertag("");
      setXuid("");
      setNotes("");
      setBypassLimit(false);
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const bulkImport = async () => {
    const entries = bulkText.split("\n").map((l) => l.trim()).filter(Boolean)
      .map((line) => {
        const [tag, x] = line.split(":");
        return {
          gamertag: tag.trim(),
          ...(x?.trim() ? { xuid: x.trim() } : {}),
        };
      });
    if (!entries.length) return;
    try {
      const res = await api.api.users.bulk.$post({ json: { entries } });
      const body = await unwrap<
        {
          created: ManagedUser[];
          skipped: { gamertag: string; reason: string }[];
        }
      >(res);
      toast(
        `Imported ${body.created.length} user(s)${
          body.skipped.length ? `, skipped ${body.skipped.length}` : ""
        }`,
      );
      setBulkText("");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const patchUser = async (id: string, patch: Record<string, unknown>) => {
    try {
      await unwrap(
        await api.api.users[":id"].$put({ param: { id }, json: patch }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const resolveXuid = async (id: string) => {
    try {
      await unwrap(
        await api.api.users[":id"]["resolve-xuid"].$post({ param: { id } }),
      );
      toast("XUID resolved");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deleteUser = async (user: ManagedUser) => {
    if (!confirm(`Delete ${user.gamertag} from the users directory?`)) return;
    try {
      await unwrap(
        await api.api.users[":id"].$delete({ param: { id: user.id } }),
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const runSync = async (serverIds?: string[]) => {
    try {
      const res = await api.api.users.sync.$post({
        json: {
          mode: syncMode,
          syncPermissions: syncPerms,
          enableAllowList,
          ...(serverIds ? { serverIds } : {}),
        },
      });
      const body = await unwrap<{ results: SyncResult[] }>(res);
      setSyncResults(body.results);
      const failed = body.results.filter((r) => r.error);
      if (failed.length) {
        toast(`${failed.length} server(s) failed to sync`, "error");
      } else toast("Default allow-list synced");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  return (
    <div class="flex flex-col gap-5">
      <div class="flex items-center gap-3 flex-wrap">
        <h1 class="text-2xl font-bold">Users</h1>
        <span class="text-xs bg-gray-800 text-gray-300 px-2 py-1 rounded">
          {counts.total} total
        </span>
        <span class="text-xs bg-emerald-900 text-emerald-300 px-2 py-1 rounded">
          {counts.allowlist} in default allow-list
        </span>
        <span class="text-xs bg-purple-900 text-purple-300 px-2 py-1 rounded">
          {counts.operators} operators
        </span>
      </div>

      {/* ADD PLAYER */}
      <section class="bg-gray-900 border border-gray-800 rounded-lg p-4">
        <h3 class="font-semibold mb-3">Add Player</h3>
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div class="flex flex-col gap-1">
            <FieldLabel
              label="Gamertag"
              hint="Xbox gamertag of the player (case-insensitive unique)."
            />
            <div class="flex gap-1.5">
              <input
                class={`${inputCls} flex-1`}
                value={gamertag}
                placeholder="e.g. Steve"
                onInput={(e) =>
                  setGamertag((e.target as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 whitespace-nowrap"
                disabled={!gamertag}
                onClick={lookupXuid}
              >
                Lookup XUID
              </button>
            </div>
          </div>
          <div class="flex flex-col gap-1">
            <FieldLabel
              label="XUID"
              hint="Numeric Xbox user id. Leave blank to auto-resolve via mcprofile.io when adding."
              defaultHint="auto-resolve"
            />
            <input
              class={`${inputCls} font-mono`}
              value={xuid}
              placeholder="optional"
              onInput={(e) => setXuid((e.target as HTMLInputElement).value)}
            />
          </div>
          <div class="flex flex-col gap-1">
            <FieldLabel
              label="Default Role"
              hint="Permission written to permissions.json for operators/visitors when syncing. Members are implicit and not written."
              defaultHint="member"
            />
            <select
              class={inputCls}
              value={role}
              onChange={(e) =>
                setRole((e.target as HTMLSelectElement).value as typeof role)}
            >
              <option value="member">member</option>
              <option value="operator">operator</option>
              <option value="visitor">visitor</option>
            </select>
          </div>
          <label class="flex items-center gap-2 text-sm text-gray-300">
            <input
              type="checkbox"
              checked={inAllowlist}
              onChange={(e) =>
                setInAllowlist((e.target as HTMLInputElement).checked)}
            />
            <FieldLabel
              label="Include in default allow-list"
              asSpan
              hint="When syncing, this player is written into allowlist.json on your servers."
              defaultHint="true"
            />
          </label>
          <label class="flex items-center gap-2 text-sm text-gray-300">
            <input
              type="checkbox"
              checked={bypassLimit}
              onChange={(e) =>
                setBypassLimit((e.target as HTMLInputElement).checked)}
            />
            <FieldLabel
              label="Bypass player limit"
              asSpan
              hint="ignoresPlayerLimit in allowlist.json — may join even when the server is full."
              defaultHint="false"
            />
          </label>
          <div class="flex flex-col gap-1">
            <FieldLabel
              label="Notes"
              hint="Freeform notes, only visible here."
            />
            <input
              class={inputCls}
              value={notes}
              onInput={(e) => setNotes((e.target as HTMLInputElement).value)}
            />
          </div>
        </div>
        <div class="flex items-center gap-3 mt-3">
          <button
            type="button"
            class="bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-700 rounded px-4 py-1.5 text-sm"
            disabled={!gamertag.trim() || busy}
            onClick={addUser}
          >
            Add User
          </button>
          <button
            type="button"
            class="text-xs text-gray-400 hover:text-white"
            onClick={() => setBulkOpen(!bulkOpen)}
          >
            {bulkOpen ? "▾ Bulk Import" : "▸ Bulk Import"}
          </button>
        </div>
        {bulkOpen && (
          <div class="mt-3">
            <FieldLabel
              label="Bulk import"
              hint="One player per line: Gamertag or Gamertag:XUID. Duplicates are skipped without aborting."
            />
            <textarea
              class={`${inputCls} w-full h-28 font-mono text-xs mt-1`}
              value={bulkText}
              placeholder="One per line: Steve or Alex:2533274790390000"
              onInput={(e) =>
                setBulkText((e.target as HTMLTextAreaElement).value)}
            />
            <button
              type="button"
              class="mt-2 text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-3 py-1.5"
              disabled={!bulkText.trim()}
              onClick={bulkImport}
            >
              Import Users
            </button>
          </div>
        )}
      </section>

      {/* USERS TABLE */}
      <section class="bg-gray-900 border border-gray-800 rounded-lg p-4">
        <div class="flex items-center justify-between mb-3">
          <h3 class="font-semibold">Managed Users</h3>
          <input
            class={`${inputCls} w-48`}
            placeholder="Search…"
            value={search}
            onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
          />
        </div>
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs text-gray-500 border-b border-gray-800">
              <th class="py-1">Gamertag</th>
              <th>XUID</th>
              <th>Allow-List</th>
              <th>Bypass</th>
              <th>Role</th>
              <th>Notes</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((u) => (
              <tr key={u.id} class="border-b border-gray-800/50">
                <td class="py-1.5 font-medium">{u.gamertag}</td>
                <td>
                  {u.xuid
                    ? (
                      <span class="font-mono text-xs text-gray-400">
                        {u.xuid}
                      </span>
                    )
                    : (
                      <button
                        type="button"
                        class="text-xs text-emerald-400 hover:underline"
                        onClick={() => resolveXuid(u.id)}
                      >
                        Resolve
                      </button>
                    )}
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={u.defaultAllowlist}
                    onChange={(e) =>
                      patchUser(u.id, {
                        defaultAllowlist:
                          (e.target as HTMLInputElement).checked,
                      })}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    checked={u.ignoresPlayerLimit}
                    onChange={(e) =>
                      patchUser(u.id, {
                        ignoresPlayerLimit:
                          (e.target as HTMLInputElement).checked,
                      })}
                  />
                </td>
                <td>
                  <select
                    class="bg-gray-800 border border-gray-700 rounded px-1.5 py-0.5 text-xs"
                    value={u.defaultPermission}
                    onChange={(e) =>
                      patchUser(u.id, {
                        defaultPermission:
                          (e.target as HTMLSelectElement).value,
                      })}
                  >
                    <option value="visitor">visitor</option>
                    <option value="member">member</option>
                    <option value="operator">operator</option>
                  </select>
                </td>
                <td
                  class="text-xs text-gray-500 max-w-32 truncate"
                  title={u.notes}
                >
                  {u.notes}
                </td>
                <td>
                  <button
                    type="button"
                    class="text-[10px] bg-red-800 hover:bg-red-700 rounded px-1.5 py-0.5"
                    onClick={() => deleteUser(u)}
                  >
                    Del
                  </button>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} class="text-center text-gray-600 py-6">
                  No users yet
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {/* SYNC CARD */}
      <section class="bg-gray-900 border border-gray-800 rounded-lg p-4">
        <h3 class="font-semibold mb-3">Sync Default Allow-List to Servers</h3>
        <div class="flex flex-col gap-3">
          <div class="flex items-center gap-4 flex-wrap">
            <label class="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="syncmode"
                checked={syncMode === "replace"}
                onChange={() => setSyncMode("replace")}
              />
              <FieldLabel
                label="Replace allowlist.json"
                asSpan
                hint="Overwrite each server's allowlist.json entirely with your default users."
                defaultHint="replace"
              />
            </label>
            <label class="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="syncmode"
                checked={syncMode === "merge"}
                onChange={() => setSyncMode("merge")}
              />
              <FieldLabel
                label="Merge into allowlist.json"
                asSpan
                hint="Add/update default users while keeping server-specific entries already on each server."
              />
            </label>
          </div>
          <div class="flex items-center gap-4 flex-wrap">
            <label class="flex items-center gap-2 text-sm text-gray-300">
              <input
                type="checkbox"
                checked={syncPerms}
                onChange={(e) =>
                  setSyncPerms((e.target as HTMLInputElement).checked)}
              />
              <FieldLabel
                label="Also sync operator/visitor permissions.json"
                asSpan
                hint="Writes permissions.json entries for users whose default role is operator or visitor (requires a known XUID)."
                defaultHint="true"
              />
            </label>
            <label class="flex items-center gap-2 text-sm text-gray-300">
              <input
                type="checkbox"
                checked={enableAllowList}
                onChange={(e) =>
                  setEnableAllowList((e.target as HTMLInputElement).checked)}
              />
              <FieldLabel
                label="Enable allow-list=true in server.properties"
                asSpan
                hint="Also enforce the allowlist by setting allow-list=true. Requires a restart on already-running servers to take effect."
                defaultHint="false"
              />
            </label>
          </div>
          <div class="flex flex-wrap gap-2">
            {servers.map((s) => (
              <label
                key={s.id}
                class={`text-xs px-2 py-1 rounded border cursor-pointer ${
                  selectedServers.has(s.id)
                    ? "border-emerald-600 bg-emerald-900/30 text-emerald-200"
                    : "border-gray-700 text-gray-400"
                }`}
              >
                <input
                  type="checkbox"
                  class="hidden"
                  checked={selectedServers.has(s.id)}
                  onChange={(e) => {
                    const next = new Set(selectedServers);
                    if ((e.target as HTMLInputElement).checked) {
                      next.add(
                        s.id,
                      );
                    } else next.delete(s.id);
                    setSelectedServers(next);
                  }}
                />
                {s.name}
              </label>
            ))}
            {servers.length === 0 && (
              <span class="text-xs text-gray-600">No servers yet</span>
            )}
          </div>
          <div class="flex gap-2">
            <button
              type="button"
              class="bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-700 rounded px-3 py-1.5 text-sm"
              disabled={selectedServers.size === 0}
              onClick={() => runSync([...selectedServers])}
            >
              Apply to Selected Servers
            </button>
            <button
              type="button"
              class="bg-gray-700 hover:bg-gray-600 disabled:bg-gray-800 rounded px-3 py-1.5 text-sm"
              disabled={servers.length === 0}
              onClick={() => runSync()}
            >
              Apply to All Servers
            </button>
          </div>
          {syncResults.length > 0 && (
            <div class="flex flex-wrap gap-2 mt-1">
              {syncResults.map((r) => (
                <span
                  key={r.serverId}
                  class={`text-xs px-2 py-1 rounded ${
                    r.error
                      ? "bg-red-900 text-red-200"
                      : "bg-gray-800 text-gray-300"
                  }`}
                  title={r.error ?? ""}
                >
                  {r.serverName}: {r.error
                    ? "error"
                    : `Synced ${r.count} · ${
                      r.reloaded ? "reloaded" : "stopped"
                    }`}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
