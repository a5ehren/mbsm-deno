import type { DockerClient, DockerEvent } from "./client.ts";
import type { AppDatabase } from "../db/client.ts";
import type { RealtimeHub } from "../realtime/hub.ts";
import { SERVER_ID_LABEL } from "./spec.ts";

const EVENT_FILTERS = {
  type: ["container"],
  event: ["start", "stop", "die", "health_status", "destroy"],
};

export class DockerEventsWatcher {
  private running = false;
  private abort: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;

  constructor(
    private docker: DockerClient,
    private db: AppDatabase,
    private hub: RealtimeHub,
    private baseDelayMs = 1000,
    private maxDelayMs = 30000,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loopPromise = this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abort?.abort();
    if (this.loopPromise) {
      await this.loopPromise.catch(() => {});
      this.loopPromise = null;
    }
  }

  private lookupServerId(
    containerId: string,
    labels: Record<string, string>,
  ): string | null {
    const labeled = labels?.[SERVER_ID_LABEL];
    if (labeled) return labeled;
    const row = this.db.raw.prepare(
      "SELECT id FROM servers WHERE container_id = ?",
    ).get(containerId) as { id: string } | undefined;
    return row?.id ?? null;
  }

  private handleEvent(event: DockerEvent): void {
    if (!event.Actor) return;
    const serverId = this.lookupServerId(
      event.Actor.ID,
      event.Actor.Attributes ?? {},
    );
    if (!serverId) return;
    const action = event.Action ?? "";
    if (action === "start") {
      this.hub.emit({
        type: "server:status",
        serverId,
        data: { status: "running" },
      });
    } else if (action === "stop" || action === "die") {
      this.hub.emit({
        type: "server:status",
        serverId,
        data: { status: "stopped" },
      });
    } else if (action === "destroy") {
      this.hub.emit({
        type: "server:status",
        serverId,
        data: { status: "missing" },
      });
    } else if (action.startsWith("health_status")) {
      const health = action.includes("healthy") && !action.includes("unhealthy")
        ? "healthy"
        : action.includes("unhealthy")
        ? "unhealthy"
        : "starting";
      this.hub.emit({ type: "server:health", serverId, data: { health } });
    }
  }

  private async loop(): Promise<void> {
    let delay = this.baseDelayMs;
    while (this.running) {
      this.abort = new AbortController();
      try {
        for await (
          const event of this.docker.streamEvents(
            EVENT_FILTERS,
            this.abort.signal,
          )
        ) {
          if (!this.running) break;
          this.handleEvent(event);
        }
        delay = this.baseDelayMs;
      } catch {
        if (!this.running) break;
      }
      if (!this.running) break;
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, this.maxDelayMs);
    }
  }
}
