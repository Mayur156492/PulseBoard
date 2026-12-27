import { toServerTimestamp, type ServerRealtimeMessage } from '@pulseboard/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createRealtimeClient,
  toWebSocketUrl,
  type RealtimeConnectionStatus,
  type RealtimeSocketLike,
} from '../src/api/realtime.js';

class FakeWebSocket implements RealtimeSocketLike {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: string[] = [];
  closed = false;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  simulateOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  simulateMessage(data: unknown): void {
    this.onmessage?.({ data });
  }

  simulateClose(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

describe('toWebSocketUrl', () => {
  it('converts http and https API URLs to ws and wss /ws endpoints', () => {
    expect(toWebSocketUrl('http://127.0.0.1:3000')).toBe('ws://127.0.0.1:3000/ws');
    expect(toWebSocketUrl('https://pulse.example.com/api/')).toBe(
      'wss://pulse.example.com/api/ws',
    );
  });
});

describe('createRealtimeClient', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects, dispatches valid messages, ignores malformed frames, and reconnects with backoff', () => {
    const messages: ServerRealtimeMessage[] = [];
    const statuses: RealtimeConnectionStatus[] = [];

    const client = createRealtimeClient({
      baseUrl: 'http://api.test',
      WebSocketImpl: FakeWebSocket,
      initialRetryDelayMs: 100,
      maxRetryDelayMs: 400,
      onMessage: (m) => messages.push(m),
      onStatusChange: (s) => statuses.push(s),
    });

    expect(FakeWebSocket.instances).toHaveLength(1);
    const first = FakeWebSocket.instances[0]!;
    expect(first.url).toBe('ws://api.test/ws');
    expect(statuses).toEqual(['connecting']);

    first.simulateOpen();
    expect(statuses).toEqual(['connecting', 'connected']);

    client.send({ type: 'ping' });
    expect(first.sent).toEqual([JSON.stringify({ type: 'ping' })]);

    const validMsg: ServerRealtimeMessage = {
      type: 'pong',
      serverTime: toServerTimestamp(1_700_000_000_000),
    };
    first.simulateMessage(JSON.stringify(validMsg));
    first.simulateMessage('not-json');
    first.simulateMessage(JSON.stringify({ type: 'unknown' }));
    expect(messages).toEqual([validMsg]);

    // Unexpected close triggers reconnect after 100ms
    first.simulateClose();
    expect(statuses.at(-1)).toBe('reconnecting');

    vi.advanceTimersByTime(100);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // Closing client cancels any future reconnects and closes active socket
    client.close();
    expect(FakeWebSocket.instances[1]?.closed).toBe(true);
    expect(statuses.at(-1)).toBe('disconnected');

    vi.advanceTimersByTime(10_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });
});
