import { useEffect, useRef, useState } from "preact/hooks";
import { api, ApiError, unwrap, useConsoleSocket } from "../api.ts";
import { useToast } from "./Layout.tsx";

interface Player {
  name: string;
  xuid?: string;
}

export function ConsoleTab(
  { serverId, running }: { serverId: string; running: boolean },
) {
  const { lines, mode, sendCommand, clear } = useConsoleSocket(
    serverId,
    running,
  );
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [autoScroll, setAutoScroll] = useState(true);
  const [players, setPlayers] = useState<Player[]>([]);
  const termRef = useRef<HTMLDivElement>(null);
  const toast = useToast();

  useEffect(() => {
    if (autoScroll && termRef.current) {
      termRef.current.scrollTop = termRef.current.scrollHeight;
    }
  }, [lines, autoScroll]);

  const refreshPlayers = async () => {
    try {
      const res = await api.api.servers[":id"].players.$get({
        param: { id: serverId },
      });
      const body = await unwrap<{ players: Player[] }>(res);
      setPlayers(body.players);
    } catch {
      // server offline etc.
    }
  };

  useEffect(() => {
    if (running) refreshPlayers();
  }, [serverId, running]);

  const submit = async () => {
    const cmd = input.trim();
    if (!cmd) return;
    setHistory((h) => [...h, cmd]);
    setHistIdx(-1);
    setInput("");
    await sendCommand(cmd);
    setTimeout(refreshPlayers, 800);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (history.length) {
        const idx = histIdx === -1
          ? history.length - 1
          : Math.max(0, histIdx - 1);
        setHistIdx(idx);
        setInput(history[idx]);
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (histIdx !== -1) {
        const idx = histIdx + 1;
        if (idx >= history.length) {
          setHistIdx(-1);
          setInput("");
        } else {
          setHistIdx(idx);
          setInput(history[idx]);
        }
      }
    }
  };

  const playerAction = async (
    name: string,
    action: "kick" | "ban" | "op" | "deop",
  ) => {
    try {
      const endpoint = api.api.servers[":id"].players[":name"][action];
      const res = action === "kick" || action === "ban"
        ? await (endpoint as typeof api.api.servers[":id"]["players"][":name"][
          "kick"
        ]).$post({
          param: { id: serverId, name },
          json: {},
        })
        : await (endpoint as typeof api.api.servers[":id"]["players"][":name"][
          "op"
        ]).$post({
          param: { id: serverId, name },
        });
      await unwrap(res);
      toast(`${action} sent for ${name}`);
      setTimeout(refreshPlayers, 800);
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  return (
    <div class="grid gap-4 lg:grid-cols-[1fr_260px]">
      <div>
        <div class="flex items-center gap-3 mb-2 text-xs text-gray-400">
          <span
            class={`px-2 py-0.5 rounded ${
              mode === "ws"
                ? "bg-emerald-900 text-emerald-300"
                : mode === "polling"
                ? "bg-yellow-900 text-yellow-300"
                : "bg-gray-800"
            }`}
          >
            {mode === "ws"
              ? "WebSocket"
              : mode === "polling"
              ? "HTTP polling"
              : "disconnected"}
          </span>
          <label class="flex items-center gap-1">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) =>
                setAutoScroll((e.target as HTMLInputElement).checked)}
            />
            auto-scroll
          </label>
          <button type="button" class="hover:text-white" onClick={clear}>
            clear
          </button>
        </div>
        <div
          ref={termRef}
          class="bg-black border border-gray-800 rounded font-mono text-xs p-3 h-96 overflow-y-auto whitespace-pre-wrap"
        >
          {lines.map((l, i) => (
            <div
              key={i}
              class={l.kind === "error"
                ? "text-red-400"
                : l.kind === "result"
                ? "text-cyan-300"
                : "text-gray-300"}
            >
              {l.text}
            </div>
          ))}
          {lines.length === 0 && (
            <div class="text-gray-600">
              {running ? "Waiting for output…" : "Server is not running"}
            </div>
          )}
        </div>
        <div class="flex gap-2 mt-2">
          <input
            class="flex-1 bg-gray-800 border border-gray-700 rounded px-3 py-2 font-mono text-sm"
            placeholder={running
              ? "Type a command…"
              : "Start the server to send commands"}
            value={input}
            disabled={!running}
            onInput={(e) => setInput((e.target as HTMLInputElement).value)}
            onKeyDown={onKey}
          />
          <button
            type="button"
            class="bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-700 rounded px-4"
            disabled={!running || !input.trim()}
            onClick={submit}
          >
            Send
          </button>
        </div>
      </div>

      <div class="bg-gray-900 border border-gray-800 rounded-lg p-3 h-fit">
        <div class="flex items-center justify-between mb-2">
          <h3 class="font-semibold text-sm">
            Online Players ({players.length})
          </h3>
          <button
            type="button"
            class="text-xs text-gray-400 hover:text-white"
            onClick={refreshPlayers}
          >
            ↻
          </button>
        </div>
        {players.length === 0 && (
          <div class="text-xs text-gray-500">No players online</div>
        )}
        {players.map((p) => (
          <div key={p.name} class="border-b border-gray-800 py-2 last:border-0">
            <div class="flex items-center gap-1.5">
              <span class="text-sm">{p.name}</span>
              {p.xuid && (
                <span
                  class="text-[10px] bg-gray-800 text-gray-400 px-1 rounded"
                  title={`XUID ${p.xuid}`}
                >
                  xuid
                </span>
              )}
            </div>
            <div class="flex gap-1 mt-1">
              <button
                type="button"
                class="text-[10px] bg-yellow-800 hover:bg-yellow-700 rounded px-1.5 py-0.5"
                onClick={() =>
                  playerAction(p.name, "kick")}
              >
                Kick
              </button>
              <button
                type="button"
                class="text-[10px] bg-red-800 hover:bg-red-700 rounded px-1.5 py-0.5"
                onClick={() =>
                  playerAction(p.name, "ban")}
              >
                Ban
              </button>
              <button
                type="button"
                class="text-[10px] bg-emerald-800 hover:bg-emerald-700 rounded px-1.5 py-0.5"
                onClick={() => playerAction(p.name, "op")}
              >
                Op
              </button>
              <button
                type="button"
                class="text-[10px] bg-gray-700 hover:bg-gray-600 rounded px-1.5 py-0.5"
                onClick={() => playerAction(p.name, "deop")}
              >
                Deop
              </button>
              <button
                type="button"
                class="text-[10px] bg-blue-800 hover:bg-blue-700 rounded px-1.5 py-0.5"
                title="Save player to the global Users directory"
                onClick={async () => {
                  try {
                    await unwrap(
                      await api.api.users.$post({
                        json: {
                          gamertag: p.name,
                          xuid: p.xuid ?? null,
                          resolveXuid: !p.xuid,
                          defaultAllowlist: true,
                        },
                      }),
                    );
                    toast(`${p.name} saved to Users`);
                  } catch (err) {
                    if (err instanceof ApiError && err.status === 409) {
                      toast(`${p.name} is already in Users`, "error");
                    } else {
                      toast((err as Error).message, "error");
                    }
                  }
                }}
              >
                + Users
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
