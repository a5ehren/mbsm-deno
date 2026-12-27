import { useEffect, useMemo, useState } from "preact/hooks";
import { api, unwrap } from "../api.ts";
import { navigate } from "../router.ts";
import { useToast } from "./Layout.tsx";
import { FieldLabel } from "./FieldTooltip.tsx";

const inputCls =
  "w-full bg-gray-800 border border-gray-700 rounded px-2.5 py-1.5 text-sm text-gray-100 focus:outline-none focus:border-emerald-600";
const sectionCls =
  "text-[11px] font-semibold uppercase tracking-wide text-emerald-500 mt-4 mb-1 first:mt-0";

function TextField(
  { label, hint, defaultHint, value, onChange, placeholder, type = "text" }: {
    label: string;
    hint: string;
    defaultHint?: string;
    value: string;
    onChange: (v: string) => void;
    placeholder?: string;
    type?: string;
  },
) {
  return (
    <div class="flex flex-col gap-1">
      <FieldLabel label={label} hint={hint} defaultHint={defaultHint} />
      <input
        type={type as "text"}
        class={inputCls}
        value={value}
        placeholder={placeholder}
        title={hint}
        onInput={(e) => onChange((e.target as HTMLInputElement).value)}
      />
    </div>
  );
}

function SelectField({ label, hint, defaultHint, value, onChange, options }: {
  label: string;
  hint: string;
  defaultHint?: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
}) {
  return (
    <div class="flex flex-col gap-1">
      <FieldLabel label={label} hint={hint} defaultHint={defaultHint} />
      <select
        class={inputCls}
        value={value}
        title={hint}
        onChange={(e) => onChange((e.target as HTMLSelectElement).value)}
      >
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}

function CheckField({ label, hint, defaultHint, checked, onChange }: {
  label: string;
  hint: string;
  defaultHint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label
      class="flex items-center gap-2 text-sm text-gray-300 cursor-pointer"
      title={hint}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
      />
      <FieldLabel label={label} hint={hint} defaultHint={defaultHint} asSpan />
    </label>
  );
}

const RESERVED_KEYS = new Set([
  "EULA",
  "VERSION",
  "SERVER_PORT",
  "SERVER_NAME",
  "SERVER_UDP_PORTS",
  "TRANSPORT",
  "SERVER_PUBLIC_IP",
]);

// field descriptor for server.properties
interface PropDef {
  key: string;
  label: string;
  hint: string;
  def: string;
  kind: "text" | "select" | "check";
  options?: [string, string][];
  placeholder?: string;
}

const PROP_SECTIONS: { title: string; defs: PropDef[] }[] = [
  {
    title: "World & Gameplay",
    defs: [
      {
        key: "level-name",
        label: "World Name",
        hint:
          "Folder name of the world inside worlds/. Changing it later switches worlds.",
        def: "Bedrock level",
        kind: "text",
      },
      {
        key: "level-seed",
        label: "World Seed",
        hint:
          "Seed used to generate the world. Leave empty for a random seed. Only applies at world creation.",
        def: "(random)",
        kind: "text",
        placeholder: "random",
      },
      {
        key: "level-type",
        label: "World Type",
        hint: "World generation type.",
        def: "DEFAULT",
        kind: "select",
        options: [["DEFAULT", "DEFAULT"], ["FLAT", "FLAT"], [
          "LEGACY",
          "LEGACY",
        ]],
      },
      {
        key: "gamemode",
        label: "Gamemode",
        hint: "Default game mode for new players.",
        def: "survival",
        kind: "select",
        options: [["survival", "survival"], ["creative", "creative"], [
          "adventure",
          "adventure",
        ]],
      },
      {
        key: "force-gamemode",
        label: "Force Gamemode",
        hint: "Force players into the default gamemode when joining.",
        def: "false",
        kind: "check",
      },
      {
        key: "difficulty",
        label: "Difficulty",
        hint: "World difficulty.",
        def: "easy",
        kind: "select",
        options: [["peaceful", "peaceful"], ["easy", "easy"], [
          "normal",
          "normal",
        ], ["hard", "hard"]],
      },
      {
        key: "allow-cheats",
        label: "Allow Cheats",
        hint: "Enable cheat commands (disables achievements).",
        def: "false",
        kind: "check",
      },
      {
        key: "default-player-permission-level",
        label: "Default Permission",
        hint: "Permission level new players join with.",
        def: "member",
        kind: "select",
        options: [["visitor", "visitor"], ["member", "member"], [
          "operator",
          "operator",
        ]],
      },
    ],
  },
  {
    title: "Players & Access",
    defs: [
      {
        key: "max-players",
        label: "Max Players",
        hint: "Maximum simultaneous players.",
        def: "10",
        kind: "text",
      },
      {
        key: "online-mode",
        label: "Xbox Live Auth",
        hint:
          "Require players to authenticate with Xbox Live. Strongly recommended on public servers.",
        def: "true",
        kind: "check",
      },
      {
        key: "allow-list",
        label: "Allowlist Enabled",
        hint:
          "Only allowlisted players may join. NOTE: recent BDS versions default this to true, blocking all unlisted players — set explicitly!",
        def: "false",
        kind: "check",
      },
      {
        key: "player-idle-timeout",
        label: "Idle Timeout (min)",
        hint: "Minutes before idle players are kicked. 0 disables.",
        def: "30",
        kind: "text",
      },
      {
        key: "texturepack-required",
        label: "Require Resource Packs",
        hint: "Force clients to download and use server resource packs.",
        def: "false",
        kind: "check",
      },
      {
        key: "chat-restriction",
        label: "Chat Restriction",
        hint: "Restrict in-game chat.",
        def: "None",
        kind: "select",
        options: [["None", "None"], ["Dropped", "Dropped"], [
          "Disabled",
          "Disabled",
        ]],
      },
      {
        key: "disable-player-interaction",
        label: "Disable Player Interaction",
        hint: "Prevent players from interacting with each other.",
        def: "false",
        kind: "check",
      },
      {
        key: "disable-persona",
        label: "Disable Persona",
        hint: "Disallow Persona avatars (classic skins only).",
        def: "false",
        kind: "check",
      },
      {
        key: "disable-custom-skins",
        label: "Disable Custom Skins",
        hint: "Disallow player-customized skins.",
        def: "false",
        kind: "check",
      },
    ],
  },
  {
    title: "Performance & Network",
    defs: [
      {
        key: "view-distance",
        label: "View Distance",
        hint: "Chunk view distance in chunks.",
        def: "32",
        kind: "text",
      },
      {
        key: "tick-distance",
        label: "Tick Distance",
        hint: "Simulation distance in chunks (4-12).",
        def: "4",
        kind: "text",
      },
      {
        key: "max-threads",
        label: "Max Threads",
        hint: "Threads used by the server. 0 = automatic.",
        def: "8",
        kind: "text",
      },
      {
        key: "enable-lan-visibility",
        label: "LAN Visibility",
        hint: "Broadcast the server to LAN clients.",
        def: "true",
        kind: "check",
      },
      {
        key: "compression-threshold",
        label: "Compression Threshold",
        hint: "Packet size threshold before compression kicks in.",
        def: "1",
        kind: "text",
      },
      {
        key: "compression-algorithm",
        label: "Compression Algorithm",
        hint: "Network compression algorithm.",
        def: "zlib",
        kind: "select",
        options: [["zlib", "zlib"], ["snappy", "snappy"]],
      },
      {
        key: "client-side-chunk-generation-enabled",
        label: "Client-Side Chunk Gen",
        hint: "Let clients generate chunks locally for smoother visuals.",
        def: "true",
        kind: "check",
      },
      {
        key: "server-build-radius-ratio",
        label: "Server Build Radius Ratio",
        hint:
          "Ratio of spawn-protection-like build radius. Disabled means off.",
        def: "Disabled",
        kind: "select",
        options: [["Disabled", "Disabled"], ["0.0", "0.0"], ["0.5", "0.5"], [
          "1.0",
          "1.0",
        ]],
      },
    ],
  },
  {
    title: "Movement, Anti-Cheat & Content Logs",
    defs: [
      {
        key: "server-authoritative-movement",
        label: "Authoritative Movement",
        hint: "Movement validation mode.",
        def: "server-auth",
        kind: "select",
        options: [["server-auth", "server-auth"], [
          "server-auth-with-rewind",
          "server-auth-with-rewind",
        ], ["client-auth", "client-auth"]],
      },
      {
        key: "correct-player-movement",
        label: "Correct Player Movement",
        hint: "Correct illegal client movement server-side.",
        def: "false",
        kind: "check",
      },
      {
        key: "server-authoritative-block-breaking",
        label: "Authoritative Block Breaking",
        hint: "Server validates block breaking speed.",
        def: "false",
        kind: "check",
      },
      {
        key: "content-log-file-enabled",
        label: "Content Log File",
        hint: "Write content errors to a log file.",
        def: "false",
        kind: "check",
      },
      {
        key: "content-log-console-output-enabled",
        label: "Content Log Console",
        hint: "Show content errors in the console.",
        def: "true",
        kind: "check",
      },
      {
        key: "content-log-level",
        label: "Content Log Level",
        hint: "Minimum content log severity.",
        def: "info",
        kind: "select",
        options: [["verbose", "verbose"], ["info", "info"], [
          "warning",
          "warning",
        ], ["error", "error"]],
      },
    ],
  },
];

const DEBUG_DEFS: PropDef[] = [
  {
    key: "allow-outbound-script-debugging",
    label: "Outbound Script Debugging",
    hint: "Allow outbound websocket connections for scripting debuggers.",
    def: "false",
    kind: "check",
  },
  {
    key: "allow-inbound-script-debugging",
    label: "Inbound Script Debugging",
    hint:
      "Allow inbound debugger connections. SECURITY WARNING on public servers.",
    def: "false",
    kind: "check",
  },
  {
    key: "script-watchdog-enable",
    label: "Script Watchdog",
    hint: "Watchdog that terminates unresponsive scripts.",
    def: "true",
    kind: "check",
  },
  {
    key: "script-watchdog-hang-threshold",
    label: "Hang Threshold (ms)",
    hint: "Single-tick hang threshold in ms before watchdog fires.",
    def: "10000",
    kind: "text",
  },
  {
    key: "script-watchdog-spike-threshold",
    label: "Spike Threshold (ms)",
    hint: "Spike warning threshold in ms.",
    def: "100",
    kind: "text",
  },
  {
    key: "script-watchdog-slow-threshold",
    label: "Slow Threshold (ms)",
    hint: "Slow script warning threshold in ms.",
    def: "10",
    kind: "text",
  },
];

function propDefaults(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const def of [...PROP_SECTIONS.flatMap((s) => s.defs), ...DEBUG_DEFS]) {
    if (def.kind !== "check") {
      out[def.key] = def.def === "(random)" ? "" : def.def;
    }
  }
  return out;
}
function propCheckDefaults(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const def of [...PROP_SECTIONS.flatMap((s) => s.defs), ...DEBUG_DEFS]) {
    if (def.kind === "check") out[def.key] = def.def === "true";
  }
  return out;
}

