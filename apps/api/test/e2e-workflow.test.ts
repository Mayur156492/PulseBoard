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

const OPERATOR_TOKEN = 'op_e2e_integration_token_123456789';

function makeConfig(): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'true',
    CORS_ORIGINS: 'http://localhost:5173',
    AUTH_ENABLED: 'true',
    AUTH_OPERATOR_TOKEN: OPERATOR_TOKEN,
  } as NodeJS.ProcessEnv);
}

describe('PulseBoard full-stack v1 operational workflow (E2E)', () => {
  let temp: TempDatabase;
  let eventHub: RealtimeEventHub;
  let scheduler: IncidentSchedulerHandle;
  let app: ReturnType<typeof buildApp>;
  let now: number;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);

    now = 1_700_000_000_000;
    const clock = { now: () => now };
    eventHub = createRealtimeEventHub();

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
        applied: ['001', '002', '003', '004', '005', '006', '007'],
        pending: [],
        orphaned: [],
      }),
      clock,
      eventHub,
      incidentScheduler: scheduler,
    });
  });

  afterEach(async () => {
    await scheduler.stop();
    await app.close();
    eventHub.close();
    await temp.cleanup();
  });

  it('tracks services, dependencies, telemetry rollups, threshold + stale incidents, root-cause impact, live WS events, and recovery', async () => {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(OPERATOR_TOKEN)}`;
    const opHeaders = { authorization: `Bearer ${OPERATOR_TOKEN}` };

    const receivedEvents: ServerRealtimeMessage[] = [];
    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(wsUrl, { headers: { origin: 'http://localhost:5173' } });
      socket.on('message', (data) => {
        const parsed = parseServerRealtimeMessage(data.toString('utf8'));
        if (parsed !== null) receivedEvents.push(parsed);
      });
      socket.once('open', () => resolve(socket));
      socket.once('error', reject);
    });

    try {
      // 1. Register postgres-db and payment-api
      const dbRes = await app.inject({
        method: 'POST',
        url: '/services',
        headers: opHeaders,
        payload: { name: 'postgres-db', description: 'Primary relational store' },
      });
      const payRes = await app.inject({
        method: 'POST',
        url: '/services',
        headers: opHeaders,
        payload: { name: 'payment-api', description: 'Checkout API' },
      });
      expect(dbRes.statusCode).toBe(201);
      expect(payRes.statusCode).toBe(201);
      const dbId = (dbRes.json() as { id: string }).id;
      const payId = (payRes.json() as { id: string }).id;

      // 2. Wire dependency: payment-api depends on postgres-db
      const depRes = await app.inject({
        method: 'POST',
        url: `/services/${payId}/dependencies`,
        headers: opHeaders,
        payload: { dependsOnServiceId: dbId },
      });
      expect(depRes.statusCode).toBe(201);

      // 3. Provision scoped ingestion tokens
      const dbTokRes = await app.inject({
        method: 'POST',
        url: `/services/${dbId}/tokens`,
        headers: opHeaders,
        payload: { label: 'db-agent' },
      });
      const payTokRes = await app.inject({
        method: 'POST',
        url: `/services/${payId}/tokens`,
        headers: opHeaders,
        payload: { label: 'pay-agent' },
      });
      const dbToken = (dbTokRes.json() as { token: string }).token;
      const payToken = (payTokRes.json() as { token: string }).token;

      // 4. Configure latency threshold rule on payment-api (avg > 200ms over 60s, minSamples 2)
      const ruleRes = await app.inject({
        method: 'POST',
        url: `/services/${payId}/rules`,
        headers: opHeaders,
        payload: {
          metric: 'latency_ms',
          operator: 'gt',
          threshold: 200,
          windowMs: 60_000,
          minSamples: 2,
        },
      });
      expect(ruleRes.statusCode).toBe(201);

      // 5. Initial healthy heartbeats via scoped tokens
      await app.inject({
        method: 'POST',
        url: `/services/${dbId}/heartbeats`,
        headers: { authorization: `Bearer ${dbToken}` },
        payload: {},
      });
      await app.inject({
        method: 'POST',
        url: `/services/${payId}/heartbeats`,
        headers: { authorization: `Bearer ${payToken}` },
        payload: {},
      });

      // 6. Simulate outage: postgres-db goes stale; payment-api latency spikes
      now += 40_000;
      await app.inject({
        method: 'POST',
        url: `/services/${payId}/heartbeats`,
        headers: { authorization: `Bearer ${payToken}` },
        payload: {},
      });
      scheduler.scheduleService(dbId);

      await app.inject({
        method: 'POST',
        url: `/services/${payId}/measurements`,
        headers: { authorization: `Bearer ${payToken}` },
        payload: { metric: 'latency_ms', value: 320 },
      });
      now += 1_000;
      await app.inject({
        method: 'POST',
        url: `/services/${payId}/measurements`,
        headers: { authorization: `Bearer ${payToken}` },
        payload: { metric: 'latency_ms', value: 480 },
      });

      // Allow async scheduler evaluation to settle
      await new Promise((r) => setTimeout(r, 30));

      // Verify both SERVICE_STALE (postgres-db) and METRIC_THRESHOLD (payment-api) incidents are open
      const openIncRes = await app.inject({
        method: 'GET',
        url: '/incidents?status=open',
        headers: opHeaders,
      });
      const openIncidents = (
        openIncRes.json() as { incidents: Array<{ serviceId: string; incidentType: string }> }
      ).incidents;
      expect(openIncidents).toHaveLength(2);
      expect(openIncidents.map((i) => i.incidentType).sort()).toEqual([
        'METRIC_THRESHOLD',
        'SERVICE_STALE',
      ]);

      // Root-cause impact on payment-api highlights degraded upstream postgres-db
      const impactRes = await app.inject({
        method: 'GET',
        url: `/services/${payId}/impact`,
        headers: opHeaders,
      });
      const impact = impactRes.json() as {
        affectedUpstream: Array<{ id: string; name: string; status: string }>;
      };
      expect(impact.affectedUpstream).toHaveLength(1);
      expect(impact.affectedUpstream[0]).toMatchObject({
        id: dbId,
        name: 'postgres-db',
        status: 'stale',
      });

      // Metric rollup shows avg = 400
      const summaryRes = await app.inject({
        method: 'GET',
        url: `/services/${payId}/metrics/summary?windowMs=60000`,
        headers: opHeaders,
      });
      const summary = summaryRes.json() as { metrics: Array<{ metric: string; avg: number }> };
      expect(summary.metrics[0]).toMatchObject({ metric: 'latency_ms', avg: 400 });

      // 7. Recovery: postgres-db heartbeats again, payment-api latency returns to normal in new window
      now += 120_000;
      await app.inject({
        method: 'POST',
        url: `/services/${dbId}/heartbeats`,
        headers: { authorization: `Bearer ${dbToken}` },
        payload: {},
      });
      await app.inject({
        method: 'POST',
        url: `/services/${payId}/heartbeats`,
        headers: { authorization: `Bearer ${payToken}` },
        payload: {},
      });
      await app.inject({
        method: 'POST',
        url: `/services/${payId}/measurements`,
        headers: { authorization: `Bearer ${payToken}` },
        payload: { metric: 'latency_ms', value: 40 },
      });
      now += 1_000;
      await app.inject({
        method: 'POST',
        url: `/services/${payId}/measurements`,
        headers: { authorization: `Bearer ${payToken}` },
        payload: { metric: 'latency_ms', value: 50 },
      });

      await new Promise((r) => setTimeout(r, 30));

      const afterRecoveryOpen = await app.inject({
        method: 'GET',
        url: '/incidents?status=open',
        headers: opHeaders,
      });
      expect((afterRecoveryOpen.json() as { incidents: unknown[] }).incidents).toHaveLength(0);

      // Verify WebSocket received live opened + resolved events
      const wsTypes = receivedEvents.map((e) => e.type);
      expect(wsTypes).toContain('connected');
      expect(wsTypes).toContain('service.registered');
      expect(wsTypes).toContain('service.heartbeat');
      expect(wsTypes).toContain('measurement.created');
      expect(wsTypes).toContain('incident.opened');
      expect(wsTypes).toContain('incident.resolved');
    } finally {
      ws.close();
    }
  });
});
