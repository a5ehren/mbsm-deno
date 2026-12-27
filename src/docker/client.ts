import http from "node:http";
import { demuxDockerBuffer, demuxDockerFrames } from "./stream.ts";

export class DockerApiError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = "DockerApiError";
  }
}

export interface DockerPortBinding {
  IP?: string;
  PrivatePort: number;
  PublicPort?: number;
  Type: string;
}

export interface DockerContainerSummary {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  Labels: Record<string, string>;
  Ports: DockerPortBinding[];
}

export interface DockerContainerInspect {
  Id: string;
  Name: string;
  State: {
    Status: string;
    Running: boolean;
    Health?: { Status: string };
  };
  Config: {
    Env: string[];
    Labels: Record<string, string>;
  };
  HostConfig: {
    Memory?: number;
    Binds?: string[];
  };
  Mounts: { Type: string; Source: string; Destination: string }[];
}

export interface DockerCreateSpec {
  Image: string;
  Labels?: Record<string, string>;
  Env?: string[];
  ExposedPorts?: Record<string, Record<string, never>>;
  OpenStdin?: boolean;
  HostConfig?: {
    PortBindings?: Record<string, { HostPort: string }[]>;
    Memory?: number;
    Binds?: string[];
    RestartPolicy?: { Name: string };
    Ulimits?: { Name: string; Soft: number; Hard: number }[];
  };
  Healthcheck?: {
    Test: string[];
    Interval?: number;
    Timeout?: number;
    Retries?: number;
    StartPeriod?: number;
  };
}

export interface DockerEvent {
  Type: string;
  Action: string;
  Actor: {
    ID: string;
    Attributes: Record<string, string>;
  };
  time: number;
  timeNano: number;
}

type DockerConnection =
  | { kind: "unix"; socketPath: string }
  | { kind: "tcp"; hostname: string; port: number };

