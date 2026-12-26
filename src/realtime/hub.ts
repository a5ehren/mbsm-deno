export type RealtimeEventType =
  | "server:status"
  | "server:health"
  | "server:players"
  | "server:updated";

export interface RealtimeEvent {
  type: RealtimeEventType;
  serverId: string;
  data?: unknown;
}

export type RealtimeListener = (event: RealtimeEvent) => void;

export class RealtimeHub {
  private listeners = new Set<RealtimeListener>();

  subscribe(listener: RealtimeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: RealtimeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // listener errors must not break emitters
      }
    }
  }
}
