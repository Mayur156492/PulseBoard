import {
  parseServerRealtimeMessage,
  type ClientRealtimeMessage,
  type ServerRealtimeMessage,
} from '@pulseboard/shared';

export type RealtimeConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export interface RealtimeSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketConstructorLike = new (url: string) => RealtimeSocketLike;

export interface RealtimeHandlers {
  readonly onMessage: (message: ServerRealtimeMessage) => void;
  readonly onStatusChange: (status: RealtimeConnectionStatus) => void;
}

export interface RealtimeClientOptions extends RealtimeHandlers {
  readonly baseUrl: string;
  readonly token?: string | null;
  readonly WebSocketImpl?: WebSocketConstructorLike;
  readonly initialRetryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
}

export interface RealtimeClient {
  send(message: ClientRealtimeMessage): void;
  close(): void;
}

const WS_OPEN = 1;
const DEFAULT_INITIAL_RETRY_MS = 1_000;
const DEFAULT_MAX_RETRY_MS = 15_000;

export function toWebSocketUrl(baseUrl: string, token?: string | null): string {
  const parsed = new URL(baseUrl);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = `${trimmedPath}/ws`;
  parsed.search =
    token !== null && token !== undefined && token.length > 0
      ? `?token=${encodeURIComponent(token)}`
      : '';
  parsed.hash = '';
  return parsed.toString();
}

/**
 * Creates a managed, auto-reconnecting WebSocket client for PulseBoard.
 *
 * Every incoming message is validated against `@pulseboard/shared` schemas.
 * Calling `close()` cancels any pending reconnect timer and closes the active
 * socket cleanly (pulseboard-architecture rule 6).
 */
export function createRealtimeClient(options: RealtimeClientOptions): RealtimeClient {
  const wsUrl = toWebSocketUrl(options.baseUrl, options.token);
  const WebSocketCtor =
    options.WebSocketImpl ??
    (globalThis.WebSocket as unknown as WebSocketConstructorLike | undefined);
  const initialRetryDelayMs = options.initialRetryDelayMs ?? DEFAULT_INITIAL_RETRY_MS;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_MS;

  let socket: RealtimeSocketLike | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let disposed = false;

  if (typeof WebSocketCtor !== 'function') {
    options.onStatusChange('disconnected');
    return {
      send: () => {},
      close: () => {
        disposed = true;
      },
    };
  }

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleReconnect = (): void => {
    if (disposed || retryTimer !== null) return;
    const delay = Math.min(initialRetryDelayMs * 2 ** attempt, maxRetryDelayMs);
    attempt += 1;
    options.onStatusChange('reconnecting');
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  const connect = (): void => {
    if (disposed) return;
    options.onStatusChange(attempt === 0 ? 'connecting' : 'reconnecting');

    let nextSocket: RealtimeSocketLike;
    try {
      nextSocket = new WebSocketCtor(wsUrl);
    } catch {
      scheduleReconnect();
      return;
    }

    socket = nextSocket;

    nextSocket.onopen = () => {
      if (disposed || socket !== nextSocket) return;
      attempt = 0;
      options.onStatusChange('connected');
    };

    nextSocket.onmessage = (event) => {
      if (disposed || socket !== nextSocket) return;
      if (typeof event.data !== 'string') return;
      const parsed = parseServerRealtimeMessage(event.data);
      if (parsed !== null) {
        options.onMessage(parsed);
      }
    };

    nextSocket.onerror = () => {
      // Browser fires `onclose` after `onerror`; reconnect is driven by `onclose`.
    };

    nextSocket.onclose = () => {
      if (socket === nextSocket) {
        socket = null;
      }
      if (!disposed) {
        scheduleReconnect();
      }
    };
  };

  connect();

  return {
    send(message: ClientRealtimeMessage): void {
      if (disposed || socket === null || socket.readyState !== WS_OPEN) return;
      socket.send(JSON.stringify(message));
    },
    close(): void {
      if (disposed) return;
      disposed = true;
      clearRetryTimer();
      const active = socket;
      socket = null;
      if (active !== null) {
        active.onopen = null;
        active.onmessage = null;
        active.onerror = null;
        active.onclose = null;
        try {
          active.close(1000, 'Client closing');
        } catch {
          // Ignore errors when closing an already-closed socket.
        }
      }
      options.onStatusChange('disconnected');
    },
  };
}
