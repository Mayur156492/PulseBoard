import { parseServerRealtimeMessage, type ServerRealtimeMessage } from '@pulseboard/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import { buildApp } from '../src/app.js';
import { loadApiConfig, type ApiConfig } from '../src/config.js';
import {
  DEFAULT_MIGRATIONS_DIR,
  loadMigrations,
  runMigrations,
} from '../src/db/migrations.js';
import { createRealtimeEventHub, type RealtimeEventHub } from '../src/realtime/event-hub.js';
import {
  createIncidentScheduler,
  createIncidentSchedulerState,
  type IncidentSchedulerHandle,
} from '../src/wiring/incident-wiring.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';

function makeConfig(env: Record<string, string> = {}): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'false',
    ...env,
  } as NodeJS.ProcessEnv);
}

interface MessageQueue {
  next(): Promise<ServerRealtimeMessage>;
  close(): Promise<void>;
  readonly socket: WebSocket;
}

function connectWs(url: string, headers?: Record<string, string>): Promise<MessageQueue> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, headers !== undefined ? { headers } : undefined);
    const buffer: ServerRealtimeMessage[] = [];
    const waiters: Array<(msg: ServerRealtimeMessage) => void> = [];

    socket.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      const parsed = parseServerRealtimeMessage(text);
      if (parsed === null) return;
      const waiter = waiters.shift();
      if (waiter !== undefined) {
        waiter(parsed);
      } else {
        buffer.push(parsed);
      }
    });

    socket.once('open', () => {
      resolve({
        socket,
        next: () => {
          const queued = buffer.shift();
          if (queued !== undefined) return Promise.resolve(queued);
          return new Promise<ServerRealtimeMessage>((res, rej) => {
            const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), 3000);
            waiters.push((msg) => {
              clearTimeout(timer);
              res(msg);
            });
          });
        },
        close: () =>
          new Promise<void>((res) => {
            if (socket.readyState === WebSocket.CLOSED) {
              res();
              return;
            }
            socket.once('close', () => res());
            socket.close();
          }),
      });
    });

    socket.once('error', (err) => reject(err));
  });
}

function waitForCloseCode(url: string, headers?: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, headers !== undefined ? { headers } : undefined);
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error('Timed out waiting for socket close'));
    }, 3000);
    socket.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    socket.once('error', () => {
      // Close event carries the close code.
    });
  });
}

