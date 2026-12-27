import path from "node:path";
import { AppError } from "../errors.ts";
import { isValidIpv4 } from "../config.ts";
import { UDP_PORTS_PER_SERVER } from "./nethernet.ts";

export function parseServerProperties(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key && !(key in result)) result[key] = value;
  }
  return result;
}

export interface UpdatePropertiesOptions {
  udpStart?: number;
  publicIp?: string;
  transport?: "nethernet" | "raknet";
  forceTransport?: boolean;
}

export function updateServerProperties(
  content: string,
  updates: Record<string, string>,
  opts?: UpdatePropertiesOptions,
): string {
  if (opts?.publicIp && !isValidIpv4(opts.publicIp)) {
    throw new AppError(
      400,
      `Invalid public IP: ${opts.publicIp}`,
      "INVALID_PUBLIC_IP",
    );
  }

  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = content.length === 0 || content.endsWith("\n");
  const lines = content.length === 0 ? [] : content.split(/\r?\n/);
  // drop the artifactual empty tail from a trailing newline; re-added at the end
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();

  const appliedUpdates = new Set<string>();
  const output: string[] = [];
  let udpInsertIndex = -1;
  let sawTransport = false;

  const keyOf = (line: string): string | null => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return null;
    const eq = line.indexOf("=");
    if (eq < 0) return null;
    return line.slice(0, eq).trim();
  };

  for (const line of lines) {
    const key = keyOf(line);
    if (key === null) {
      output.push(line);
      continue;
    }
    if (key === "server-udp-ports") {
      if (opts?.udpStart !== undefined) {
        if (udpInsertIndex === -1) udpInsertIndex = output.length;
        continue; // strip old udp lines (legacy 16-line or range format)
      }
      output.push(line);
      continue;
    }
    if (key === "server-public-ip" && opts?.publicIp !== undefined) {
      if (!appliedUpdates.has("server-public-ip")) {
        output.push(`server-public-ip=${opts.publicIp}`);
        appliedUpdates.add("server-public-ip");
      }
      continue; // drop duplicates — opts.publicIp is authoritative
    }
    if (key === "transport") sawTransport = true;
    if (key in updates) {
      if (!appliedUpdates.has(key)) {
        output.push(`${key}=${updates[key]}`);
        appliedUpdates.add(key);
      }
      continue; // drop duplicates of updated keys
    }
    output.push(line);
  }

  // transport rule
  const transportValue = opts?.transport ?? "nethernet";
  if (opts?.forceTransport) {
    let replaced = false;
    for (let i = 0; i < output.length; i++) {
      if (keyOf(output[i]) === "transport") {
        if (!replaced) {
          output[i] = `transport=${transportValue}`;
          replaced = true;
        } else {
          output.splice(i, 1);
          i--;
        }
      }
    }
    if (!replaced) output.push(`transport=${transportValue}`);
  } else if (!sawTransport && opts) {
    output.push(`transport=${transportValue}`);
  }

  // nethernet udp range — BDS 1.26.70+ wants a single port range line and
  // warns on IP prefixes; the address is advertised via server-public-ip
  if (opts?.udpStart !== undefined) {
    const udpEnd = opts.udpStart + UDP_PORTS_PER_SERVER - 1;
    const rangeLine =
      `server-udp-ports=${opts.udpStart}-${udpEnd}:${opts.udpStart}-${udpEnd}`;
    const at = udpInsertIndex >= 0 ? udpInsertIndex : output.length;
    output.splice(at, 0, rangeLine);
  }

  // append server-public-ip when it never existed in the file — even when
  // empty, so clearing public_ip actually clears the property
  if (
    opts?.publicIp !== undefined && !appliedUpdates.has("server-public-ip")
  ) {
    output.push(`server-public-ip=${opts.publicIp}`);
    appliedUpdates.add("server-public-ip");
  }

  // append remaining updates
  for (const [key, value] of Object.entries(updates)) {
    if (key === "server-udp-ports") continue;
    if (
      key === "server-public-ip" &&
      (opts?.publicIp !== undefined || appliedUpdates.has("server-public-ip"))
    ) continue;
    if (!appliedUpdates.has(key)) {
      output.push(`${key}=${value}`);
    }
  }

  let result = output.join(eol);
  if (trailingNewline && result.length > 0) result += eol;
  return result;
}

export async function readServerPropertiesFile(
  filePath: string,
): Promise<string> {
  try {
    return await Deno.readTextFile(filePath);
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) return "";
    throw err;
  }
}

export async function writeServerPropertiesFile(
  filePath: string,
  content: string,
): Promise<void> {
  const tmp = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${crypto.randomUUID()}.tmp`,
  );
  await Deno.writeTextFile(tmp, content);
  await Deno.rename(tmp, filePath);
}
