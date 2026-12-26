import type { DockerCreateSpec } from "./client.ts";
import {
  buildDockerHealthcheck,
  type HealthcheckConfig,
} from "../bedrock/healthcheck.ts";
import { UDP_PORTS_PER_SERVER } from "../bedrock/nethernet.ts";

export const BDS_IMAGE = "itzg/minecraft-bedrock-server";
export const MANAGED_LABEL = "bds-manager.managed";
export const SERVER_ID_LABEL = "bds-manager.server-id";

export interface ServerSpecInput {
  id: string;
  name: string;
  version: string;
  memoryMb: number;
  gamePort: number;
  udpStart: number;
  transport: "nethernet" | "raknet";
  healthcheck: HealthcheckConfig;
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

  return {
    Image: BDS_IMAGE,
    Labels: {
      [MANAGED_LABEL]: "true",
      [SERVER_ID_LABEL]: server.id,
    },
    Env: [
      "EULA=TRUE",
      `VERSION=${server.version}`,
      `SERVER_PORT=${server.gamePort}`,
      `SERVER_NAME=${server.name}`,
    ],
    ExposedPorts: exposedPorts,
    HostConfig: {
      PortBindings: portBindings,
      Memory: server.memoryMb * 1024 * 1024,
      Binds: [`${hostServerPath}:/data`],
      RestartPolicy: { Name: "unless-stopped" },
    },
    Healthcheck: buildDockerHealthcheck(server.healthcheck),
  };
}
