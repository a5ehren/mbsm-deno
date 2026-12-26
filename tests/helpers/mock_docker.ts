// In-process fake Docker Engine API for integration tests.

export interface MockContainer {
  id: string;
  name: string;
  spec: Record<string, unknown>;
  running: boolean;
  status: string;
  health: string | null;
  logs: { stream: 1 | 2; text: string }[];
  execs: Map<string, { cmd: string[] }>;
}

function dockerFrame(streamType: 1 | 2, text: string): Uint8Array<ArrayBuffer> {
  const payload = new TextEncoder().encode(text);
  const out = new Uint8Array(new ArrayBuffer(8 + payload.length));
  out[0] = streamType;
  out[4] = (payload.length >>> 24) & 0xff;
  out[5] = (payload.length >>> 16) & 0xff;
  out[6] = (payload.length >>> 8) & 0xff;
  out[7] = payload.length & 0xff;
  out.set(payload, 8);
  return out;
}

let nextId = 1;
function makeId(): string {
  return (nextId++).toString(16).padStart(64, "0").slice(0, 64);
}

export class MockDocker {
  containers = new Map<string, MockContainer>();
  pulledImages = new Set<string>();
  execScript:
    | ((
      cmd: string[],
      container: MockContainer,
    ) => { exitCode: number; output: string })
    | null = null;
  private server: Deno.HttpServer | null = null;
  private eventWriters = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private logWriters = new Map<
    string,
    Set<ReadableStreamDefaultController<Uint8Array>>
  >();
  port = 0;
  transitions: { id: string; action: string }[] = [];

  get host(): string {
    return `tcp://127.0.0.1:${this.port}`;
  }

  start(): void {
    this.server = Deno.serve(
      { hostname: "127.0.0.1", port: 0 },
      (req) => this.handle(req),
    );
    // Deno.serve with port 0: read the actual port from the server addr
    const addr = this.server.addr as Deno.NetAddr;
    this.port = addr.port;
  }

  async close(): Promise<void> {
    for (const w of this.eventWriters) {
      try {
        w.close();
      } catch {
        // closed
      }
    }
    for (const set of this.logWriters.values()) {
      for (const w of set) {
        try {
          w.close();
        } catch {
          // closed
        }
      }
    }
    await this.server?.shutdown();
  }

  createFixture(opts: {
    name: string;
    env?: string[];
    memoryBytes?: number;
    running?: boolean;
    managed?: boolean;
    serverId?: string;
    dataSource?: string;
  }): MockContainer {
    const id = makeId();
    const labels: Record<string, string> = {};
    if (opts.managed) labels["bds-manager.managed"] = "true";
    if (opts.serverId) labels["bds-manager.server-id"] = opts.serverId;
    const container: MockContainer = {
      id,
      name: opts.name,
      spec: {
        Image: "itzg/minecraft-bedrock-server",
        Env: opts.env ?? ["EULA=TRUE"],
        Labels: labels,
        ExposedPorts: {},
        HostConfig: {
          Memory: opts.memoryBytes ?? 0,
          Binds: opts.dataSource ? [`${opts.dataSource}:/data`] : [],
        },
      },
      running: opts.running ?? false,
      status: opts.running ? "running" : "created",
      health: null,
      logs: [],
      execs: new Map(),
    };
    this.containers.set(id, container);
    return container;
  }

