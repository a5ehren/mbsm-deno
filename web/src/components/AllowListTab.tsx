import { useEffect, useState } from "preact/hooks";
import { api, untyped, unwrap } from "../api.ts";
import { useToast } from "./Layout.tsx";
import { FieldLabel } from "./FieldTooltip.tsx";

interface AllowlistEntry {
  name: string;
  xuid?: string;
  ignoresPlayerLimit: boolean;
}

interface ManagedUser {
  id: string;
  gamertag: string;
  xuid: string | null;
}

const inputCls =
  "bg-gray-800 border border-gray-700 rounded px-2.5 py-1.5 text-sm text-gray-100 focus:outline-none focus:border-emerald-600";

export function AllowListTab({ serverId }: { serverId: string }) {
  const [entries, setEntries] = useState<AllowlistEntry[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [managedUsers, setManagedUsers] = useState<ManagedUser[]>([]);
  const [addName, setAddName] = useState("");
  const [addXuid, setAddXuid] = useState("");
  const [selectedUser, setSelectedUser] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const refresh = async () => {
    try {
      const [aRes, uRes] = await Promise.all([
        api.api.servers[":id"].allowlist.$get({ param: { id: serverId } }),
        api.api.users.$get(),
      ]);
      const a = await unwrap<
        { allowListEnabled: boolean; entries: AllowlistEntry[] }
      >(aRes);
      const u = await unwrap<{ users: ManagedUser[] }>(uRes);
      setEntries(a.entries);
      setEnabled(a.allowListEnabled);
      setManagedUsers(u.users);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refresh();
  }, [serverId]);

  const save = async (next: AllowlistEntry[]) => {
    setBusy(true);
    try {
      const res = await api.api.servers[":id"].allowlist.$put({
        param: { id: serverId },
        json: { entries: next },
      });
      const body = await unwrap<
        { entries: AllowlistEntry[]; reloaded: boolean }
      >(res);
      setEntries(body.entries);
      setDirty(false);
      toast(body.reloaded ? "Saved — reloaded live" : "Saved");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const sync = async (mode: "replace" | "merge") => {
    if (
      mode === "replace" &&
      !confirm("Replace this server's allowlist.json with your default users?")
    ) return;
    try {
      const res = await (untyped(
        api.api.servers[":id"].allowlist.sync.$post,
      ) as unknown as (args: {
        param: { id: string };
        json: { mode: string; syncPermissions: boolean };
      }) => ReturnType<
        typeof api.api.servers[":id"]["allowlist"]["sync"]["$post"]
      >)({
        param: { id: serverId },
        json: { mode, syncPermissions: true },
      });
      const body = await unwrap<
        { result: { count: number; reloaded: boolean } }
      >(res);
      toast(
        `Synced ${body.result.count} entr(ies)${
          body.result.reloaded ? " — reloaded live" : ""
        }`,
      );
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const addManual = () => {
    const name = addName.trim();
    if (!name) return;
    if (entries.some((e) => e.name.toLowerCase() === name.toLowerCase())) {
      toast("Player already on the allowlist", "error");
      return;
    }
    const next = [...entries, {
      name,
      ...(addXuid.trim() ? { xuid: addXuid.trim() } : {}),
      ignoresPlayerLimit: false,
    }];
    setEntries(next);
    setDirty(true);
    save(next);
    setAddName("");
    setAddXuid("");
  };

  const addFromUsers = () => {
    const user = managedUsers.find((u) => u.id === selectedUser);
    if (!user) return;
    if (
      entries.some((e) => e.name.toLowerCase() === user.gamertag.toLowerCase())
    ) {
      toast("Player already on the allowlist", "error");
      return;
    }
    const next = [...entries, {
      name: user.gamertag,
      ...(user.xuid ? { xuid: user.xuid } : {}),
      ignoresPlayerLimit: false,
    }];
    setEntries(next);
    setDirty(true);
    save(next);
  };

  const toggleBypass = (entry: AllowlistEntry) => {
    const next = entries.map((e) =>
      e.name.toLowerCase() === entry.name.toLowerCase()
        ? { ...e, ignoresPlayerLimit: !e.ignoresPlayerLimit }
        : e
    );
    setEntries(next);
    save(next);
  };

  const remove = (entry: AllowlistEntry) => {
    const next = entries.filter((e) =>
      e.name.toLowerCase() !== entry.name.toLowerCase()
    );
    setEntries(next);
    save(next);
  };

  return (
    <div class="max-w-3xl flex flex-col gap-4">
      <div class="flex items-center gap-3 flex-wrap">
        <h3 class="font-semibold">Server Allow-List</h3>
        <span
          class={`text-xs px-2 py-0.5 rounded ${
            enabled
              ? "bg-emerald-900 text-emerald-300"
              : "bg-yellow-900 text-yellow-300"
          }`}
        >
          {enabled
            ? "allow-list=true enforced"
            : "allow-list=false — everyone can join"}
        </span>
        <div class="flex-1" />
        <button
          type="button"
          class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 py-1"
          onClick={() => sync("merge")}
        >
          Sync Defaults (Merge)
        </button>
        <button
          type="button"
          class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
          onClick={() => sync("replace")}
        >
          Sync Defaults (Replace)
        </button>
      </div>
      {!enabled && (
        <div class="text-xs text-yellow-300/80 bg-yellow-900/20 border border-yellow-900 rounded px-3 py-2">
          The allowlist file is written but not enforced — enable{" "}
          <code>allow-list=true</code>{" "}
          in the Config tab or via the Users page sync to enforce it.
        </div>
      )}

      <div class="flex gap-2 flex-wrap items-end">
        <div class="flex flex-col gap-1">
          <FieldLabel
            label="Add from Users directory"
            hint="Pick a player saved in your global Users directory."
          />
          <div class="flex gap-1.5">
            <select
              class={inputCls}
              value={selectedUser}
              onChange={(e) =>
                setSelectedUser((e.target as HTMLSelectElement).value)}
            >
              <option value="">Select user…</option>
              {managedUsers.map((u) => (
                <option key={u.id} value={u.id}>{u.gamertag}</option>
              ))}
            </select>
            <button
              type="button"
              class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 disabled:bg-gray-700"
              disabled={!selectedUser}
              onClick={addFromUsers}
            >
              Add
            </button>
          </div>
        </div>
        <div class="flex flex-col gap-1">
          <FieldLabel
            label="Or add manually"
            hint="Gamertag (required) and optional numeric XUID."
          />
          <div class="flex gap-1.5">
            <input
              class={`${inputCls} w-32`}
              placeholder="Gamertag"
              value={addName}
              onInput={(e) => setAddName((e.target as HTMLInputElement).value)}
            />
            <input
              class={`${inputCls} w-32 font-mono`}
              placeholder="XUID (optional)"
              value={addXuid}
              onInput={(e) => setAddXuid((e.target as HTMLInputElement).value)}
            />
            <button
              type="button"
              class="text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 disabled:bg-gray-700"
              disabled={!addName.trim() || busy}
              onClick={addManual}
            >
              Add
            </button>
          </div>
        </div>
      </div>

      <table class="w-full text-sm">
        <thead>
          <tr class="text-left text-xs text-gray-500 border-b border-gray-800">
            <th class="py-1">Gamertag</th>
            <th>XUID</th>
            <th>Bypass Limit</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.name} class="border-b border-gray-800/50">
              <td class="py-1.5">{e.name}</td>
              <td class="font-mono text-xs text-gray-400">{e.xuid ?? "—"}</td>
              <td>
                <input
                  type="checkbox"
                  checked={e.ignoresPlayerLimit}
                  onChange={() =>
                    toggleBypass(e)}
                />
              </td>
              <td class="text-right">
                <button
                  type="button"
                  class="text-[10px] bg-red-800 hover:bg-red-700 rounded px-1.5 py-0.5"
                  onClick={() =>
                    remove(e)}
                >
                  Remove
                </button>
              </td>
            </tr>
          ))}
          {entries.length === 0 && (
            <tr>
              <td colSpan={4} class="text-center text-gray-600 py-6">
                Allowlist is empty
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {dirty && <div class="text-xs text-gray-500">Saving…</div>}
    </div>
  );
}
