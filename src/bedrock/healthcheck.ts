import { z } from "zod";

export const HealthcheckConfigSchema = z.object({
  mode: z.enum(["auto", "custom", "disabled"]),
  test: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)])
    .optional(),
  interval: z.number().int().min(5).max(3600).default(30),
  timeout: z.number().int().min(1).max(300).default(10),
  retries: z.number().int().min(1).max(20).default(3),
  startPeriod: z.number().int().min(0).max(600).default(60),
}).refine((cfg) => cfg.mode !== "custom" || cfg.test !== undefined, {
  message: "test is required when mode is custom",
  path: ["test"],
});

export type HealthcheckConfig = z.infer<typeof HealthcheckConfigSchema>;

export const DEFAULT_HEALTHCHECK: HealthcheckConfig = {
  mode: "auto",
  interval: 30,
  timeout: 10,
  retries: 3,
  startPeriod: 60,
};

export interface DockerHealthcheck {
  Test: string[];
  Interval?: number;
  Timeout?: number;
  Retries?: number;
  StartPeriod?: number;
}

const AUTO_TEST =
  'curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:${SERVER_PORT:-19132}/v1/join" || mc-monitor status-bedrock --host 127.0.0.1 --port "${SERVER_PORT:-19132}"';

export function buildDockerHealthcheck(
  cfg: HealthcheckConfig,
): DockerHealthcheck {
  if (cfg.mode === "disabled") {
    return { Test: ["NONE"] };
  }
  const test = cfg.mode === "auto"
    ? ["CMD-SHELL", AUTO_TEST]
    : Array.isArray(cfg.test)
    ? cfg.test
    : ["CMD-SHELL", cfg.test as string];
  return {
    Test: test,
    Interval: cfg.interval * 1e9,
    Timeout: cfg.timeout * 1e9,
    Retries: cfg.retries,
    StartPeriod: cfg.startPeriod * 1e9,
  };
}
