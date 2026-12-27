import type { RealtimeDomainEvent } from '@pulseboard/shared';

export type RealtimeEventListener = (event: RealtimeDomainEvent) => void;

/**
 * Explicitly owned in-process pub/sub hub for real-time domain events
 * (pulseboard-architecture rules 6 & 7: explicit owner, deterministic cleanup).
 */
export interface RealtimeEventHub {
  subscribe(listener: RealtimeEventListener): () => void;
  publish(event: RealtimeDomainEvent): void;
  readonly subscriberCount: number;
  close(): void;
}

export function createRealtimeEventHub(): RealtimeEventHub {
  const listeners = new Set<RealtimeEventListener>();
  let closed = false;

  return {
    subscribe(listener: RealtimeEventListener): () => void {
      if (closed) {
        return () => {};
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    publish(event: RealtimeDomainEvent): void {
      if (closed) return;
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch {
          // A failing subscriber must never disrupt other subscribers or the HTTP path.
        }
      }
    },

    get subscriberCount(): number {
      return listeners.size;
    },

    close(): void {
      closed = true;
      listeners.clear();
    },
  };
}