export function parseDockerHost(dockerHost: string): DockerConnection {
  if (dockerHost.startsWith("tcp://") || dockerHost.startsWith("http://")) {
    const url = new URL(dockerHost.replace(/^tcp:\/\//, "http://"));
    return {
      kind: "tcp",
      hostname: url.hostname,
      port: url.port ? Number(url.port) : 2375,
    };
  }
  const socketPath = dockerHost.startsWith("unix://")
    ? dockerHost.slice("unix://".length)
    : dockerHost;
  return { kind: "unix", socketPath };
}

async function* iterateNodeStream(
  stream: http.IncomingMessage,
): AsyncGenerator<Uint8Array> {
  for await (
    const chunk of stream as unknown as AsyncIterable<Uint8Array | string>
  ) {
    yield typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk;
  }
}

async function readAll(stream: http.IncomingMessage): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const chunk of iterateNodeStream(stream)) parts.push(chunk);
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export class DockerClient {
  private conn: DockerConnection;

  constructor(dockerHost: string) {
    this.conn = parseDockerHost(dockerHost);
  }

  private rawRequest(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<
    { status: number; res: http.IncomingMessage; req: http.ClientRequest }
  > {
    return new Promise((resolve, reject) => {
      const options: http.RequestOptions = {
        method,
        path: `/v1.45${path}`,
        headers: body !== undefined
          ? { "Content-Type": "application/json" }
          : undefined,
      };
      if (this.conn.kind === "unix") {
        options.socketPath = this.conn.socketPath;
      } else {
        options.hostname = this.conn.hostname;
        options.port = this.conn.port;
      }
      const req = http.request(
        options,
        (res) => resolve({ status: res.statusCode ?? 0, res, req }),
      );
      req.on("error", reject);
      if (signal) {
        const onAbort = () => {
          req.destroy(new Error("aborted"));
        };
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener("abort", onAbort, { once: true });
        }
      }
      if (body !== undefined) req.write(JSON.stringify(body));
      req.end();
    });
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    okStatuses: number[] = [200, 201, 204],
  ): Promise<{ status: number; data: Uint8Array }> {
    const { status, res } = await this.rawRequest(method, path, body);
    const data = await readAll(res);
    if (!okStatuses.includes(status)) {
      throw new DockerApiError(status, this.extractErrorMessage(data, status));
    }
    return { status, data };
  }

  private extractErrorMessage(data: Uint8Array, status: number): string {
    const text = new TextDecoder().decode(data);
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed?.message === "string") return parsed.message;
    } catch {
      // not json
    }
    return text.trim() || `Docker API error (HTTP ${status})`;
  }

  private async requestJson<T>(
    method: string,
    path: string,
    body?: unknown,
    okStatuses?: number[],
  ): Promise<T> {
    const { data } = await this.request(method, path, body, okStatuses);
    const text = new TextDecoder().decode(data).trim();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  listContainers(
    all = true,
    filters?: Record<string, string[]>,
  ): Promise<DockerContainerSummary[]> {
    let path = `/containers/json?all=${all ? 1 : 0}`;
    if (filters) {
      path += `&filters=${encodeURIComponent(JSON.stringify(filters))}`;
    }
    return this.requestJson<DockerContainerSummary[]>("GET", path);
  }

  inspectContainer(id: string): Promise<DockerContainerInspect> {
    return this.requestJson<DockerContainerInspect>(
      "GET",
      `/containers/${encodeURIComponent(id)}/json`,
    );
  }

  createContainer(
    name: string,
    spec: DockerCreateSpec,
  ): Promise<{ Id: string; Warnings: string[] }> {
    return this.requestJson<{ Id: string; Warnings: string[] }>(
      "POST",
      `/containers/create?name=${encodeURIComponent(name)}`,
      spec,
      [201],
    );
  }

  async startContainer(id: string): Promise<void> {
    await this.request(
      "POST",
      `/containers/${encodeURIComponent(id)}/start`,
      undefined,
      [204, 304],
    );
  }

  async stopContainer(id: string, timeoutSeconds?: number): Promise<void> {
    const query = timeoutSeconds !== undefined ? `?t=${timeoutSeconds}` : "";
    await this.request(
      "POST",
      `/containers/${encodeURIComponent(id)}/stop${query}`,
      undefined,
      [204, 304],
    );
  }

  async restartContainer(id: string, timeoutSeconds?: number): Promise<void> {
    const query = timeoutSeconds !== undefined ? `?t=${timeoutSeconds}` : "";
    await this.request(
      "POST",
      `/containers/${encodeURIComponent(id)}/restart${query}`,
      undefined,
      [204],
    );
  }

  async removeContainer(id: string, force = false): Promise<void> {
    await this.request(
      "DELETE",
      `/containers/${encodeURIComponent(id)}${force ? "?force=1" : ""}`,
      undefined,
      [204],
    );
  }

  async getContainerLogs(
    id: string,
    opts: {
      tail?: number;
      since?: number;
      timestamps?: boolean;
      tty?: boolean;
    } = {},
  ): Promise<string> {
    const params = new URLSearchParams({ stdout: "1", stderr: "1" });
    if (opts.tail !== undefined) params.set("tail", String(opts.tail));
    if (opts.since !== undefined) params.set("since", String(opts.since));
    if (opts.timestamps) params.set("timestamps", "1");
    const { data } = await this.request(
      "GET",
      `/containers/${encodeURIComponent(id)}/logs?${params}`,
    );
    if (opts.tty) return new TextDecoder().decode(data);
    const frames = demuxDockerBuffer(data);
    return frames.map((f) => new TextDecoder().decode(f.data)).join("");
  }

  async *streamContainerLogs(
    id: string,
    opts: {
      tail?: number;
      follow?: boolean;
      signal?: AbortSignal;
      tty?: boolean;
    } = {},
  ): AsyncIterable<{ stream: "stdout" | "stderr"; text: string }> {
    const params = new URLSearchParams({ stdout: "1", stderr: "1" });
    if (opts.tail !== undefined) params.set("tail", String(opts.tail));
    params.set("follow", opts.follow === false ? "0" : "1");
    const { status, res, req } = await this.rawRequest(
      "GET",
      `/containers/${encodeURIComponent(id)}/logs?${params}`,
      undefined,
      opts.signal,
    );
    if (status !== 200) {
      const data = await readAll(res);
      throw new DockerApiError(status, this.extractErrorMessage(data, status));
    }
    const cleanup = () => req.destroy();
    opts.signal?.addEventListener("abort", cleanup, { once: true });
    try {
      const decoder = new TextDecoder();
      if (opts.tty) {
        for await (const chunk of iterateNodeStream(res)) {
          yield {
            stream: "stdout" as const,
            text: decoder.decode(chunk, { stream: true }),
          };
        }
      } else {
        for await (const frame of demuxDockerFrames(iterateNodeStream(res))) {
          yield {
            stream: frame.stream,
            text: decoder.decode(frame.data, { stream: true }),
          };
        }
      }
    } finally {
      cleanup();
    }
  }

  async execCommand(
    id: string,
    cmd: string[],
  ): Promise<{ exitCode: number; output: string }> {
    const created = await this.requestJson<{ Id: string }>(
      "POST",
      `/containers/${encodeURIComponent(id)}/exec`,
      { AttachStdout: true, AttachStderr: true, Tty: false, Cmd: cmd },
      [201],
    );
    const { status, res } = await this.rawRequest(
      "POST",
      `/exec/${created.Id}/start`,
      {
        Detach: false,
        Tty: false,
      },
    );
    const data = await readAll(res);
    if (status !== 200) {
      throw new DockerApiError(status, this.extractErrorMessage(data, status));
    }
    const frames = demuxDockerBuffer(data);
    const output = frames.map((f) => new TextDecoder().decode(f.data)).join("");
    const inspect = await this.requestJson<{ ExitCode: number }>(
      "GET",
      `/exec/${created.Id}/json`,
    );
    return { exitCode: inspect.ExitCode, output };
  }

  async pullImage(fromImage: string, tag = "latest"): Promise<void> {
    const params = new URLSearchParams({ fromImage, tag });
    const { status, res } = await this.rawRequest(
      "POST",
      `/images/create?${params}`,
    );
    const data = await readAll(res);
    if (status !== 200) {
      throw new DockerApiError(status, this.extractErrorMessage(data, status));
    }
    const text = new TextDecoder().decode(data);
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed.error) {
          throw new DockerApiError(500, String(parsed.error));
        }
      } catch (err) {
        if (err instanceof DockerApiError) throw err;
        // unparseable progress line, ignore
      }
    }
  }

  async *streamEvents(
    filters?: Record<string, string[]>,
    signal?: AbortSignal,
  ): AsyncIterable<DockerEvent> {
    let path = "/events";
    if (filters) {
      path += `?filters=${encodeURIComponent(JSON.stringify(filters))}`;
    }
    const { status, res, req } = await this.rawRequest(
      "GET",
      path,
      undefined,
      signal,
    );
    if (status !== 200) {
      const data = await readAll(res);
      throw new DockerApiError(status, this.extractErrorMessage(data, status));
    }
    const cleanup = () => {
      try {
        res.destroy();
        req.destroy();
      } catch {
        // already closed
      }
    };
    signal?.addEventListener("abort", cleanup, { once: true });
    const decoder = new TextDecoder();
    let pending = "";
    try {
      for await (const chunk of iterateNodeStream(res)) {
        pending += decoder.decode(chunk, { stream: true });
        let idx: number;
        while ((idx = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, idx).trim();
          pending = pending.slice(idx + 1);
          if (!line) continue;
          try {
            yield JSON.parse(line) as DockerEvent;
          } catch {
            // partial/invalid line, skip
          }
        }
      }
    } finally {
      cleanup();
    }
  }
}
