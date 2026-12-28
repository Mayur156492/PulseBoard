import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadApiConfig, type ApiConfig } from '../src/config.js';
import {
  DEFAULT_MIGRATIONS_DIR,
  loadMigrations,
  runMigrations,
} from '../src/db/migrations.js';
import { createRealtimeEventHub, type RealtimeEventHub } from '../src/realtime/event-hub.js';
import {
  createNotificationDispatcher,
  type NotificationDispatcher,
} from '../src/services/notification-service.js';
import {
  createIncidentScheduler,
  createIncidentSchedulerState,
  type IncidentSchedulerHandle,
} from '../src/wiring/incident-wiring.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';

function makeConfig(): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'false',
  } as NodeJS.ProcessEnv);
}

describe('incident webhook notifications', () => {
  let temp: TempDatabase;
  let eventHub: RealtimeEventHub;
  let scheduler: IncidentSchedulerHandle;
  let dispatcher: NotificationDispatcher;
  let app: ReturnType<typeof buildApp>;
  let now: number;
  let webhookCalls: Array<{ url: string; body: Record<string, unknown> }>;
  let nextWebhookResponse: () => Promise<Response>;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);

    now = 1_700_000_000_000;
    const clock = { now: () => now };
    eventHub = createRealtimeEventHub();
    webhookCalls = [];
    nextWebhookResponse = async () => new Response('ok', { status: 200 });

    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      webhookCalls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return nextWebhookResponse();
    }) as unknown as typeof fetch;

    dispatcher = createNotificationDispatcher({
      database: temp.database,
      clock,
      eventHub,
      fetchImpl,
    });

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
        applied: ['001', '002', '003', '004', '005', '006', '007', '008'],
        pending: [],
        orphaned: [],
      }),
      clock,
      eventHub,
      incidentScheduler: scheduler,
      notificationDispatcher: dispatcher,
    });
  });

  afterEach(async () => {
    await scheduler.stop();
    await dispatcher.close();
    await app.close();
    eventHub.close();
    await temp.cleanup();
  });

  it('sends exactly one opening and one recovery notification per incident without duplicates, plus test delivery', async () => {
    const putRes = await app.inject({
      method: 'PUT',
      url: '/notifications/config',
      payload: { webhookUrl: 'https://hooks.example.test/pulse', enabled: true },
    });
    expect(putRes.statusCode).toBe(200);

    // Send test notification
    const testRes = await app.inject({ method: 'POST', url: '/notifications/test' });
    expect(testRes.statusCode).toBe(200);
    expect((testRes.json() as { delivery: { status: string; eventType: string } }).delivery).toMatchObject({
      status: 'delivered',
      eventType: 'test',
    });

    // Register service and send initial heartbeat
    const svcRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'billing-api' },
    });
    const serviceId = (svcRes.json() as { id: string }).id;
    await app.inject({ method: 'POST', url: `/services/${serviceId}/heartbeats`, payload: {} });

    // Advance past stale threshold and trigger repeated evaluations -> ONLY 1 opening notification
    now += 40_000;
    scheduler.scheduleService(serviceId);
    await new Promise((r) => setTimeout(r, 20));
    scheduler.scheduleService(serviceId);
    await new Promise((r) => setTimeout(r, 20));
    await dispatcher.drain();

    const openedCalls = webhookCalls.filter((c) => c.body['event'] === 'incident.opened');
    expect(openedCalls).toHaveLength(1);
    expect(openedCalls[0]?.body).toMatchObject({
      event: 'incident.opened',
      serviceId,
      serviceName: 'billing-api',
      incidentType: 'SERVICE_STALE',
      timestamp: now,
    });
    expect(typeof openedCalls[0]?.body['incidentId']).toBe('string');

    // Recover service -> ONLY 1 recovery notification
    now += 10_000;
    await app.inject({ method: 'POST', url: `/services/${serviceId}/heartbeats`, payload: {} });
    await new Promise((r) => setTimeout(r, 20));
    await dispatcher.drain();

    const resolvedCalls = webhookCalls.filter((c) => c.body['event'] === 'incident.resolved');
    expect(resolvedCalls).toHaveLength(1);
    expect(resolvedCalls[0]?.body).toMatchObject({
      event: 'incident.resolved',
      incidentId: openedCalls[0]?.body['incidentId'],
      serviceId,
      serviceName: 'billing-api',
      incidentType: 'SERVICE_STALE',
      timestamp: now,
    });
  });

  it('records failed deliveries visibly without interrupting the incident lifecycle', async () => {
    await app.inject({
      method: 'PUT',
      url: '/notifications/config',
      payload: { webhookUrl: 'https://hooks.example.test/failing', enabled: true },
    });
    nextWebhookResponse = async () => new Response('down', { status: 503 });

    const svcRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'orders-api' },
    });
    const serviceId = (svcRes.json() as { id: string }).id;
    await app.inject({ method: 'POST', url: `/services/${serviceId}/heartbeats`, payload: {} });

    // Open stale incident while webhook fails with 503
    now += 40_000;
    scheduler.scheduleService(serviceId);
    await new Promise((r) => setTimeout(r, 20));
    await dispatcher.drain();

    // Incident still opened cleanly
    const openRes = await app.inject({ method: 'GET', url: `/incidents?serviceId=${serviceId}&status=open` });
    expect((openRes.json() as { incidents: unknown[] }).incidents).toHaveLength(1);

    // Recover while webhook throws network error
    nextWebhookResponse = () => Promise.reject(new Error('ECONNREFUSED'));
    now += 5_000;
    await app.inject({ method: 'POST', url: `/services/${serviceId}/heartbeats`, payload: {} });
    await new Promise((r) => setTimeout(r, 20));
    await dispatcher.drain();

    // Incident still resolved cleanly
    const resolvedRes = await app.inject({
      method: 'GET',
      url: `/incidents?serviceId=${serviceId}&status=resolved`,
    });
    expect((resolvedRes.json() as { incidents: unknown[] }).incidents).toHaveLength(1);

    // Both delivery failures are visible in delivery log
    const delRes = await app.inject({ method: 'GET', url: '/notifications/deliveries' });
    const deliveries = (
      delRes.json() as { deliveries: Array<{ status: string; eventType: string; errorMessage: string | null }> }
    ).deliveries;
    expect(deliveries).toHaveLength(2);
    expect(deliveries.every((d) => d.status === 'failed')).toBe(true);
    expect(deliveries.some((d) => d.errorMessage?.includes('503'))).toBe(true);
    expect(deliveries.some((d) => d.errorMessage?.includes('ECONNREFUSED'))).toBe(true);
  });
});
