import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadApiConfig, type ApiConfig } from '../src/config.js';
import { DEFAULT_MIGRATIONS_DIR, loadMigrations, runMigrations } from '../src/db/migrations.js';
import { createRealtimeEventHub, type RealtimeEventHub } from '../src/realtime/event-hub.js';
import { isServiceMuted } from '../src/services/mute-service.js';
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

describe('maintenance windows and alert muting', () => {
  let temp: TempDatabase;
  let eventHub: RealtimeEventHub;
  let dispatcher: NotificationDispatcher;
  let scheduler: IncidentSchedulerHandle;
  let app: ReturnType<typeof buildApp>;
  let now: number;
  let webhookCalls: Array<{ url: string; body: Record<string, unknown> }>;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);

    now = 1_700_000_000_000;
    const clock = { now: () => now };
    eventHub = createRealtimeEventHub();
    webhookCalls = [];

    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      webhookCalls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response('ok', { status: 200 });
    }) as unknown as typeof fetch;

    dispatcher = createNotificationDispatcher({
      database: temp.database,
      clock,
      eventHub,
      fetchImpl,
      resolveHost: async () => ['93.184.216.34'],
      isServiceMuted: (serviceId, nowMs) => isServiceMuted(temp.database, serviceId, nowMs),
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
      readMigrationStatus: async () => ({ applied: ['009'], pending: [], orphaned: [] }),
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

  it('suppresses notifications for a muted service while recording incidents, continues notifying other services, and resumes after expiry', async () => {
    // Configure webhook
    await app.inject({
      method: 'PUT',
      url: '/notifications/config',
      payload: { webhookUrl: 'https://hooks.example.test/ops', enabled: true },
    });

    // Register two services and give both an initial heartbeat
    const svcARes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'payments-api' },
    });
    const svcA = svcARes.json() as { id: string };
    await app.inject({ method: 'POST', url: `/services/${svcA.id}/heartbeats`, payload: {} });

    const svcBRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'billing-api' },
    });
    const svcB = svcBRes.json() as { id: string };
    await app.inject({ method: 'POST', url: `/services/${svcB.id}/heartbeats`, payload: {} });

    // Mute service A for 60 seconds
    const mutedUntil = now + 60_000;
    const muteRes = await app.inject({
      method: 'POST',
      url: `/services/${svcA.id}/mute`,
      payload: { mutedUntil, reason: 'Planned DB migration' },
    });
    expect(muteRes.statusCode).toBe(201);
    expect(muteRes.json()).toMatchObject({
      mute: {
        serviceId: svcA.id,
        mutedUntil,
        reason: 'Planned DB migration',
        endedAt: null,
      },
    });

    // Advance 40s (still within 60s mute window, past 30s stale threshold)
    now += 40_000;
    scheduler.scheduleService(svcA.id);
    scheduler.scheduleService(svcB.id);
    await new Promise((r) => setTimeout(r, 25));
    await dispatcher.drain();

    // Both services have open incidents recorded in the database
    const openIncidentsRes = await app.inject({ method: 'GET', url: '/incidents?status=open' });
    const openIncidents = (openIncidentsRes.json() as { incidents: Array<{ serviceId: string }> })
      .incidents;
    expect(openIncidents.map((i) => i.serviceId).sort()).toEqual([svcA.id, svcB.id].sort());

    // Service A detail remains observable (shows stale)
    const detailARes = await app.inject({ method: 'GET', url: `/services/${svcA.id}` });
    expect((detailARes.json() as { status: string }).status).toBe('stale');

    // Only service B triggered a webhook notification! Service A was suppressed.
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0]?.body).toMatchObject({
      event: 'incident.opened',
      serviceId: svcB.id,
    });

    // Advance past mute expiry (+30s -> total +70s > 60s) and recover service A
    now += 30_000;
    const muteAfterExpiryRes = await app.inject({
      method: 'GET',
      url: `/services/${svcA.id}/mute`,
    });
    expect(muteAfterExpiryRes.json()).toEqual({ mute: null });

    await app.inject({ method: 'POST', url: `/services/${svcA.id}/heartbeats`, payload: {} });
    await dispatcher.drain();

    // Notifications resumed for service A!
    expect(webhookCalls).toHaveLength(2);
    expect(webhookCalls[1]?.body).toMatchObject({
      event: 'incident.resolved',
      serviceId: svcA.id,
    });
  });

  it('allows ending a mute early so notifications resume immediately', async () => {
    await app.inject({
      method: 'PUT',
      url: '/notifications/config',
      payload: { webhookUrl: 'https://hooks.example.test/ops', enabled: true },
    });

    const svcRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'search-api' },
    });
    const svc = svcRes.json() as { id: string };
    await app.inject({ method: 'POST', url: `/services/${svc.id}/heartbeats`, payload: {} });

    // Mute for 1 hour
    await app.inject({
      method: 'POST',
      url: `/services/${svc.id}/mute`,
      payload: { mutedUntil: now + 3_600_000 },
    });

    // End mute early
    const endRes = await app.inject({
      method: 'DELETE',
      url: `/services/${svc.id}/mute`,
    });
    expect(endRes.statusCode).toBe(200);
    expect(endRes.json()).toEqual({ mute: null });

    // Trigger stale incident -> notification fires immediately
    now += 40_000;
    scheduler.scheduleService(svc.id);
    await new Promise((r) => setTimeout(r, 25));
    await dispatcher.drain();

    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0]?.body).toMatchObject({
      event: 'incident.opened',
      serviceId: svc.id,
    });
  });
});