  private json(data: unknown, status = 200): Response {
    return new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  private error(status: number, message: string): Response {
    return this.json({ message }, status);
  }

  private summary(c: MockContainer) {
    const ports: unknown[] = [];
    const hostConfig = c.spec.HostConfig as {
      PortBindings?: Record<string, { HostPort: string }[]>;
    };
    for (
      const [key, bindings] of Object.entries(hostConfig?.PortBindings ?? {})
    ) {
      const [port, proto] = key.split("/");
      for (const b of bindings) {
        ports.push({
          IP: "0.0.0.0",
          PrivatePort: Number(port),
          PublicPort: Number(b.HostPort),
          Type: proto,
        });
      }
    }
    return {
      Id: c.id,
      Names: [`/${c.name}`],
      Image: (c.spec.Image as string) ?? "",
      State: c.status,
      Status: c.status,
      Labels: (c.spec.Labels as Record<string, string>) ?? {},
      Ports: ports,
    };
  }

  private inspect(c: MockContainer) {
    const hostConfig = (c.spec.HostConfig ?? {}) as Record<string, unknown>;
    const binds = (hostConfig.Binds as string[]) ?? [];
    return {
      Id: c.id,
      Name: `/${c.name}`,
      State: {
        Status: c.status,
        Running: c.running,
        ...(c.health ? { Health: { Status: c.health } } : {}),
      },
      Config: {
        Env: (c.spec.Env as string[]) ?? [],
        Labels: (c.spec.Labels as Record<string, string>) ?? {},
      },
      HostConfig: hostConfig,
      Mounts: binds.map((b) => {
        const [src, dest] = b.split(":");
        return { Type: "bind", Source: src, Destination: dest };
      }),
    };
  }

  emitEvent(
    action: string,
    containerId: string,
    attributes: Record<string, string> = {},
  ): void {
    const container = this.containers.get(containerId);
    const event = {
      Type: "container",
      Action: action,
      Actor: {
        ID: containerId,
        Attributes: {
          name: container?.name ?? "unknown",
          ...((container?.spec.Labels as Record<string, string>) ?? {}),
          ...attributes,
        },
      },
      time: Math.floor(Date.now() / 1000),
      timeNano: Date.now() * 1e6,
    };
    const line = new TextEncoder().encode(JSON.stringify(event) + "\n");
    for (const writer of this.eventWriters) {
      try {
        writer.enqueue(line);
      } catch {
        this.eventWriters.delete(writer);
      }
    }
  }

  appendLog(containerId: string, text: string, streamType: 1 | 2 = 1): void {
    const container = this.containers.get(containerId);
    if (!container) return;
    container.logs.push({ stream: streamType, text });
    const frame = dockerFrame(streamType, text);
    const writers = this.logWriters.get(containerId);
    if (writers) {
      for (const writer of writers) {
        try {
          writer.enqueue(frame);
        } catch {
          writers.delete(writer);
        }
      }
    }
  }

  setHealth(containerId: string, health: string): void {
    const container = this.containers.get(containerId);
    if (!container) return;
    container.health = health;
    this.emitEvent(`health_status: ${health}`, containerId);
  }

  private findContainer(idOrName: string): MockContainer | undefined {
    if (this.containers.has(idOrName)) return this.containers.get(idOrName);
    for (const c of this.containers.values()) {
      if (
        c.id.startsWith(idOrName) || c.name === idOrName ||
        `/${c.name}` === idOrName
      ) return c;
    }
    return undefined;
  }

  private async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/v1\.45/, "");
    const method = req.method;
    const seg = path.split("/").filter(Boolean);

    // GET /containers/json
    if (method === "GET" && path === "/containers/json") {
      const all = url.searchParams.get("all") === "1";
      let list = [...this.containers.values()];
      if (!all) list = list.filter((c) => c.running);
      const filtersParam = url.searchParams.get("filters");
      if (filtersParam) {
        try {
          const filters = JSON.parse(filtersParam) as Record<string, string[]>;
          if (filters.label) {
            list = list.filter((c) => {
              const labels = (c.spec.Labels as Record<string, string>) ?? {};
              return filters.label.some((l: string) => l in labels);
            });
          }
        } catch {
          // ignore bad filters
        }
      }
      return this.json(list.map((c) => this.summary(c)));
    }

