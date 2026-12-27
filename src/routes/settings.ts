import { Hono } from "hono";
import { z } from "zod";
import { isValidIpv4 } from "../config.ts";
import { zValidator } from "@hono/zod-validator";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";

const settingsSchema = z.object({
  public_ip: z.string().optional(),
  udp_range_base: z.string().regex(/^\d+$/).optional(),
  wg_public_iface: z.string().min(1).optional(),
  wg_interface: z.string().min(1).optional(),
  wg_home_ip: z.string().min(1).optional(),
}).strict();

export function createSettingsRoutes(lifecycle: ServerLifecycleService) {
  return new Hono()
    .get(
      "/settings",
      (c) => {
        // informational-only hint for the UI (never security-relevant): the
        // host portion of the URL the browser used, when it's a non-loopback
        // IPv4 address — a decent guess at the Docker host's LAN IP
        let requestHostIp: string | null = null;
        const rawHost = (c.req.header("host") ?? "").split(",")[0].trim();
        if (!rawHost.startsWith("[")) {
          const hostOnly = rawHost.includes(":")
            ? rawHost.slice(0, rawHost.lastIndexOf(":"))
            : rawHost;
          if (
            isValidIpv4(hostOnly) && !hostOnly.startsWith("127.") &&
            hostOnly !== "0.0.0.0"
          ) {
            requestHostIp = hostOnly;
          }
        }
        return c.json({ settings: lifecycle.getSettings(), requestHostIp });
      },
    )
    .put(
      "/settings",
      zValidator("json", settingsSchema, (result, c) => {
        if (!result.success) {
          const message = result.error.issues.map((i) => i.message).join("; ");
          return c.json({ error: message, code: "VALIDATION_ERROR" }, 400);
        }
      }),
      async (c) =>
        c.json({
          settings: await lifecycle.updateSettings(c.req.valid("json")),
        }),
    )
    .get("/wireguard", (c) => c.json(lifecycle.getWireguard()));
}
