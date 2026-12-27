import websocket from '@fastify/websocket';
import {
  parseClientRealtimeMessage,
  toServerTimestamp,
  type RealtimeDomainEvent,
  type ServerRealtimeMessage,
} from '@pulseboard/shared';
import type { FastifyInstance } from 'fastify';

import { authenticateToken, extractBearerToken } from '../auth/auth-service.js';
import type { ApiConfig } from '../config.js';
import type { Clock, Database } from '../ports.js';
import type { RealtimeEventHub } from '../realtime/event-hub.js';

export interface WebSocketRouteDependencies {
  readonly config: ApiConfig;
  readonly clock: Clock;
  readonly database: Database;
  readonly eventHub: RealtimeEventHub;
  /** Maximum concurrent WebSocket connections allowed (abuse protection). */
  readonly maxConnections?: number;
}

const DEFAULT_MAX_CONNECTIONS = 200;
const MAX_CLIENT_PAYLOAD_BYTES = 4096;
const WS_OPEN_READY_STATE = 1;

function eventServiceId(event: RealtimeDomainEvent): string {
  switch (event.type) {
    case 'service.registered':
      return event.service.id;
    case 'service.heartbeat':
      return event.heartbeat.serviceId;
    case 'measurement.created':
      return event.measurement.serviceId;
    case 'incident.opened':
    case 'incident.resolved':
      return event.incident.serviceId;
  }
}

function sendJson(socket: { readyState: number; send(data: string): void }, msg: ServerRealtimeMessage): void {
  if (socket.readyState !== WS_OPEN_READY_STATE) return;
  try {
    socket.send(JSON.stringify(msg));
  } catch {
    // Ignore send races on closing sockets; close handler cleans up the subscription.
  }
}

/**
 * Registers the real-time WebSocket endpoint (`GET /ws`).
 *
 * Security & lifecycle invariants:
 * - Origin allowlist enforced when CORS is enabled (prevents CSWSH).
 * - Bounded connection count and max frame payload (prevents resource exhaustion).
 * - Every incoming client frame is validated against the shared explicit schema.
 * - Every socket unsubscribes on close/error and all active sockets close on server shutdown.
 */
export function registerWebSocketRoutes(
  app: FastifyInstance,
  deps: WebSocketRouteDependencies,
): void {
  const { config, clock, database, eventHub } = deps;
  const maxConnections = deps.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
  const activeSockets = new Set<{ close(code?: number, reason?: string): void }>();

  app.register(websocket, {
    options: {
      maxPayload: MAX_CLIENT_PAYLOAD_BYTES,
    },
  });

  app.addHook('onClose', async () => {
    for (const socket of [...activeSockets]) {
      try {
        socket.close(1001, 'Server shutting down');
      } catch {
        // Ignore already-closed sockets during shutdown.
      }
    }
    activeSockets.clear();
  });

  app.register(async (wsApp) => {
    wsApp.get('/ws', { websocket: true }, async (socket, request) => {
      // Enforce explicit Origin allowlist when CORS is enabled.
      if (config.cors.enabled) {
        const origin = request.headers.origin;
        if (origin !== undefined && !config.cors.origins.includes(origin)) {
          socket.close(1008, 'Origin not allowed');
          return;
        }
      }

      // Enforce operator authentication on WebSocket when auth is enabled.
      if (config.auth.enabled) {
        const headerToken = extractBearerToken(request.headers.authorization);
        const queryToken = (request.query as { token?: unknown } | undefined)?.token;
        const candidateToken =
          headerToken ?? (typeof queryToken === 'string' && queryToken.length > 0 ? queryToken : null);
        const principal = await authenticateToken(database, config.auth, candidateToken);
        if (principal === null || principal.role !== 'operator') {
          socket.close(1008, 'Operator authentication required');
          return;
        }
      }

      if (activeSockets.size >= maxConnections) {
        socket.close(1013, 'Connection limit reached');
        return;
      }

      activeSockets.add(socket);

      // null = subscribed to all services; string = filtered to one serviceId.
      let serviceFilter: string | null = null;
      let cleanedUp = false;

      const unsubscribe = eventHub.subscribe((event) => {
        if (serviceFilter !== null && eventServiceId(event) !== serviceFilter) {
          return;
        }
        sendJson(socket, event);
      });

      const cleanup = (): void => {
        if (cleanedUp) return;
        cleanedUp = true;
        unsubscribe();
        activeSockets.delete(socket);
      };

      socket.once('close', cleanup);
      socket.once('error', cleanup);

      socket.on('message', (raw: Buffer | ArrayBuffer | Buffer[]) => {
        const text =
          typeof raw === 'string'
            ? raw
            : Buffer.isBuffer(raw)
              ? raw.toString('utf8')
              : Array.isArray(raw)
                ? Buffer.concat(raw).toString('utf8')
                : Buffer.from(raw).toString('utf8');

        const parsed = parseClientRealtimeMessage(text);
        if (parsed === null) {
          sendJson(socket, {
            type: 'error',
            code: 'INVALID_MESSAGE',
            message: 'Invalid WebSocket message format',
          });
          return;
        }

        if (parsed.type === 'ping') {
          sendJson(socket, {
            type: 'pong',
            serverTime: toServerTimestamp(clock.now()),
          });
          return;
        }

        serviceFilter = parsed.serviceId ?? null;
      });

      sendJson(socket, {
        type: 'connected',
        serverTime: toServerTimestamp(clock.now()),
      });
    });
  });
}
