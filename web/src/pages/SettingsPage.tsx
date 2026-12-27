import { useEffect, useState } from "preact/hooks";
import { api, unwrap } from "../api.ts";
import { useToast } from "../components/Layout.tsx";

interface Settings {
  public_ip: string;
  udp_range_base: number;
  wg_home_ip?: string;
  wg_public_iface?: string;
  wg_interface?: string;
  [key: string]: unknown;
}

export function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [publicIp, setPublicIp] = useState("");
  const [udpBase, setUdpBase] = useState("");
  const [wgHomeIp, setWgHomeIp] = useState("");
  const [wgPublicIface, setWgPublicIface] = useState("eth0");
  const [wgInterface, setWgInterface] = useState("wg0");
  const [requestHostIp, setRequestHostIp] = useState<string | null>(null);
  const [wg, setWg] = useState<
    { vps: string; home: string; summary?: string } | null
  >(null);
  const toast = useToast();

  const refresh = async () => {
    try {
      const [sRes, wRes] = await Promise.all([
        api.api.settings.$get(),
        api.api.wireguard.$get(),
      ]);
      const s = await unwrap<
        { settings: Settings; requestHostIp: string | null }
      >(sRes);
      setSettings(s.settings);
      setRequestHostIp(s.requestHostIp ?? null);
      setPublicIp(s.settings.public_ip ?? "");
      setUdpBase(String(s.settings.udp_range_base ?? ""));
      setWgHomeIp(s.settings.wg_home_ip ?? "");
      setWgPublicIface(s.settings.wg_public_iface ?? "eth0");
      setWgInterface(s.settings.wg_interface ?? "wg0");
      setWg(
        await unwrap<{ vps: string; home: string; summary?: unknown }>(
          wRes,
        ) as never,
      );
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  const save = async () => {
    try {
      await unwrap(
        await api.api.settings.$put({
          json: {
            public_ip: publicIp,
            udp_range_base: udpBase || undefined,
            wg_home_ip: wgHomeIp || undefined,
            wg_public_iface: wgPublicIface || undefined,
            wg_interface: wgInterface || undefined,
          },
        }),
      );
      toast("Settings saved — propagated to all servers");
      refresh();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const copy = (text: string) => {
    navigator.clipboard.writeText(text).then(() =>
      toast("Copied to clipboard")
    );
  };

  const download = (name: string, text: string) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (!settings) {
    return <div class="text-gray-500 py-12 text-center">Loading…</div>;
  }

  const inputCls =
    "bg-gray-800 border border-gray-700 rounded px-3 py-1.5 text-sm w-full";

  return (
    <div class="max-w-3xl flex flex-col gap-6">
      <h1 class="text-2xl font-bold">Settings</h1>

      <section class="flex flex-col gap-3">
        <div class="flex flex-col gap-1">
          <div class="flex items-center gap-2">
            <span class="w-48 text-sm text-gray-400">
              Server IP (LAN or Public IPv4)
            </span>
            <input
              class={inputCls}
              value={publicIp}
              onInput={(e) => setPublicIp((e.target as HTMLInputElement).value)}
              placeholder="192.168.1.10 or 203.0.113.10"
            />
          </div>
          <p class="text-xs text-gray-500 ml-0">
            Sets <code>server-public-ip</code> / <code>SERVER_PUBLIC_IP</code>
            {" "}
            for NetherNet. Use your Docker host's LAN IP (e.g. 192.168.1.10) for
            LAN play, or a public IPv4 for internet/WireGuard play. Saving
            updates and recreates servers that inherit this setting.
          </p>
          {requestHostIp && requestHostIp !== publicIp && (
            <button
              type="button"
              class="self-start text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1 text-emerald-300"
              onClick={() => setPublicIp(requestHostIp)}
            >
              Use detected host IP ({requestHostIp})
            </button>
          )}
        </div>
        <div class="flex items-center gap-2">
          <span class="w-48 text-sm text-gray-400">UDP Range Base</span>
          <input
            class={inputCls}
            value={udpBase}
            onInput={(e) => setUdpBase((e.target as HTMLInputElement).value)}
          />
        </div>
        <div class="flex items-center gap-2">
          <span class="w-48 text-sm text-gray-400">WireGuard Home IP</span>
          <input
            class={inputCls}
            value={wgHomeIp}
            onInput={(e) => setWgHomeIp((e.target as HTMLInputElement).value)}
            placeholder="10.8.0.2"
          />
        </div>
        <div class="flex items-center gap-2">
          <span class="w-48 text-sm text-gray-400">Public Interface</span>
          <input
            class={inputCls}
            value={wgPublicIface}
            onInput={(e) =>
              setWgPublicIface((e.target as HTMLInputElement).value)}
            placeholder="eth0"
          />
        </div>
        <div class="flex items-center gap-2">
          <span class="w-48 text-sm text-gray-400">WireGuard Interface</span>
          <input
            class={inputCls}
            value={wgInterface}
            onInput={(e) =>
              setWgInterface((e.target as HTMLInputElement).value)}
            placeholder="wg0"
          />
        </div>
        <div>
          <button
            type="button"
            class="bg-emerald-600 hover:bg-emerald-500 rounded px-4 py-1.5 text-sm"
            onClick={save}
          >
            Save settings
          </button>
        </div>
      </section>

      {wg && (
        <>
          {([["VPS", wg.vps], ["Home", wg.home]] as const).map((
            [label, conf],
          ) => (
            <section key={label}>
              <div class="flex items-center justify-between mb-1">
                <h3 class="font-semibold">{label} wg0.conf</h3>
                <div class="flex gap-2">
                  <button
                    type="button"
                    class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
                    onClick={() => copy(conf)}
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    class="text-xs bg-gray-700 hover:bg-gray-600 rounded px-2 py-1"
                    onClick={() =>
                      download(`${label.toLowerCase()}-wg0.conf`, conf)}
                  >
                    Download
                  </button>
                </div>
              </div>
              <pre class="bg-black border border-gray-800 rounded p-3 text-xs font-mono overflow-x-auto whitespace-pre">{conf}</pre>
            </section>
          ))}
          {wg.summary && (
            <pre class="text-xs text-gray-500">{JSON.stringify(wg.summary, null, 2)}</pre>
          )}
        </>
      )}
    </div>
  );
}
