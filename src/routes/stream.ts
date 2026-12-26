import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { upgradeWebSocket } from "@hono/deno";
import type { RealtimeEvent, RealtimeHub } from "../realtime/hub.ts";
import type { ServerLifecycleService } from "../docker/lifecycle.ts";
import type { PlayerService } from "../bedrock/players.ts";
import type { DockerClient } from "../docker/client.ts";
import type { AppConfig } from "../config.ts";
import { isOriginAllowed } from "../auth/middleware.ts";

export interface StreamDeps {
  hub: RealtimeHub;
  lifecycle: ServerLifecycleService;
  players: PlayerService;
  docker: DockerClient;
  config: AppConfig;
}

export function createStreamRoutes(deps: StreamDeps) {
  const { hub, lifecycle, players, docker, config } = deps;
  return new Hono()
    .get("/events", (c) => {
      return streamSSE(c, async (stream) => {
        let aborted = false;
        const queue: RealtimeEvent[] = [];
        let notify: (() => void) | null = null;

        const unsub = hub.subscribe((event) => {
          queue.push(event);
          notify?.();
        });

        stream.onAbort(() => {
          aborted = true;
          unsub();
          notify?.();
        });

        while (!aborted) {
          if (queue.length === 0) {
            let timerId!: ReturnType<typeof setTimeout>; // assigned synchronously by the Promise executor
            const timeout = new Promise<"timeout">((r) => {
              timerId = setTimeout(() => r("timeout"), 25000);
            });
            const event = new Promise<"event">((r) => {
              notify = () => r("event");
            });
            const winner = await Promise.race([timeout, event]);
            clearTimeout(timerId);
            notify = null;
            if (aborted) break;
            if (winner === "timeout" && queue.length === 0) {
              await stream.write(": heartbeat\n\n");
              continue;
            }
          }
          while (queue.length > 0) {
            if (aborted) return;
            const event = queue.shift()!;
            await stream.writeSSE({
              event: event.type,
              data: JSON.stringify(event),
            });
          }
        }
      });
    })
    .get(
      "/servers/:id/console",
      async (c, next) => {
        if (!isOriginAllowed(c, config.trustProxy)) {
          return c.json({
            error: "Origin mismatch",
            code: "CSRF_ORIGIN_MISMATCH",
          }, 403);
        }
        const server = await lifecycle.getServer(c.req.param("id"));
        if (!server.container_id) {
          return c.json({
            error: "Server has no container",
            code: "NO_CONTAINER",
          }, 409);
        }
        await next();
      },
      upgradeWebSocket((c) => {
        const serverId = c.req.param("id")!;
        const abort = new AbortController();
        return {
          async onOpen(_evt, ws) {
            const server = await lifecycle.getServer(serverId as string);
            if (!server.container_id) {
              ws.close(1011, "no container");
              return;
            }
            const containerId = server.container_id;
            (async () => {
              try {
                for await (
                  const chunk of docker.streamContainerLogs(containerId, {
                    tail: 200,
                    follow: true,
                    signal: abort.signal,
                  })
                ) {
                  if (abort.signal.aborted) break;
                  ws.send(JSON.stringify({
                    type: "log",
                    stream: chunk.stream,
                    text: chunk.text,
                  }));
                }
              } catch {
                // docker stream ended or aborted
              }
            })();
          },
          async onMessage(evt, ws) {
            if (typeof evt.data !== "string") return;
            let message: { type?: string; command?: string };
            try {
              message = JSON.parse(evt.data);
            } catch {
              return;
            }
            if (
              message.type !== "command" || typeof message.command !== "string"
            ) return;
            try {
              const result = await players.sendCommand(
                serverId,
                message.command,
              );
              ws.send(JSON.stringify({
                type: "command:result",
                command: message.command,
                exitCode: result.exitCode,
                output: result.output,
              }));
            } catch (err) {
              ws.send(JSON.stringify({
                type: "error",
                error: err instanceof Error ? err.message : String(err),
              }));
            }
          },
          onClose() {
            abort.abort();
          },
          onError() {
            abort.abort();
          },
        };
      }),
    );
}
