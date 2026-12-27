import { z } from "zod";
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
]);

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
});
export type ContainerConfig = z.infer<typeof ContainerConfigSchema>;
export const DEFAULT_CONTAINER_CONFIG: ContainerConfig = {
  imageTag: "latest",
  restartPolicy: "unless-stopped",
  env: {},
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

  const env = [
    "EULA=TRUE",
    `VERSION=${server.version}`,
    `SERVER_PORT=${server.gamePort}`,
    `SERVER_NAME=${server.name}`,
  ];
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
    HostConfig: {
      PortBindings: portBindings,
      Memory: server.memoryMb * 1024 * 1024,
      Binds: [`${hostServerPath}:/data`],
      RestartPolicy: { Name: cc.restartPolicy },
    },
    Healthcheck: buildDockerHealthcheck(server.healthcheck),
  };
}