export function CreateServerModal(
  { onClose, onCreated }: { onClose: () => void; onCreated: () => void },
) {
  const toast = useToast();
  // main fields
  const [name, setName] = useState("");
  const [version, setVersion] = useState("LATEST");
  const [memory, setMemory] = useState("2048");
  const [gamePort, setGamePort] = useState("");
  const [transport, setTransport] = useState<"nethernet" | "raknet">(
    "nethernet",
  );
  const [autoStart, setAutoStart] = useState(true);
  const [defaultAllowlistCount, setDefaultAllowlistCount] = useState<
    number | null
  >(null);
  const [applyDefaultAllowlist, setApplyDefaultAllowlist] = useState(false);
  const [defaultAddonCount, setDefaultAddonCount] = useState<number | null>(
    null,
  );
  const [applyDefaultAddons, setApplyDefaultAddons] = useState(false);
  const [libraryWorlds, setLibraryWorlds] = useState<
    { id: string; name: string }[]
  >([]);
  const [libraryWorldId, setLibraryWorldId] = useState("");
  const [globalPublicIp, setGlobalPublicIp] = useState("");
  const [advertisedIp, setAdvertisedIp] = useState("");
  const [advertisedIpNote, setAdvertisedIpNote] = useState("");
  const [saveIpAsDefault, setSaveIpAsDefault] = useState(true);
  const [busy, setBusy] = useState(false);
  const [flyoutOpen, setFlyoutOpen] = useState(false);
  const [tab, setTab] = useState<"container" | "bedrock">("container");

  // container tab
  const [imageTag, setImageTag] = useState("latest");
  const [restartPolicy, setRestartPolicy] = useState("unless-stopped");
  const [nofileLimit, setNofileLimit] = useState("65536");
  const [udpStart, setUdpStart] = useState("");
  const [tz, setTz] = useState("");
  const [uid, setUid] = useState("");
  const [gid, setGid] = useState("");
  const [preview, setPreview] = useState(false);
  const [pkgBackupKeep, setPkgBackupKeep] = useState("2");
  const [downloadProgress, setDownloadProgress] = useState(false);
  const [directDownloadUrl, setDirectDownloadUrl] = useState("");
  const [mcPack, setMcPack] = useState("");
  const [forceWorldCopy, setForceWorldCopy] = useState(false);
  const [forcePackCopy, setForcePackCopy] = useState(false);
  const [stopAnnounceDelay, setStopAnnounceDelay] = useState("0");
  const [stopAnnounce, setStopAnnounce] = useState(
    "say Server shutting down in %delay% seconds",
  );
  const [ops, setOps] = useState("");
  const [members, setMembers] = useState("");
  const [visitors, setVisitors] = useState("");
  const [allowListUsers, setAllowListUsers] = useState("");
  const [xuidApi, setXuidApi] = useState(
    "https://mcprofile.io/api/v1/bedrock/gamertag",
  );
  const [hcMode, setHcMode] = useState<"auto" | "custom" | "disabled">("auto");
  const [hcTest, setHcTest] = useState("");
  const [hcInterval, setHcInterval] = useState("30");
  const [hcTimeout, setHcTimeout] = useState("10");
  const [hcRetries, setHcRetries] = useState("3");
  const [hcStartPeriod, setHcStartPeriod] = useState("60");
  const [enableSsh, setEnableSsh] = useState(false);
  const [sshBind, setSshBind] = useState(":2222");
  const [v6BindFix, setV6BindFix] = useState(false);
  const [variables, setVariables] = useState("");
  const [extraEnv, setExtraEnv] = useState<{ key: string; value: string }[]>(
    [],
  );

  // bedrock tab
  const [props, setProps] = useState<Record<string, string>>(propDefaults);
  const [propChecks, setPropChecks] = useState<Record<string, boolean>>(
    propCheckDefaults,
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    (async () => {
      try {
        const res = await api.api.users.$get();
        if (res.ok) {
          const body = (await res.json()) as {
            users: { defaultAllowlist: boolean }[];
          };
          const count = body.users.filter((u) => u.defaultAllowlist).length;
          setDefaultAllowlistCount(count);
          if (count > 0) setApplyDefaultAllowlist(true);
        }
      } catch {
        // ignore — feature degrades gracefully
      }
      try {
        const sRes = await api.api.settings.$get();
        if (sRes.ok) {
          const sBody = (await sRes.json()) as {
            settings: { public_ip?: string };
            requestHostIp: string | null;
          };
          const globalIp = sBody.settings.public_ip ?? "";
          setGlobalPublicIp(globalIp);
          if (globalIp) {
            setAdvertisedIp(globalIp);
            setAdvertisedIpNote(
              "Inherited from global Settings — edit to override for this server",
            );
          } else if (sBody.requestHostIp) {
            setAdvertisedIp(sBody.requestHostIp);
            setAdvertisedIpNote("Detected from browser URL");
          }
        }
      } catch {
        // ignore — feature degrades gracefully
      }
      try {
        const res = await api.api.library.$get();
        if (res.ok) {
          const body = (await res.json()) as {
            items: {
              id: string;
              kind: string;
              name: string;
              defaultEnabled: boolean;
            }[];
          };
          const addonCount = body.items.filter(
            (i) => i.kind === "addon" && i.defaultEnabled,
          ).length;
          setDefaultAddonCount(addonCount);
          if (addonCount > 0) setApplyDefaultAddons(true);
          setLibraryWorlds(
            body.items.filter((i) => i.kind === "world").map((i) => ({
              id: i.id,
              name: i.name,
            })),
          );
        }
      } catch {
        // ignore — feature degrades gracefully
      }
    })();
  }, []);

  const customizedCount = useMemo(() => {
    let n = 0;
    if (imageTag !== "latest") n++;
    if (restartPolicy !== "unless-stopped") n++;
    if (nofileLimit !== "65536") n++;
    if (udpStart) n++;
    for (
      const v of [
        tz,
        uid,
        gid,
        directDownloadUrl,
        mcPack,
        variables,
        ops,
        members,
        visitors,
        allowListUsers,
      ]
    ) {
      if (v) n++;
    }
    for (
      const b of [
        preview,
        downloadProgress,
        forceWorldCopy,
        forcePackCopy,
        enableSsh,
        v6BindFix,
      ]
    ) {
      if (b) n++;
    }
    if (pkgBackupKeep !== "2") n++;
    if (stopAnnounceDelay !== "0") n++;
    if (stopAnnounce !== "say Server shutting down in %delay% seconds") n++;
    if (xuidApi !== "https://mcprofile.io/api/v1/bedrock/gamertag") n++;
    if (sshBind !== ":2222") n++;
    if (
      hcMode !== "auto" || hcInterval !== "30" || hcTimeout !== "10" ||
      hcRetries !== "3" || hcStartPeriod !== "60"
    ) n++;
    n += extraEnv.filter((e) => e.key && e.value).length;
    // bedrock props differing from defaults
    const defs = propDefaults();
    const checkDefs = propCheckDefaults();
    for (const [k, v] of Object.entries(props)) if (v !== defs[k]) n++;
    for (const [k, v] of Object.entries(propChecks)) {
      if (v !== checkDefs[k]) n++;
    }
    return n;
  }, [
    imageTag,
    restartPolicy,
    nofileLimit,
    udpStart,
    tz,
    uid,
    gid,
    directDownloadUrl,
    mcPack,
    variables,
    preview,
    downloadProgress,
    forceWorldCopy,
    forcePackCopy,
    enableSsh,
    v6BindFix,
    pkgBackupKeep,
    stopAnnounceDelay,
    stopAnnounce,
    ops,
    members,
    visitors,
    allowListUsers,
    xuidApi,
    sshBind,
    hcMode,
    hcInterval,
    hcTimeout,
    hcRetries,
    hcStartPeriod,
    extraEnv,
    props,
    propChecks,
  ]);

  const resetAdvanced = () => {
    setImageTag("latest");
    setRestartPolicy("unless-stopped");
    setNofileLimit("65536");
    setUdpStart("");
    setTz("");
    setUid("");
    setGid("");
    setPreview(false);
    setPkgBackupKeep("2");
    setDownloadProgress(false);
    setDirectDownloadUrl("");
    setMcPack("");
    setForceWorldCopy(false);
    setForcePackCopy(false);
    setStopAnnounceDelay("0");
    setStopAnnounce("say Server shutting down in %delay% seconds");
    setOps("");
    setMembers("");
    setVisitors("");
    setAllowListUsers("");
    setXuidApi("https://mcprofile.io/api/v1/bedrock/gamertag");
    setHcMode("auto");
    setHcTest("");
    setHcInterval("30");
    setHcTimeout("10");
    setHcRetries("3");
    setHcStartPeriod("60");
    setEnableSsh(false);
    setSshBind(":2222");
    setV6BindFix(false);
    setVariables("");
    setExtraEnv([]);
    setProps(propDefaults());
    setPropChecks(propCheckDefaults());
  };

  const submit = async () => {
    setBusy(true);
    try {
      const env: Record<string, string> = {};
      if (tz) env.TZ = tz;
      if (uid) env.UID = uid;
      if (gid) env.GID = gid;
      if (preview) env.PREVIEW = "true";
      if (pkgBackupKeep !== "2") env.PACKAGE_BACKUP_KEEP = pkgBackupKeep;
      if (downloadProgress) env.DOWNLOAD_PROGRESS = "true";
      if (directDownloadUrl) env.DIRECT_DOWNLOAD_URL = directDownloadUrl;
      if (mcPack) env.MC_PACK = mcPack;
      if (forceWorldCopy) env.FORCE_WORLD_COPY = "true";
      if (forcePackCopy) env.FORCE_PACK_COPY = "true";
      if (stopAnnounceDelay !== "0") {
        env.STOP_SERVER_ANNOUNCE_DELAY = stopAnnounceDelay;
        env.STOP_SERVER_ANNOUNCE = stopAnnounce;
      } else if (
        stopAnnounce !== "say Server shutting down in %delay% seconds"
      ) {
        env.STOP_SERVER_ANNOUNCE = stopAnnounce;
      }
      if (ops) env.OPS = ops.replace(/\n/g, ",");
      if (members) env.MEMBERS = members.replace(/\n/g, ",");
      if (visitors) env.VISITORS = visitors.replace(/\n/g, ",");
      if (allowListUsers) {
        env.ALLOW_LIST_USERS = allowListUsers.replace(/\n/g, ",");
      }
      if (xuidApi !== "https://mcprofile.io/api/v1/bedrock/gamertag") {
        env.RESOLVE_XUID_API_URL = xuidApi;
      }
      if (enableSsh) env.ENABLE_SSH = "true";
      if (sshBind !== ":2222") env.REMOTE_CONSOLE_BIND_ADDRESS = sshBind;
      if (v6BindFix) env.ENABLE_BDS_V6BIND_FIX = "true";
      if (variables) env.VARIABLES = variables;
      for (const row of extraEnv) {
        const key = row.key.trim();
        if (key && row.value && !RESERVED_KEYS.has(key) && !env[key]) {
          env[key] = row.value;
        }
      }

      const properties: Record<string, string> = {};
      for (const [k, v] of Object.entries(props)) {
        if (v !== "") properties[k] = v;
      }
      for (const [k, v] of Object.entries(propChecks)) {
        properties[k] = v ? "true" : "false";
      }

      const healthcheckCustomized = hcMode !== "auto" || hcInterval !== "30" ||
        hcTimeout !== "10" || hcRetries !== "3" || hcStartPeriod !== "60";

      const trimmedIp = advertisedIp.trim();
      if (!globalPublicIp && trimmedIp && saveIpAsDefault) {
        try {
          await unwrap(
            await api.api.settings.$put({
              json: { public_ip: trimmedIp },
            }),
          );
        } catch (err) {
          toast(
            `Could not save default Server IP: ${(err as Error).message}`,
            "error",
          );
          setBusy(false);
          return;
        }
      }

      await unwrap(
        await api.api.servers.$post({
          json: {
            name,
            version: version || undefined,
            memoryMb: Number(memory) || undefined,
            gamePort: gamePort ? Number(gamePort) : undefined,
            udpStart: udpStart ? Number(udpStart) : undefined,
            transport,
            autoStart,
            applyDefaultAllowlist,
            applyDefaultAddons,
            ...(libraryWorldId ? { libraryWorldId } : {}),
            containerConfig: {
              imageTag,
              restartPolicy: restartPolicy as "unless-stopped",
              nofileLimit: Number(nofileLimit) || 0,
              ...(trimmedIp &&
                  (!(saveIpAsDefault && !globalPublicIp) ||
                    globalPublicIp !== "") &&
                  trimmedIp !== globalPublicIp
                ? { publicIp: trimmedIp }
                : {}),
              env,
            },
            properties,
            ...(healthcheckCustomized
              ? {
                healthcheck: {
                  mode: hcMode,
                  ...(hcMode === "custom" ? { test: hcTest } : {}),
                  interval: Number(hcInterval),
                  timeout: Number(hcTimeout),
                  retries: Number(hcRetries),
                  startPeriod: Number(hcStartPeriod),
                },
              }
              : {}),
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

  const renderPropDef = (def: PropDef) => {
    if (def.kind === "check") {
      return (
        <CheckField
          key={def.key}
          label={def.label}
          hint={def.hint}
          defaultHint={def.def}
          checked={propChecks[def.key]}
          onChange={(v) => setPropChecks((p) => ({ ...p, [def.key]: v }))}
        />
      );
    }
    if (def.kind === "select") {
      return (
        <SelectField
          key={def.key}
          label={def.label}
          hint={def.hint}
          defaultHint={def.def}
          value={props[def.key] ?? def.def}
          options={def.options!}
          onChange={(v) => setProps((p) => ({ ...p, [def.key]: v }))}
        />
      );
    }
    return (
      <TextField
        key={def.key}
        label={def.label}
        hint={def.hint}
        defaultHint={def.def}
        value={props[def.key] ?? ""}
        placeholder={def.placeholder}
        onChange={(v) => setProps((p) => ({ ...p, [def.key]: v }))}
      />
    );
  };

  return (
    <div
      class="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-40"
      onClick={onClose}
    >
      <div
        class="flex flex-col lg:flex-row max-h-[90vh] transition-all duration-200 bg-gray-900 border border-gray-700 rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* LEFT PANE */}
        <div class="w-full lg:w-[27rem] shrink-0 flex flex-col max-h-[90vh]">
          <div class="flex items-center justify-between px-5 py-3 border-b border-gray-800">
            <h2 class="text-lg font-bold">Create Server</h2>
            <button
              type="button"
              class="text-gray-500 hover:text-white text-xl leading-none"
              onClick={onClose}
            >
              ×
            </button>
          </div>
          <div class="overflow-y-auto px-5 py-4 flex flex-col gap-3 flex-1">
            <div class="flex flex-col gap-1">
              <FieldLabel
                label="Server Name"
                hint="Display name of the server. Also used to derive the URL-safe server id."
              />
              <input
                class={inputCls}
                placeholder="e.g. Survival SMP"
                value={name}
                title="Display name of the server. Also used to derive the container name, URL-safe server id, and SERVER_NAME."
                autofocus
                onInput={(e) => setName((e.target as HTMLInputElement).value)}
              />
            </div>
            <div class="flex flex-col gap-1">
              <FieldLabel
                label="Bedrock Version"
                hint="Minecraft Bedrock server version. LATEST tracks the newest release; PREVIEW tracks beta builds; or pin an exact version."
                defaultHint="LATEST"
              />
              <input
                class={inputCls}
                value={version}
                placeholder="1.21.80.3"
                title="Bedrock server version"
                onInput={(e) =>
                  setVersion((e.target as HTMLInputElement).value)}
              />
              <div class="flex gap-1.5 mt-1">
                {["LATEST", "PREVIEW", "EXISTING"].map((v) => (
                  <button
                    type="button"
                    key={v}
                    class={`text-[10px] px-2 py-0.5 rounded-full border ${
                      version === v
                        ? "border-emerald-500 text-emerald-300"
                        : "border-gray-700 text-gray-400 hover:border-gray-500"
                    }`}
                    onClick={() => setVersion(v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>
            <TextField
              label="Memory Limit (MB)"
              hint="Container memory limit in megabytes."
              defaultHint="2048 MB"
              type="number"
              value={memory}
              onChange={setMemory}
            />
            <TextField
              label="Game Port"
              hint="Primary Bedrock port (TCP+UDP). Leave empty to auto-allocate starting at 19132."
              defaultHint="Auto (19132+)"
              type="number"
              value={gamePort}
              onChange={setGamePort}
              placeholder="Auto (19132+)"
            />
            <div class="flex flex-col gap-1">
              <FieldLabel
                label="Advertised IP (LAN / Public IPv4)"
                hint="Sets SERVER_PUBLIC_IP / server-public-ip: the address Bedrock advertises to clients for NetherNet gameplay connections. Use your Docker host's LAN IP (e.g. 192.168.1.10) for LAN play or a public IPv4 for internet play. Empty falls back to the global Settings value."
                defaultHint="global Settings Server IP"
              />
              <input
                class={inputCls}
                value={advertisedIp}
                placeholder="192.168.1.10"
                title="Advertised LAN/public IPv4 for NetherNet connections"
                onInput={(e) =>
                  setAdvertisedIp((e.target as HTMLInputElement).value)}
              />
              {advertisedIpNote && advertisedIp && (
                <div class="text-[10px] text-gray-500">{advertisedIpNote}</div>
              )}
              {!advertisedIp && (
                <div class="text-[10px] text-amber-400">
                  Empty — LAN clients behind Docker NAT need your Docker host's
                  LAN IP (e.g. 192.168.1.10) to connect via NetherNet.
                </div>
              )}
              {!globalPublicIp && advertisedIp && (
                <label class="flex items-center gap-2 text-xs text-gray-300 cursor-pointer mt-0.5">
                  <input
                    type="checkbox"
                    checked={saveIpAsDefault}
                    onChange={(e) =>
                      setSaveIpAsDefault(
                        (e.target as HTMLInputElement).checked,
                      )}
                  />
                  Save as default Server IP in Settings
                </label>
              )}
            </div>
            <SelectField
              label="Transport Protocol"
              hint="NetherNet is the modern WebRTC-based transport (default in BDS 1.26.50+; TCP signaling + 16 UDP gameplay ports). RakNet is the legacy direct UDP transport."
              defaultHint="nethernet"
              value={transport}
              onChange={(v) => setTransport(v as typeof transport)}
              options={[["nethernet", "NetherNet (Recommended)"], [
                "raknet",
                "RakNet (Legacy)",
              ]]}
            />
            <CheckField
              label="Start server immediately"
              hint="Start the container right after creation."
              defaultHint="true"
              checked={autoStart}
              onChange={setAutoStart}
            />
            {defaultAllowlistCount !== null && defaultAllowlistCount > 0 && (
              <>
                <label
                  class="flex items-center gap-2 text-sm text-gray-300 cursor-pointer"
                  title="Pre-populates allowlist.json (and permissions.json for operators/visitors) on the new server from your saved Users directory."
                >
                  <input
                    type="checkbox"
                    checked={applyDefaultAllowlist}
                    onChange={(e) =>
                      setApplyDefaultAllowlist(
                        (e.target as HTMLInputElement).checked,
                      )}
                  />
                  <FieldLabel
                    label={`Apply default allow-list (${defaultAllowlistCount} users)`}
                    hint="Pre-populates allowlist.json (and permissions.json for operators/visitors) on the new server from your saved Users directory."
                    defaultHint="true when users exist"
                    asSpan
                  />
                </label>
                {applyDefaultAllowlist && (
                  <label
                    class={`flex items-center gap-2 text-xs cursor-pointer ml-5 ${
                      propChecks["allow-list"]
                        ? "text-emerald-300"
                        : "text-yellow-300"
                    }`}
                    title="The allowlist only takes effect when allow-list=true is set. Check this to enforce it right away (also editable in the Bedrock options fly-out)."
                  >
                    <input
                      type="checkbox"
                      checked={propChecks["allow-list"]}
                      onChange={(e) =>
                        setPropChecks((p) => ({
                          ...p,
                          "allow-list": (e.target as HTMLInputElement).checked,
                        }))}
                    />
                    Enforce allow-list on this server (allow-list=true)
                  </label>
                )}
              </>
            )}
            {defaultAllowlistCount === 0 && (
              <div class="text-xs text-gray-500 flex items-center gap-1.5">
                <input type="checkbox" disabled />
                <span>Apply default allow-list (no users saved)</span>
                <button
                  type="button"
                  class="text-emerald-400 hover:underline"
                  onClick={() => {
                    onClose();
                    navigate("/users");
                  }}
                >
                  Manage users →
                </button>
              </div>
            )}
            {defaultAddonCount !== null && defaultAddonCount > 0 && (
              <label
                class="flex items-center gap-2 text-sm text-gray-300 cursor-pointer"
                title="Automatically installs and enables your default library addons in the starting world of this new server."
              >
                <input
                  type="checkbox"
                  checked={applyDefaultAddons}
                  onChange={(e) =>
                    setApplyDefaultAddons(
                      (e.target as HTMLInputElement).checked,
                    )}
                />
                <FieldLabel
                  asSpan
                  label={`Apply default packs (${defaultAddonCount} packs)`}
                  hint="Automatically installs and enables your default library addons in the starting world of this new server."
                  defaultHint="true when default packs exist"
                />
              </label>
            )}
            {defaultAddonCount === 0 && (
              <div class="text-xs text-gray-500 flex items-center gap-1.5">
                <input type="checkbox" disabled />
                <span>Apply default packs (none marked default)</span>
                <button
                  type="button"
                  class="text-emerald-400 hover:underline"
                  onClick={() => {
                    onClose();
                    navigate("/library");
                  }}
                >
                  Manage packs →
                </button>
              </div>
            )}
            {libraryWorlds.length > 0 && (
              <div class="flex flex-col gap-1">
                <FieldLabel
                  label="Starting World"
                  hint="Pick a saved library world to install and boot into, instead of generating a fresh world."
                  defaultHint="Generate fresh world"
                />
                <select
                  class="w-full bg-gray-800 border border-gray-700 rounded px-2.5 py-1.5 text-sm text-gray-100 focus:outline-none focus:border-emerald-600"
                  value={libraryWorldId}
                  onChange={(e) =>
                    setLibraryWorldId((e.target as HTMLSelectElement).value)}
                >
                  <option value="">Generate fresh world (default)</option>
                  {libraryWorlds.map((w) => (
                    <option key={w.id} value={w.id}>{w.name}</option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              class="mt-1 w-full text-left bg-gray-800/70 hover:bg-gray-800 border border-gray-700 rounded-lg px-3 py-2.5 flex items-center gap-2"
              onClick={() => setFlyoutOpen(!flyoutOpen)}
            >
              <span class="flex-1">
                <span class="block text-sm font-medium text-gray-200">
                  Container & Bedrock Options
                </span>
                <span class="block text-[11px] text-gray-500">
                  Configure itzg Docker container & server.properties
                </span>
              </span>
              {customizedCount > 0 && (
                <span class="text-[10px] bg-emerald-900 text-emerald-300 px-1.5 py-0.5 rounded-full">
                  {customizedCount} customized
                </span>
              )}
              <span class="text-gray-500">{flyoutOpen ? "‹" : "›"}</span>
            </button>
          </div>
          <div class="border-t border-gray-800 px-5 py-3 flex gap-2 justify-end">
            <button
              type="button"
              class="text-gray-400 px-3 py-1.5 text-sm"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="button"
              class="bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-700 disabled:text-gray-500 rounded px-4 py-1.5 text-sm font-medium flex items-center gap-2"
              disabled={!name || busy}
              onClick={submit}
            >
              {busy && (
                <span class="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              )}
              {busy ? "Creating…" : "Create Server"}
            </button>
          </div>
        </div>

        {/* RIGHT FLY-OUT PANE */}
        {flyoutOpen && (
          <div class="w-full lg:w-[36rem] border-t lg:border-t-0 lg:border-l border-gray-800 bg-gray-900/95 flex flex-col max-h-[60vh] lg:max-h-[90vh]">
            <div class="flex items-center gap-1 px-4 pt-3 border-b border-gray-800 sticky top-0 bg-gray-900 z-10">
              <button
                type="button"
                class={`px-3 py-1.5 text-sm rounded-t ${
                  tab === "container"
                    ? "bg-gray-800 text-white"
                    : "text-gray-400 hover:text-white"
                }`}
                onClick={() => setTab("container")}
              >
                Container (itzg/bedrock)
              </button>
              <button
                type="button"
                class={`px-3 py-1.5 text-sm rounded-t ${
                  tab === "bedrock"
                    ? "bg-gray-800 text-white"
                    : "text-gray-400 hover:text-white"
                }`}
                onClick={() => setTab("bedrock")}
              >
                Bedrock (server.properties)
              </button>
              <div class="flex-1" />
              <button
                type="button"
                class="text-xs text-gray-500 hover:text-gray-300 pb-1"
                onClick={resetAdvanced}
              >
                Reset defaults
              </button>
            </div>

            <div class="overflow-y-auto px-4 py-3 flex-1">
              {tab === "container" && (
                <div class="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-3">
                  <div class={`${sectionCls} md:col-span-2`}>
                    Image & Networking
                  </div>
                  <div class="flex flex-col gap-1">
                    <FieldLabel
                      label="Docker Image Tag"
                      hint="Tag of itzg/minecraft-bedrock-server to use. Pin for reproducible deployments."
                      defaultHint="latest"
                    />
                    <input
                      class={inputCls}
                      value={imageTag}
                      title="Docker image tag for itzg/minecraft-bedrock-server (e.g. latest, stable, or 2026.4.1)."
                      onInput={(e) =>
                        setImageTag((e.target as HTMLInputElement).value)}
                    />
                    <div class="flex gap-1.5 mt-1">
                      {["latest", "stable"].map((v) => (
                        <button
                          type="button"
                          key={v}
                          class={`text-[10px] px-2 py-0.5 rounded-full border ${
                            imageTag === v
                              ? "border-emerald-500 text-emerald-300"
                              : "border-gray-700 text-gray-400"
                          }`}
                          onClick={() => setImageTag(v)}
                        >
                          {v}
                        </button>
                      ))}
                    </div>
                  </div>
                  <SelectField
                    label="Restart Policy"
                    hint="Docker restart policy for the container."
                    defaultHint="unless-stopped"
                    value={restartPolicy}
                    onChange={setRestartPolicy}
                    options={[
                      ["unless-stopped", "unless-stopped"],
                      ["always", "always"],
                      ["on-failure", "on-failure"],
                      ["no", "no"],
                    ]}
                  />
                  <TextField
                    label="UDP Range Start"
                    hint="Start of the 16-port NetherNet UDP block. Empty = auto-allocate from the UDP range base."
                    defaultHint="auto"
                    type="number"
                    value={udpStart}
                    onChange={setUdpStart}
                    placeholder="auto"
                  />
                  <TextField
                    label="File Descriptor Limit (nofile)"
                    hint="Docker RLIMIT_NOFILE soft/hard limit. 65536 prevents 'Failed to up file descriptor limit' on non-root servers; 0 inherits the daemon default."
                    defaultHint="65536"
                    type="number"
                    value={nofileLimit}
                    onChange={setNofileLimit}
                  />
                  <TextField
                    label="Timezone (TZ)"
                    hint="Container timezone, e.g. America/New_York."
                    defaultHint="UTC"
                    value={tz}
                    onChange={setTz}
                    placeholder="America/New_York"
                  />
                  <TextField
                    label="User ID (UID)"
                    hint="Run server process as this UID. Empty = derived from /data owner."
                    defaultHint="derived from /data owner"
                    type="number"
                    value={uid}
                    onChange={setUid}
                  />
                  <TextField
                    label="Group ID (GID)"
                    hint="Run server process as this GID. Empty = derived from /data owner."
                    defaultHint="derived from /data owner"
                    type="number"
                    value={gid}
                    onChange={setGid}
                  />

                  <div class={`${sectionCls} md:col-span-2`}>
                    Downloads & Startup Packs
                  </div>
                  <CheckField
                    label="Pinned Preview Flag (PREVIEW)"
                    hint="Download preview/beta versions of the server."
                    defaultHint="false"
                    checked={preview}
                    onChange={setPreview}
                  />
                  <TextField
                    label="Package Backups to Keep"
                    hint="Number of downloaded server package backups retained."
                    defaultHint="2"
                    type="number"
                    value={pkgBackupKeep}
                    onChange={setPkgBackupKeep}
                  />
                  <CheckField
                    label="Show Download Progress"
                    hint="Log download progress during server download."
                    defaultHint="false"
                    checked={downloadProgress}
                    onChange={setDownloadProgress}
                  />
                  <TextField
                    label="Direct Download URL"
                    hint="Download the server binary directly from this URL instead of Mojang lookup."
                    defaultHint="(empty)"
                    value={directDownloadUrl}
                    onChange={setDirectDownloadUrl}
                  />
                  <TextField
                    label="Startup Pack Path (MC_PACK)"
                    hint="Path inside the container to a .mcpack, .mcaddon, .mcworld, .mctemplate archive or directory to unpack at startup."
                    defaultHint="(empty)"
                    value={mcPack}
                    onChange={setMcPack}
                  />
                  <CheckField
                    label="Force World Copy"
                    hint="Always copy world template even if the world already exists."
                    defaultHint="false"
                    checked={forceWorldCopy}
                    onChange={setForceWorldCopy}
                  />
                  <CheckField
                    label="Force Pack Copy"
                    hint="Always copy packs even if already installed."
                    defaultHint="false"
                    checked={forcePackCopy}
                    onChange={setForcePackCopy}
                  />

                  <div class={`${sectionCls} md:col-span-2`}>
                    Graceful Shutdown
                  </div>
                  <TextField
                    label="Shutdown Announce Delay (sec)"
                    hint="Seconds to wait after announcing before the server stops."
                    defaultHint="0"
                    type="number"
                    value={stopAnnounceDelay}
                    onChange={setStopAnnounceDelay}
                  />
                  <div class="md:col-span-2">
                    <TextField
                      label="Shutdown Message"
                      hint="Command run before shutdown; %delay% is replaced by the delay."
                      defaultHint="say Server shutting down in %delay% seconds"
                      value={stopAnnounce}
                      onChange={setStopAnnounce}
                    />
                  </div>

                  <div class={`${sectionCls} md:col-span-2`}>
                    Initial Permissions & Allowlist
                  </div>
                  <TextField
                    label="Operators (OPS)"
                    hint="Comma or newline-separated XUIDs or Xbox gamertags to make operators."
                    defaultHint="(empty)"
                    value={ops}
                    onChange={setOps}
                  />
                  <TextField
                    label="Members (MEMBERS)"
                    hint="Comma-separated XUIDs or gamertags with member permission."
                    defaultHint="(empty)"
                    value={members}
                    onChange={setMembers}
                  />
                  <TextField
                    label="Visitors (VISITORS)"
                    hint="Comma-separated XUIDs or gamertags with visitor permission."
                    defaultHint="(empty)"
                    value={visitors}
                    onChange={setVisitors}
                  />
                  <TextField
                    label="Allowlist Users"
                    hint="gamertag:xuid pairs (comma or newline separated) added to allowlist.json."
                    defaultHint="(empty)"
                    value={allowListUsers}
                    onChange={setAllowListUsers}
                  />
                  <div class="md:col-span-2">
                    <TextField
                      label="XUID Lookup API"
                      hint="API base URL used to resolve gamertags to XUIDs."
                      defaultHint="https://mcprofile.io/api/v1/bedrock/gamertag"
                      value={xuidApi}
                      onChange={setXuidApi}
                    />
                  </div>

                  <div class={`${sectionCls} md:col-span-2`}>
                    Healthcheck & Remote Console
                  </div>
                  <SelectField
                    label="Healthcheck Mode"
                    hint="auto uses mc-monitor/curl; custom runs your own test command; disabled turns it off."
                    defaultHint="auto"
                    value={hcMode}
                    onChange={(v) => setHcMode(v as typeof hcMode)}
                    options={[["auto", "auto"], ["custom", "custom"], [
                      "disabled",
                      "disabled",
                    ]]}
                  />
                  {hcMode === "custom" && (
                    <TextField
                      label="Custom Test Command"
                      hint="Shell command run inside the container for healthchecks."
                      defaultHint="(required for custom)"
                      value={hcTest}
                      onChange={setHcTest}
                    />
                  )}
                  {hcMode !== "disabled" && (
                    <>
                      <TextField
                        label="Interval (s)"
                        hint="Seconds between healthchecks."
                        defaultHint="30"
                        type="number"
                        value={hcInterval}
                        onChange={setHcInterval}
                      />
                      <TextField
                        label="Timeout (s)"
                        hint="Healthcheck command timeout."
                        defaultHint="10"
                        type="number"
                        value={hcTimeout}
                        onChange={setHcTimeout}
                      />
                      <TextField
                        label="Retries"
                        hint="Consecutive failures before unhealthy."
                        defaultHint="3"
                        type="number"
                        value={hcRetries}
                        onChange={setHcRetries}
                      />
                      <TextField
                        label="Start Period (s)"
                        hint="Grace period after container start."
                        defaultHint="60"
                        type="number"
                        value={hcStartPeriod}
                        onChange={setHcStartPeriod}
                      />
                    </>
                  )}
                  <CheckField
                    label="Enable SSH Console"
                    hint="Expose the itzg remote console over SSH."
                    defaultHint="false"
                    checked={enableSsh}
                    onChange={setEnableSsh}
                  />
                  <TextField
                    label="SSH Bind Address"
                    hint="Remote console bind address inside the container."
                    defaultHint=":2222"
                    value={sshBind}
                    onChange={setSshBind}
                  />
                  <CheckField
                    label="IPv6 Same-Port Fix"
                    hint="RakNet dual-stack fix: bind IPv6 on the same port."
                    defaultHint="false"
                    checked={v6BindFix}
                    onChange={setV6BindFix}
                  />

                  <div class={`${sectionCls} md:col-span-2`}>
                    Script Variables & Extra Env
                  </div>
                  <div class="md:col-span-2">
                    <TextField
                      label="Server Variables (VARIABLES)"
                      hint="key=value pairs or JSON written to config/default/variables.json for Script API."
                      defaultHint="(empty)"
                      value={variables}
                      onChange={setVariables}
                    />
                  </div>
                  <div class="md:col-span-2 flex flex-col gap-1.5">
                    <FieldLabel
                      label="Additional Environment Variables"
                      hint="Extra itzg container env vars. Managed keys (EULA, VERSION, SERVER_PORT, SERVER_NAME, SERVER_UDP_PORTS, TRANSPORT, SERVER_PUBLIC_IP) are controlled by the manager and will be rejected."
                    />
                    {extraEnv.map((row, i) => (
                      <div key={i} class="flex gap-1.5 items-center">
                        <input
                          class={`${inputCls} font-mono text-xs`}
                          placeholder="KEY"
                          value={row.key}
                          onInput={(e) =>
                            setExtraEnv((rows) =>
                              rows.map((r, j) =>
                                j === i
                                  ? {
                                    ...r,
                                    key: (e.target as HTMLInputElement).value
                                      .toUpperCase(),
                                  }
                                  : r
                              )
                            )}
                        />
                        <input
                          class={`${inputCls} text-xs`}
                          placeholder="VALUE"
                          value={row.value}
                          onInput={(e) =>
                            setExtraEnv((rows) =>
                              rows.map((r, j) =>
                                j === i
                                  ? {
                                    ...r,
                                    value: (e.target as HTMLInputElement).value,
                                  }
                                  : r
                              )
                            )}
                        />
                        <button
                          type="button"
                          class="text-gray-500 hover:text-red-400 px-1"
                          title="Remove"
                          onClick={() =>
                            setExtraEnv((rows) =>
                              rows.filter((_, j) =>
                                j !== i
                              )
                            )}
                        >
                          ×
                        </button>
                        {RESERVED_KEYS.has(row.key) && (
                          <span class="text-[10px] text-yellow-400">
                            managed key — will be rejected
                          </span>
                        )}
                      </div>
                    ))}
                    <button
                      type="button"
                      class="text-xs text-emerald-400 hover:text-emerald-300 self-start"
                      onClick={() =>
                        setExtraEnv((
                          rows,
                        ) => [...rows, { key: "", value: "" }])}
                    >
                      + Add variable
                    </button>
                  </div>
                </div>
              )}

              {tab === "bedrock" && (
                <div class="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-3">
                  {PROP_SECTIONS.map((section) => (
                    <>
                      <div
                        key={section.title}
                        class={`${sectionCls} md:col-span-2`}
                      >
                        {section.title}
                      </div>
                      {section.defs.map(renderPropDef)}
                    </>
                  ))}
                  <details class="md:col-span-2">
                    <summary class={`${sectionCls} cursor-pointer select-none`}>
                      Script Debugger & Watchdog
                    </summary>
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-3 mt-2">
                      {DEBUG_DEFS.map(renderPropDef)}
                    </div>
                  </details>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
