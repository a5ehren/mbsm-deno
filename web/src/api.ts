import { hc } from "hono/client";
import type { AppType } from "../../src/app.ts";
import { useEffect, useRef, useState } from "preact/hooks";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string = "ERROR",
    public retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

interface MinimalResponse {
  ok: boolean;
  status: number;
  headers: Headers;
  json(): Promise<unknown>;
}

export async function unwrap<T>(res: MinimalResponse): Promise<T> {
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code = "ERROR";
    let retryAfterSeconds: number | undefined;
    try {
      const body = (await res.json()) as Record<string, unknown>;
      if (typeof body.error === "string") message = body.error;
      if (typeof body.code === "string") code = body.code;
      if (typeof body.retryAfterSeconds === "number") {
        retryAfterSeconds = body.retryAfterSeconds;
      }
    } catch {
      // non-JSON error body
    }
    if (!retryAfterSeconds) {
      const ra = res.headers.get("retry-after");
      if (ra && !Number.isNaN(Number(ra))) retryAfterSeconds = Number(ra);
    }
    throw new ApiError(res.status, message, code, retryAfterSeconds);
  }
  return (await res.json()) as T;
}

let onUnauthorized: (() => void) | null = null;
export function setOnUnauthorized(handler: () => void) {
  onUnauthorized = handler;
}

const authFetch: typeof fetch = async (input, init) => {
  const res = await fetch(input, init);
  if (res.status === 401 && onUnauthorized) onUnauthorized();
  return res;
};

export const api = hc<AppType>("/", { fetch: authFetch });

// Escape hatch for endpoints whose query params are not zod-validated server-side
// (hono client cannot infer them); used with unwrap for error handling.
export const untyped = <T>(endpoint: T): (args: {
  param?: Record<string, string>;
  query?: Record<string, string>;
}) => Promise<MinimalResponse> => endpoint as never;

export function uploadWithProgress(
  url: string,
  files: File[],
  onProgress?: (pct: number) => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    for (const file of files) form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText || "{}");
        if (xhr.status >= 200 && xhr.status < 300) resolve(body);
        else {reject(
            new ApiError(
              xhr.status,
              body.error || "Upload failed",
              body.code || "ERROR",
            ),
          );}
      } catch {
        reject(new ApiError(xhr.status, "Upload failed"));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, "Network error during upload"));
    xhr.send(form);
  });
}

export type SseState = "connected" | "reconnecting" | "disconnected";

export function useServerEvents(
  enabled: boolean,
  onEvent: (event: { type: string; serverId?: string }) => void,
): SseState {
  const [state, setState] = useState<SseState>("disconnected");
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    if (!enabled) {
      setState("disconnected");
      return;
    }
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer: number | undefined;

    const connect = () => {
      if (closed) return;
      source = new EventSource("/api/events");
      const types = [
        "server:status",
        "server:health",
        "server:players",
        "server:updated",
      ];
      for (const type of types) {
        source.addEventListener(type, (e) => {
          try {
            handlerRef.current({
              type,
              ...(JSON.parse((e as MessageEvent).data) as object),
            });
          } catch {
            handlerRef.current({ type });
          }
        });
      }
      source.onopen = () => setState("connected");
      source.onerror = () => {
        setState("reconnecting");
        source?.close();
        retryTimer = setTimeout(connect, 3000) as unknown as number;
      };
    };
    connect();

    return () => {
      closed = true;
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      source?.close();
      setState("disconnected");
    };
  }, [enabled]);

  return state;
}

export interface ConsoleLine {
  kind: "log" | "result" | "error" | "info";
  stream?: string;
  text: string;
}

export function useConsoleSocket(serverId: string, enabled: boolean) {
  const [lines, setLines] = useState<ConsoleLine[]>([]);
  const [mode, setMode] = useState<"ws" | "polling" | "off">("off");
  const linesRef = useRef<ConsoleLine[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const push = (line: ConsoleLine) => {
    linesRef.current = [...linesRef.current.slice(-500), line];
    setLines(linesRef.current);
  };
  const pushRef = useRef(push);
  pushRef.current = push;

  useEffect(() => {
    if (!enabled) {
      setMode("off");
      return;
    }
    linesRef.current = [];
    setLines([]);
    let closed = false;
    let ws: WebSocket | null = null;
    let pollTimer: number | undefined;
    let usePolling = false;

    const startPolling = () => {
      if (closed || usePolling) return;
      usePolling = true;
      setMode("polling");
      let lastLen = 0;
      const poll = async () => {
        if (closed) return;
        try {
          const res = await fetch(`/api/servers/${serverId}/logs?tail=200`);
          if (res.ok) {
            const body = (await res.json()) as Record<string, unknown>;
            const text: string = typeof body.logs === "string" ? body.logs : "";
            if (text.length !== lastLen) {
              linesRef.current = text.split("\n").filter(Boolean).slice(-200)
                .map((l) => ({
                  kind: "log" as const,
                  text: l,
                }));
              setLines(linesRef.current);
              lastLen = text.length;
            }
          }
        } catch {
          // ignore poll errors
        }
        if (!closed) pollTimer = setTimeout(poll, 3000) as unknown as number;
      };
      poll();
    };

    try {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(
        `${proto}://${location.host}/api/servers/${serverId}/console`,
      );
      wsRef.current = ws;
      ws.onopen = () => setMode("ws");
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(e.data as string);
          if (msg.type === "log") {
            pushRef.current({
              kind: "log",
              stream: msg.stream,
              text: msg.text,
            });
          } else if (msg.type === "command:result") {
            pushRef.current({
              kind: "result",
              text: `$ ${msg.command} (exit ${msg.exitCode})${
                msg.output ? `\n${msg.output}` : ""
              }`,
            });
          } else if (msg.type === "error") {
            pushRef.current({ kind: "error", text: msg.error });
          }
        } catch {
          // malformed message
        }
      };
      ws.onerror = () => startPolling();
      ws.onclose = () => {
        wsRef.current = null;
        if (!closed && !usePolling) startPolling();
      };
    } catch {
      startPolling();
    }

    return () => {
      closed = true;
      ws?.close();
      if (pollTimer !== undefined) clearTimeout(pollTimer);
      setMode("off");
    };
  }, [serverId, enabled]);

  const sendCommand = async (command: string) => {
    const sock = wsRef.current;
    if (sock && sock.readyState === WebSocket.OPEN) {
      sock.send(JSON.stringify({ type: "command", command }));
      return;
    }
    try {
      const res = await fetch(`/api/servers/${serverId}/command`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ command }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        push({
          kind: "error",
          text: body.error || `Command failed (${res.status})`,
        });
      }
    } catch {
      push({ kind: "error", text: "Failed to send command" });
    }
  };

  const clear = () => {
    linesRef.current = [];
    setLines([]);
  };

  return { lines, mode, sendCommand, clear };
}