    // GET /events
    if (method === "GET" && path === "/events") {
      const encoder = new TextEncoder();
      let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
        null;
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          controllerRef = controller;
          this.eventWriters.add(controller);
        },
        cancel: () => {
          if (controllerRef) this.eventWriters.delete(controllerRef);
        },
      });
      void encoder;
      return new Response(stream, {
        headers: {
          "Content-Type": "application/json",
          "Transfer-Encoding": "chunked",
        },
      });
    }

    // POST /images/create
    if (method === "POST" && path === "/images/create") {
      const fromImage = url.searchParams.get("fromImage") ?? "";
      const tag = url.searchParams.get("tag") ?? "latest";
      if (!fromImage) return this.error(400, "missing fromImage");
      this.pulledImages.add(`${fromImage}:${tag}`);
      this.pulledImages.add(fromImage);
      const lines = [
        JSON.stringify({ status: "Pulling from library", id: fromImage }),
        JSON.stringify({ status: "Download complete" }),
        JSON.stringify({
          status: `Status: Downloaded newer image for ${fromImage}:${tag}`,
        }),
      ].join("\n") + "\n";
      return new Response(lines, {
        headers: { "Content-Type": "application/json" },
      });
    }

    // POST /containers/create
    if (method === "POST" && path === "/containers/create") {
      const name = url.searchParams.get("name") ?? "";
      const spec = await req.json() as Record<string, unknown>;
      const image = (spec.Image as string) ?? "";
      const imageBase = image.split(":")[0];
      if (!this.pulledImages.has(image) && !this.pulledImages.has(imageBase)) {
        return this.error(404, `No such image: ${image}`);
      }
      if ([...this.containers.values()].some((c) => c.name === name)) {
        return this.error(
          409,
          `Conflict. The container name "/${name}" is already in use`,
        );
      }
      const container: MockContainer = {
        id: makeId(),
        name,
        spec,
        running: false,
        status: "created",
        health: null,
        logs: [],
        execs: new Map(),
      };
      this.containers.set(container.id, container);
      return this.json({ Id: container.id, Warnings: [] }, 201);
    }

    // /containers/{id}/...
    if (seg[0] === "containers" && seg.length >= 2) {
      const container = this.findContainer(decodeURIComponent(seg[1]));
      if (!container) return this.error(404, `No such container: ${seg[1]}`);

      if (method === "GET" && seg.length === 3 && seg[2] === "json") {
        return this.json(this.inspect(container));
      }

      if (method === "DELETE" && seg.length === 2) {
        this.containers.delete(container.id);
        this.emitEvent("destroy", container.id);
        return new Response(null, { status: 204 });
      }

      if (method === "POST" && seg.length === 3 && seg[2] === "start") {
        if (container.running) return new Response(null, { status: 304 });
        container.running = true;
        container.status = "running";
        this.transitions.push({ id: container.id, action: "start" });
        this.emitEvent("start", container.id);
        return new Response(null, { status: 204 });
      }

      if (method === "POST" && seg.length === 3 && seg[2] === "stop") {
        if (!container.running) return new Response(null, { status: 304 });
        container.running = false;
        container.status = "exited";
        this.transitions.push({ id: container.id, action: "stop" });
        this.emitEvent("die", container.id);
        this.emitEvent("stop", container.id);
        return new Response(null, { status: 204 });
      }

      if (method === "POST" && seg.length === 3 && seg[2] === "restart") {
        container.running = true;
        container.status = "running";
        this.transitions.push({ id: container.id, action: "restart" });
        this.emitEvent("start", container.id);
        return new Response(null, { status: 204 });
      }

      if (method === "GET" && seg.length === 3 && seg[2] === "logs") {
        const follow = url.searchParams.get("follow") === "1";
        const tailParam = url.searchParams.get("tail");
        let entries = container.logs;
        if (tailParam && tailParam !== "all") {
          const n = Number(tailParam);
          entries = entries.slice(-n);
        }
        const initial = entries.map((e) => dockerFrame(e.stream, e.text));
        if (!follow) {
          const total = initial.reduce((sum, f) => sum + f.length, 0);
          const buf = new Uint8Array(total);
          let off = 0;
          for (const f of initial) {
            buf.set(f, off);
            off += f.length;
          }
          return new Response(buf, {
            headers: { "Content-Type": "application/vnd.docker.raw-stream" },
          });
        }
        let controllerRef: ReadableStreamDefaultController<Uint8Array> | null =
          null;
        const stream = new ReadableStream<Uint8Array>({
          start: (controller) => {
            controllerRef = controller;
            for (const f of initial) controller.enqueue(f);
            if (!this.logWriters.has(container.id)) {
              this.logWriters.set(container.id, new Set());
            }
            this.logWriters.get(container.id)!.add(controller);
          },
          cancel: () => {
            if (controllerRef) {
              this.logWriters.get(container.id)?.delete(controllerRef);
            }
          },
        });
        return new Response(stream, {
          headers: { "Content-Type": "application/vnd.docker.raw-stream" },
        });
      }

      if (method === "POST" && seg.length === 3 && seg[2] === "exec") {
        const body = await req.json() as { Cmd?: string[] };
        const execId = makeId().slice(0, 32);
        container.execs.set(execId, { cmd: body.Cmd ?? [] });
        return this.json({ Id: execId }, 201);
      }
    }

    // /exec/{id}/start + /exec/{id}/json
    if (seg[0] === "exec" && seg.length >= 2) {
      const execId = seg[1];
      let found: MockContainer | undefined;
      for (const c of this.containers.values()) {
        if (c.execs.has(execId)) {
          found = c;
          break;
        }
      }
      if (!found) return this.error(404, `No such exec: ${execId}`);
      const execInfo = found.execs.get(execId)!;

      if (method === "POST" && seg.length === 3 && seg[2] === "start") {
        await req.json().catch(() => ({}));
        const result = this.execScript?.(execInfo.cmd, found) ??
          { exitCode: 0, output: "" };
        (execInfo as { result?: { exitCode: number; output: string } }).result =
          result;
        return new Response(dockerFrame(1, result.output), {
          headers: { "Content-Type": "application/vnd.docker.raw-stream" },
        });
      }

      if (method === "GET" && seg.length === 3 && seg[2] === "json") {
        const result = (execInfo as { result?: { exitCode: number } }).result;
        return this.json({
          ID: execId,
          Running: false,
          ExitCode: result?.exitCode ?? 0,
        });
      }
    }

    return this.error(404, `page not found: ${method} ${path}`);
  }
}
