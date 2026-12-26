import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { RealtimeEvent, RealtimeHub } from "../realtime/hub.ts";

export function createStreamRoutes(hub: RealtimeHub) {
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
    });
}
