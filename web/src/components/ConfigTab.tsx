import { useEffect, useState } from "preact/hooks";
import { api, unwrap } from "../api.ts";
import { navigate } from "../router.ts";
import { useToast } from "./Layout.tsx";

interface ServerView {
  id: string;
  name: string;
  version: string;
  memory_mb: number;
  game_port: number;
  transport: string;
  containerConfig?: {
    imageTag: string;
    restartPolicy: string;
    nofileLimit?: number;
    publicIp?: string;
    env: Record<string, string>;
  };
  [key: string]: unknown;
}

export function ConfigTab({ serverId, server, onChanged }: {
  serverId: string;
  server: ServerView;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(server.name);
  const [version, setVersion] = useState(server.version);
  const [memory, setMemory] = useState(String(server.memory_mb));
  const [port, setPort] = useState(String(server.game_port));
  const [transport, setTransport] = useState(server.transport);
  const [props, setProps] = useState<Record<string, string>>({});
  const [hcMode, setHcMode] = useState<"auto" | "custom" | "disabled">("auto");
  const [hcTest, setHcTest] = useState("");
  const [hcInterval, setHcInterval] = useState("30");
  const [hcTimeout, setHcTimeout] = useState("10");
  const [hcRetries, setHcRetries] = useState("3");
  const [hcStartPeriod, setHcStartPeriod] = useState("60");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const [advIp, setAdvIp] = useState(server.containerConfig?.publicIp ?? "");
  const [nofile, setNofile] = useState(
    String(server.containerConfig?.nofileLimit ?? 65536),
  );
  const [globalIp, setGlobalIp] = useState("");
  const [requestHostIp, setRequestHostIp] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [cfgRes, hcRes, settingsRes] = await Promise.all([
          api.api.servers[":id"].config.$get({ param: { id: serverId } }),
          api.api.servers[":id"].healthcheck.$get({ param: { id: serverId } }),
          api.api.settings.$get(),
        ]);
        try {
          if (settingsRes.ok) {
            const sBody = (await settingsRes.json()) as {
              settings: { public_ip?: string };
              requestHostIp: string | null;
            };
            setGlobalIp(sBody.settings.public_ip ?? "");
            setRequestHostIp(sBody.requestHostIp ?? null);
          }
        } catch {
          // ignore
        }
        const cfg = await unwrap<{ properties: Record<string, string> }>(
          cfgRes,
        );
        setProps(cfg.properties);
        const hc = await unwrap<{
          healthcheck: {
            mode: "auto" | "custom" | "disabled";
            test?: string | string[];
            interval: number;
            timeout: number;
            retries: number;
            startPeriod: number;
          };
        }>(hcRes);
        setHcMode(hc.healthcheck.mode);
        setHcTest(
          typeof hc.healthcheck.test === "string" ? hc.healthcheck.test : "",
        );
        setHcInterval(String(hc.healthcheck.interval));
        setHcTimeout(String(hc.healthcheck.timeout));
        setHcRetries(String(hc.healthcheck.retries));
        setHcStartPeriod(String(hc.healthcheck.startPeriod));
      } catch {
        // ignore
      }
    })();
  }, [serverId]);

  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      onChanged();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const inputCls =
    "bg-gray-800 border border-gray-700 rounded px-3 py-1.5 text-sm w-full";
  const rowCls = "flex items-center gap-2";
  const labelCls = "w-40 text-sm text-gray-400";
  const btnCls =
    "text-xs bg-emerald-700 hover:bg-emerald-600 rounded px-2 py-1";

  const setProp = (key: string, value: string) =>
    setProps((p) => ({ ...p, [key]: value }));

  return (
    <div class="flex flex-col gap-6 max-w-2xl">
      <section>
        <h3 class="font-semibold mb-2">General</h3>
        <div class="flex flex-col gap-2">
          <div class={rowCls}>
            <span class={labelCls}>Name</span>
            <input
              class={inputCls}
              value={name}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
            />
            <button
              type="button"
              class={btnCls}
              onClick={() =>
                run(() =>
                  api.api.servers[":id"].rename.$post({
                    param: { id: serverId },
                    json: { name },
                  }).then((r) => unwrap(r)), "Renamed — container recreated")}
            >
              Apply
            </button>
          </div>
          <div class={rowCls}>
            <span class={labelCls}>Version</span>
            <input
              class={inputCls}
              value={version}
              onInput={(e) => setVersion((e.target as HTMLInputElement).value)}
              placeholder="LATEST"
            />
            <button
              type="button"
              class={btnCls}
              onClick={() =>
                run(() =>
                  api.api.servers[":id"].version.$post({
                    param: { id: serverId },
                    json: { version },
                  }).then((r) => unwrap(r)), "Version updated")}
            >
              Apply
            </button>
          </div>
          <div class={rowCls}>
            <span class={labelCls}>Memory (MB)</span>
            <input
              class={inputCls}
              value={memory}
              onInput={(e) => setMemory((e.target as HTMLInputElement).value)}
            />
            <button
              type="button"
              class={btnCls}
              onClick={() =>
                run(() =>
                  api.api.servers[":id"].memory.$put({
                    param: { id: serverId },
                    json: { memoryMb: Number(memory) },
                  }).then((r) => unwrap(r)), "Memory updated")}
            >
              Apply
            </button>
          </div>
          <div class={rowCls}>
            <span class={labelCls}>Game port</span>
            <input
              class={inputCls}
              value={port}
              onInput={(e) => setPort((e.target as HTMLInputElement).value)}
            />
            <button
              type="button"
              class={btnCls}
              onClick={() =>
                run(() =>
                  api.api.servers[":id"].port.$put({
                    param: { id: serverId },
                    json: { gamePort: Number(port) },
                  }).then((r) => unwrap(r)), "Port updated")}
            >
              Apply
            </button>
          </div>
          <div class={rowCls}>
            <span class={labelCls}>Transport</span>
            <select
              class={inputCls}
              value={transport}
              onChange={(e) =>
                setTransport((e.target as HTMLSelectElement).value)}
            >
              <option value="nethernet">nethernet</option>
              <option value="raknet">raknet</option>
            </select>
            <button
              type="button"
              class={btnCls}
              onClick={() =>
                run(() =>
                  api.api.servers[":id"].transport.$put({
                    param: { id: serverId },
                    json: { transport: transport as "nethernet" | "raknet" },
                  }).then((r) => unwrap(r)), "Transport updated")}
            >
              Apply
            </button>
          </div>
        </div>
      </section>

      <section>
        <h3 class="font-semibold mb-2">Container & Network</h3>
        <div class="flex flex-col gap-2">
          <div class="flex flex-col gap-1">
            <div class={rowCls}>
              <span
                class={labelCls}
                title="Sets SERVER_PUBLIC_IP / server-public-ip for NetherNet — your Docker host's LAN IP for LAN play or public IPv4 for internet play. Empty inherits the global Settings value."
              >
                Advertised IP (LAN / Public IPv4)
              </span>
              <input
                class={inputCls}
                value={advIp}
                placeholder={globalIp
                  ? `Inherited: ${globalIp}`
                  : "Not set (enter LAN/public IP)"}
                onInput={(e) => setAdvIp((e.target as HTMLInputElement).value)}
              />
              <button
                type="button"
                class={btnCls}
                onClick={() =>
                  run(
                    () =>
                      api.api.servers[":id"]["container-config"].$put({
                        param: { id: serverId },
                        json: { publicIp: advIp.trim() },
                      }).then((r) => unwrap(r)),
                    "Advertised IP updated — container recreated",
                  )}
              >
                Save
              </button>
            </div>
            {requestHostIp && requestHostIp !== advIp &&
              requestHostIp !== globalIp && (
              <button
                type="button"
                class="self-start ml-40 text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-0.5 text-emerald-300"
                onClick={() => setAdvIp(requestHostIp)}
              >
                Use detected host IP ({requestHostIp})
              </button>
            )}
            {!advIp && globalIp && (
              <span class="ml-40 text-[10px] text-gray-500">
                Inherited from global Settings: {globalIp}
              </span>
            )}
          </div>
          <div class={rowCls}>
            <span
              class={labelCls}
              title="Docker RLIMIT_NOFILE soft/hard limit. 65536 prevents 'Failed to up file descriptor limit' on non-root servers; 0 inherits the daemon default."
            >
              File Descriptor Limit (nofile)
            </span>
            <input
              class={inputCls}
              type="number"
              value={nofile}
              onInput={(e) => setNofile((e.target as HTMLInputElement).value)}
            />
            <button
              type="button"
              class={btnCls}
              onClick={() =>
                run(
                  () =>
                    api.api.servers[":id"]["container-config"].$put({
                      param: { id: serverId },
                      json: { nofileLimit: Number(nofile) },
                    }).then((r) => unwrap(r)),
                  "nofile limit updated — container recreated",
                )}
            >
              Save
            </button>
          </div>
        </div>
      </section>

      <section>
        <h3 class="font-semibold mb-2">Healthcheck</h3>
        <div class="flex flex-col gap-2">
          <div class={rowCls}>
            <span class={labelCls}>Mode</span>
            <select
              class={inputCls}
              value={hcMode}
              onChange={(e) =>
                setHcMode(
                  (e.target as HTMLSelectElement).value as typeof hcMode,
                )}
            >
              <option value="auto">auto</option>
              <option value="custom">custom</option>
              <option value="disabled">disabled</option>
            </select>
          </div>
          {hcMode === "custom" && (
            <div class={rowCls}>
              <span class={labelCls}>Test command</span>
              <input
                class={inputCls}
                value={hcTest}
                onInput={(e) => setHcTest((e.target as HTMLInputElement).value)}
                placeholder="mc-monitor status-bedrock …"
              />
            </div>
          )}
          {hcMode !== "disabled" && (
            <div class="grid grid-cols-4 gap-2">
              {([
                ["Interval", hcInterval, setHcInterval],
                ["Timeout", hcTimeout, setHcTimeout],
                ["Retries", hcRetries, setHcRetries],
                ["Start period", hcStartPeriod, setHcStartPeriod],
              ] as const).map(([label, val, setter]) => (
                <label
                  key={label}
                  class="text-xs text-gray-400 flex flex-col gap-1"
                >
                  {label}
                  <input
                    class={inputCls}
                    value={val}
                    onInput={(e) =>
                      setter((e.target as HTMLInputElement).value)}
                  />
                </label>
              ))}
            </div>
          )}
          <div>
            <button
              type="button"
              class={btnCls}
              onClick={() =>
                run(
                  () =>
                    api.api.servers[":id"].healthcheck.$put({
                      param: { id: serverId },
                      json: {
                        mode: hcMode,
                        ...(hcMode === "custom" ? { test: hcTest } : {}),
                        interval: Number(hcInterval),
                        timeout: Number(hcTimeout),
                        retries: Number(hcRetries),
                        startPeriod: Number(hcStartPeriod),
                      },
                    }).then((r) => unwrap(r)),
                  "Healthcheck updated",
                )}
            >
              Apply healthcheck
            </button>
          </div>
        </div>
      </section>

      <section>
        <h3 class="font-semibold mb-2">server.properties</h3>
        <div class="flex flex-col gap-1.5">
          {Object.entries(props).map(([key, value]) => (
            <div key={key} class={rowCls}>
              <span
                class="w-56 text-xs font-mono text-gray-400 truncate"
                title={key}
              >
                {key}
              </span>
              <input
                class={inputCls}
                value={value}
                onInput={(e) =>
                  setProp(key, (e.target as HTMLInputElement).value)}
              />
            </div>
          ))}
          <div class="mt-2">
            <button
              type="button"
              class={btnCls}
              onClick={() =>
                run(
                  () =>
                    api.api.servers[":id"].config.$put({
                      param: { id: serverId },
                      json: { properties: props },
                    }).then((r) => unwrap(r)),
                  "Properties saved — container recreated",
                )}
            >
              Save properties
            </button>
          </div>
        </div>
      </section>

      <section class="border border-red-900 rounded-lg p-4">
        <h3 class="font-semibold text-red-400 mb-2">Danger Zone</h3>
        {!confirmDelete
          ? (
            <button
              type="button"
              class="text-xs bg-red-800 hover:bg-red-700 rounded px-2 py-1"
              onClick={() => setConfirmDelete(true)}
            >
              Delete server…
            </button>
          )
          : (
            <div class="flex flex-col gap-2">
              <label class="text-xs text-gray-400 flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={deleteData}
                  onChange={(e) =>
                    setDeleteData((e.target as HTMLInputElement).checked)}
                />
                Also delete world data & backups (cannot be undone)
              </label>
              <div class="flex gap-2">
                <button
                  type="button"
                  class="text-xs bg-red-700 hover:bg-red-600 rounded px-3 py-1.5 font-medium"
                  onClick={async () => {
                    try {
                      await unwrap(
                        await api.api.servers[":id"].$delete({
                          param: { id: serverId },
                          query: { deleteData: deleteData ? "true" : "false" },
                        }),
                      );
                      navigate("/");
                    } catch (err) {
                      toast((err as Error).message, "error");
                    }
                  }}
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  class="text-xs text-gray-400"
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
      </section>
    </div>
  );
}