describe('WebSocket /ws real-time streaming', () => {
  let temp: TempDatabase;
  let eventHub: RealtimeEventHub;
  let scheduler: IncidentSchedulerHandle | undefined;
  let app: ReturnType<typeof buildApp> | undefined;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);
    eventHub = createRealtimeEventHub();
  });

  afterEach(async () => {
    if (scheduler !== undefined) {
      await scheduler.stop();
      scheduler = undefined;
    }
    if (app !== undefined) {
      await app.close();
      app = undefined;
    }
    eventHub.close();
    await temp.cleanup();
  });

  it('delivers handshake, ping/pong, malformed-frame errors, domain events, and cleans up on disconnect', async () => {
    let now = 1_700_000_000_000;
    const clock = { now: () => now };

    scheduler = createIncidentScheduler(
      temp.database,
      clock,
      {
        staleThresholdMs: 30_000,
        tickIntervalMs: 60_000,
        incidentType: 'SERVICE_STALE',
        eventHub,
      },
      createIncidentSchedulerState(),
      () => {},
      () => {},
    );
    await scheduler.start();

    app = buildApp({
      config: makeConfig(),
      database: temp.database,
      readMigrationStatus: async () => ({
        applied: ['001', '002', '003', '004'],
        pending: [],
        orphaned: [],
      }),
      clock,
      eventHub,
      incidentScheduler: scheduler,
    });

    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;

    const baselineSubscribers = eventHub.subscriberCount;
    const client = await connectWs(wsUrl);
    expect(eventHub.subscriberCount).toBe(baselineSubscribers + 1);

    const handshake = await client.next();
    expect(handshake).toEqual({ type: 'connected', serverTime: now });

    // ping -> pong
    client.socket.send(JSON.stringify({ type: 'ping' }));
    expect(await client.next()).toEqual({ type: 'pong', serverTime: now });

    // malformed message -> INVALID_MESSAGE error without dropping socket
    client.socket.send('not-valid-json');
    expect(await client.next()).toMatchObject({ type: 'error', code: 'INVALID_MESSAGE' });

    // POST /services -> service.registered
    const createRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'checkout-api' },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as { id: string; name: string };

    const registeredMsg = await client.next();
    expect(registeredMsg.type).toBe('service.registered');
    if (registeredMsg.type === 'service.registered') {
      expect(registeredMsg.service.id).toBe(created.id);
    }

    // POST /services/:id/heartbeats -> service.heartbeat
    const hbRes = await app.inject({
      method: 'POST',
      url: `/services/${created.id}/heartbeats`,
      payload: {},
    });
    expect(hbRes.statusCode).toBe(200);

    const hbMsg = await client.next();
    expect(hbMsg.type).toBe('service.heartbeat');
    if (hbMsg.type === 'service.heartbeat') {
      expect(hbMsg.heartbeat.serviceId).toBe(created.id);
      expect(hbMsg.heartbeat.status).toBe('healthy');
    }

    // POST /services/:id/measurements -> measurement.created
    const measRes = await app.inject({
      method: 'POST',
      url: `/services/${created.id}/measurements`,
      payload: { metric: 'latency_ms', value: 42 },
    });
    expect(measRes.statusCode).toBe(201);

    const measMsg = await client.next();
    expect(measMsg.type).toBe('measurement.created');
    if (measMsg.type === 'measurement.created') {
      expect(measMsg.measurement.metric).toBe('latency_ms');
      expect(measMsg.measurement.value).toBe(42);
    }

    // Advance time past stale threshold -> scheduler emits incident.opened
    now += 40_000;
    scheduler.scheduleService(created.id);

    const openedMsg = await client.next();
    expect(openedMsg.type).toBe('incident.opened');
    if (openedMsg.type === 'incident.opened') {
      expect(openedMsg.incident.serviceId).toBe(created.id);
      expect(openedMsg.incident.status).toBe('open');
    }

    // Fresh heartbeat -> service.heartbeat + incident.resolved
    now += 1_000;
    await app.inject({
      method: 'POST',
      url: `/services/${created.id}/heartbeats`,
      payload: {},
    });

    const msg1 = await client.next();
    const msg2 = await client.next();
    const types = [msg1.type, msg2.type].sort();
    expect(types).toEqual(['incident.resolved', 'service.heartbeat']);

    // Disconnect cleans up subscription deterministically
    await client.close();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(eventHub.subscriberCount).toBe(baselineSubscribers);
  });

  it('filters events by subscribed serviceId', async () => {
    app = buildApp({
      config: makeConfig(),
      database: temp.database,
      readMigrationStatus: async () => ({
        applied: ['001', '002', '003', '004'],
        pending: [],
        orphaned: [],
      }),
      clock: { now: () => 1_700_000_000_000 },
      eventHub,
    });

    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;

    const svcARes = await app.inject({ method: 'POST', url: '/services', payload: { name: 'svc-a' } });
    const svcBRes = await app.inject({ method: 'POST', url: '/services', payload: { name: 'svc-b' } });
    const svcA = (svcARes.json() as { id: string }).id;
    const svcB = (svcBRes.json() as { id: string }).id;

    const client = await connectWs(wsUrl);
    await client.next(); // connected

    client.socket.send(JSON.stringify({ type: 'subscribe', serviceId: svcB }));
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Heartbeat for A should be filtered out; heartbeat for B should arrive.
    await app.inject({ method: 'POST', url: `/services/${svcA}/heartbeats`, payload: {} });
    await app.inject({ method: 'POST', url: `/services/${svcB}/heartbeats`, payload: {} });

    const received = await client.next();
    expect(received.type).toBe('service.heartbeat');
    if (received.type === 'service.heartbeat') {
      expect(received.heartbeat.serviceId).toBe(svcB);
    }

    await client.close();
  });

  it('enforces CORS origin allowlist and connection limit', async () => {
    app = buildApp({
      config: makeConfig({
        CORS_ENABLED: 'true',
        CORS_ORIGINS: 'http://localhost:5173',
      }),
      database: temp.database,
      readMigrationStatus: async () => ({
        applied: ['001', '002', '003', '004'],
        pending: [],
        orphaned: [],
      }),
      clock: { now: () => 1_700_000_000_000 },
      eventHub,
      maxWebSocketConnections: 1,
    });

    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;

    // Disallowed origin -> 1008 Policy Violation
    const disallowedCode = await waitForCloseCode(wsUrl, { origin: 'https://evil.example' });
    expect(disallowedCode).toBe(1008);

    // Allowed origin connects cleanly
    const allowedClient = await connectWs(wsUrl, { origin: 'http://localhost:5173' });
    const connectedMsg = await allowedClient.next();
    expect(connectedMsg.type).toBe('connected');

    // Second concurrent socket exceeds maxWebSocketConnections=1 -> 1013 Try Again Later
    const limitedCode = await waitForCloseCode(wsUrl, { origin: 'http://localhost:5173' });
    expect(limitedCode).toBe(1013);

    await allowedClient.close();
  });
});
