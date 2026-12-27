import { randomBytes } from "node:crypto";
import path from "node:path";
import { z } from "zod";

export function isValidIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith("0")) return false;
    const n = Number(part);
    if (n > 255) return false;
  }
  return true;
}

const configSchema = z.object({
  port: z.coerce.number().int().min(1).max(65535).default(3001),
  host: z.string().default("0.0.0.0"),
  dataDir: z.string().min(1, "DATA_DIR is required"),
  dockerHost: z.string().min(1).default(
    Deno.build.os === "windows"
      ? "tcp://localhost:2375"
      : "/var/run/docker.sock",
  ),
  hostDataDir: z.string().optional(),
  loginPassword: z.string().min(1, "LOGIN_PASSWORD is required"),
  sessionSecret: z.string().optional(),
  maxLoginAttempts: z.coerce.number().int().positive().default(5),
  loginLockoutMinutes: z.coerce.number().int().positive().default(15),
  publicIp: z.string().default("").refine(
    (v) => v === "" || isValidIpv4(v),
    "PUBLIC_IP must be a strict IPv4 address",
  ),
  maxUploadMb: z.coerce.number().int().positive().default(500),
  nodeEnv: z.enum(["development", "production", "test"]).default("development"),
  trustProxy: z.string().default("false").transform((v) =>
    v === "true" || v === "1"
  ),
});

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  dockerHost: string;
  hostDataDir?: string;
  loginPassword: string;
  sessionSecret: string;
  maxLoginAttempts: number;
  loginLockoutMinutes: number;
  publicIp: string;
  maxUploadMb: number;
  nodeEnv: "development" | "production" | "test";
  trustProxy: boolean;
}

export function loadConfig(
  env?: Record<string, string | undefined>,
): AppConfig {
  const source = env ?? Deno.env.toObject();
  const input: Record<string, string> = {};
  const keyMap: Record<string, keyof AppConfig | string> = {
    PORT: "port",
    HOST: "host",
    DATA_DIR: "dataDir",
    DOCKER_HOST: "dockerHost",
    HOST_DATA_DIR: "hostDataDir",
    LOGIN_PASSWORD: "loginPassword",
    SESSION_SECRET: "sessionSecret",
    MAX_LOGIN_ATTEMPTS: "maxLoginAttempts",
    LOGIN_LOCKOUT_MINUTES: "loginLockoutMinutes",
    PUBLIC_IP: "publicIp",
    MAX_UPLOAD_MB: "maxUploadMb",
    NODE_ENV: "nodeEnv",
    TRUST_PROXY: "trustProxy",
  };
  for (const [envKey, field] of Object.entries(keyMap)) {
    const value = source[envKey];
    if (value !== undefined) input[field] = value;
  }

  const parsed = configSchema.safeParse(input);
  if (!parsed.success) {
    const fieldToEnv: Record<string, string> = {};
    for (const [envKey, field] of Object.entries(keyMap)) {
      fieldToEnv[field] = envKey;
    }
    const issues = parsed.error.issues
      .map((i) => {
        const field = String(i.path[0] ?? "");
        return `${fieldToEnv[field] ?? field}: ${i.message}`;
      })
      .join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }

  const cfg = parsed.data;
  return {
    ...cfg,
    dataDir: path.resolve(cfg.dataDir),
    hostDataDir: cfg.hostDataDir || undefined,
    sessionSecret: cfg.sessionSecret && cfg.sessionSecret.length > 0
      ? cfg.sessionSecret
      : randomBytes(32).toString("hex"),
  };
}

export async function ensureDataDirs(dataDir: string): Promise<void> {
  for (const sub of ["", ".tmp", "servers", "backups", "library"]) {
    await Deno.mkdir(path.join(dataDir, sub), { recursive: true });
  }
}
