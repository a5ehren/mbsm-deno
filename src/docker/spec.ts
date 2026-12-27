import { z } from "zod";
import { isValidIpv4 } from "../config.ts";
import type { DockerCreateSpec } from "./client.ts";
import {
  buildDockerHealthcheck,
  type HealthcheckConfig,
} from "../bedrock/healthcheck.ts";
import { UDP_PORTS_PER_SERVER } from "../bedrock/nethernet.ts";

export const BDS_IMAGE = "itzg/minecraft-bedrock-server";
export const MANAGED_LABEL = "bds-manager.managed";
export const SERVER_ID_LABEL = "bds-manager.server-id";

export const RESERVED_ENV_KEYS = new Set([
  "EULA",
  "VERSION",
  "SERVER_PORT",
  "SERVER_NAME",
  "SERVER_UDP_PORTS",
  "TRANSPORT",
  "SERVER_PUBLIC_IP",
]);

export const DEFAULT_NOFILE_LIMIT = 65536;

export const ContainerConfigSchema = z.object({
  imageTag: z.string().regex(/^[A-Za-z0-9._-]+$/).max(64).default("latest"),
  restartPolicy: z.enum(["unless-stopped", "always", "on-failure", "no"])
    .default("unless-stopped"),
  env: z.record(
    z.string().regex(
      /^[A-Z][A-Z0-9_]*$/,
      "Environment variable key must be UPPER_SNAKE_CASE",
    ),
    z.string().max(4096).refine(
      (v) => !v.includes("\0"),
      "Environment variable value cannot contain NUL",
    ),
  ).default({}),
  nofileLimit: z.number().int().refine(
    (n) => n === 0 || (n >= 1024 && n <= 1048576),
    "nofileLimit must be 0 (inherit daemon default) or between 1024 and 1048576",
  ).default(DEFAULT_NOFILE_LIMIT),
  publicIp: z.string().refine(
    (v) => v === "" || isValidIpv4(v),
    "publicIp must be a valid IPv4 address or empty",
  ).default(""),
});
export type ContainerConfig = z.infer<typeof ContainerConfigSchema>;
export const DEFAULT_CONTAINER_CONFIG: ContainerConfig = {
  imageTag: "latest",
  restartPolicy: "unless-stopped",
  env: {},
  nofileLimit: DEFAULT_NOFILE_LIMIT,
  publicIp: "",
};

export function parseContainerConfig(
  raw: string | undefined | null,
): ContainerConfig {
  if (!raw) return { ...DEFAULT_CONTAINER_CONFIG, env: {} };
  try {
    const result = ContainerConfigSchema.safeParse(JSON.parse(raw));
    if (result.success) return result.data;
  } catch {
    // corrupt json
  }
  return { ...DEFAULT_CONTAINER_CONFIG, env: {} };
}

export interface ServerSpecInput {
  id: string;
  name: string;
  version: string;
  memoryMb: number;
  gamePort: number;
  udpStart: number;
  transport: "nethernet" | "raknet";
  healthcheck: HealthcheckConfig;
  containerConfig?: ContainerConfig;
  publicIp?: string;
}

export function buildContainerSpec(
  server: ServerSpecInput,
  hostServerPath: string,
): DockerCreateSpec {
  const exposedPorts: Record<string, Record<string, never>> = {};
  const portBindings: Record<string, { HostPort: string }[]> = {};

  const bind = (port: number, proto: "tcp" | "udp") => {
    const key = `${port}/${proto}`;
    exposedPorts[key] = {};
    portBindings[key] = [{ HostPort: String(port) }];
  };

  bind(server.gamePort, "tcp");
  bind(server.gamePort, "udp");
  for (let i = 0; i < UDP_PORTS_PER_SERVER; i++) {
    bind(server.udpStart + i, "udp");
  }

  const cc = server.containerConfig ?? DEFAULT_CONTAINER_CONFIG;

  const effectivePublicIp = cc.publicIp || server.publicIp || "";
  const udpEnd = server.udpStart + UDP_PORTS_PER_SERVER - 1;
  const env = [
    "EULA=TRUE",
    `VERSION=${server.version}`,
    `SERVER_PORT=${server.gamePort}`,
    `SERVER_NAME=${server.name}`,
    `TRANSPORT=${server.transport}`,
  ];
  if (server.transport === "nethernet") {
    env.push(
      `SERVER_UDP_PORTS=${server.udpStart}-${udpEnd}:${server.udpStart}-${udpEnd}`,
    );
  }
  if (effectivePublicIp) {
    env.push(`SERVER_PUBLIC_IP=${effectivePublicIp}`);
  }
  for (
    const [key, value] of Object.entries(cc.env).sort(([a], [b]) =>
      a.localeCompare(b)
    )
  ) {
    if (!RESERVED_ENV_KEYS.has(key) && value.length > 0) {
      env.push(`${key}=${value}`);
    }
  }

  return {
    Image: cc.imageTag === "latest" ? BDS_IMAGE : `${BDS_IMAGE}:${cc.imageTag}`,
    Labels: {
      [MANAGED_LABEL]: "true",
      [SERVER_ID_LABEL]: server.id,
    },
    Env: env,
    ExposedPorts: exposedPorts,
    OpenStdin: true,
    HostConfig: {
      PortBindings: portBindings,
      Memory: server.memoryMb * 1024 * 1024,
      Binds: [`${hostServerPath}:/data`],
      RestartPolicy: { Name: cc.restartPolicy },
      ...(cc.nofileLimit > 0
        ? {
          Ulimits: [
            { Name: "nofile", Soft: cc.nofileLimit, Hard: cc.nofileLimit },
          ],
        }
        : {}),
    },
    Healthcheck: buildDockerHealthcheck(server.healthcheck),
  };
}
