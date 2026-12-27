import type { RealtimeDomainEvent } from '@pulseboard/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadApiConfig, type ApiConfig } from '../src/config.js';
import {
  DEFAULT_MIGRATIONS_DIR,
  loadMigrations,
  runMigrations,
} from '../src/db/migrations.js';
import { createRealtimeEventHub, type RealtimeEventHub } from '../src/realtime/event-hub.js';
import { computeMetricAggregate } from '../src/services/metric-aggregation.js';
import { evaluateRuleThreshold } from '../src/services/metric-rules.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';

function makeConfig(): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'false',
  } as NodeJS.ProcessEnv);
}

describe('computeMetricAggregate (unit)', () => {
  it('computes deterministic min, max, avg, nearest-rank p95, and latest value', () => {
    const samples = Array.from({ length: 20 }, (_, i) => ({
      id: `msr_${String(i).padStart(17, '0')}`,
      value: (i + 1) * 10, // 10 .. 200
      eventTimestamp: 1_700_000_000_000 + i * 1_000,
      receivedAt: 1_700_000_000_000 + i * 1_000,
    }));

    const agg = computeMetricAggregate('latency_ms', samples);
    expect(agg).toEqual({
      metric: 'latency_ms',
      count: 20,
      min: 10,
      max: 200,
      avg: 105,
      p95: 190,
      latestValue: 200,
      latestEventTimestamp: 1_700_000_019_000,
    });
  });

  it('handles zero, negative values, tied timestamps, and filters non-finite inputs', () => {
    const agg = computeMetricAggregate('delta', [
      { id: 'a', value: -5, eventTimestamp: 1000, receivedAt: 1000 },
      { id: 'b', value: 0, eventTimestamp: 1000, receivedAt: 1000 },
      { id: 'c', value: Number.NaN, eventTimestamp: 2000, receivedAt: 2000 },
    ]);
    expect(agg).toEqual({
      metric: 'delta',
      count: 2,
      min: -5,
      max: 0,
      avg: -2.5,
      p95: 0,
      latestValue: 0,
      latestEventTimestamp: 1000,
    });
    expect(computeMetricAggregate('empty', [])).toBeNull();
  });
});

describe('evaluateRuleThreshold (unit)', () => {
  const agg = computeMetricAggregate('latency_ms', [
    { id: '1', value: 100, eventTimestamp: 1000, receivedAt: 1000 },
    { id: '2', value: 200, eventTimestamp: 2000, receivedAt: 2000 },
  ]);

  it('returns insufficient when count < minSamples', () => {
    expect(evaluateRuleThreshold({ operator: 'gt', threshold: 50, minSamples: 3 }, agg)).toBe(
      'insufficient',
    );
    expect(evaluateRuleThreshold({ operator: 'gt', threshold: 50, minSamples: 1 }, null)).toBe(
      'insufficient',
    );
  });

  it('evaluates gt, gte, lt, lte deterministically against avg', () => {
    // avg = 150
    expect(evaluateRuleThreshold({ operator: 'gt', threshold: 150, minSamples: 2 }, agg)).toBe('normal');
    expect(evaluateRuleThreshold({ operator: 'gte', threshold: 150, minSamples: 2 }, agg)).toBe('breached');
    expect(evaluateRuleThreshold({ operator: 'lt', threshold: 150, minSamples: 2 }, agg)).toBe('normal');
    expect(evaluateRuleThreshold({ operator: 'lte', threshold: 150, minSamples: 2 }, agg)).toBe('breached');
  });
});

describe('metric summary, threshold rules, and METRIC_THRESHOLD incidents (API)', () => {
  let temp: TempDatabase;
  let eventHub: RealtimeEventHub;
  let now: number;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);
    eventHub = createRealtimeEventHub();
    now = 1_700_000_000_000;

    app = buildApp({
      config: makeConfig(),
      database: temp.database,
      readMigrationStatus: async () => ({
        applied: ['001', '002', '003', '004', '005'],
        pending: [],
        orphaned: [],
      }),
      clock: { now: () => now },
      eventHub,
    });
  });

  afterEach(async () => {
    await app.close();
    eventHub.close();
    await temp.cleanup();
  });

  it('returns windowed metric summaries and rejects invalid windowMs', async () => {
    const svcRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'payments-api' },
    });
    const serviceId = (svcRes.json() as { id: string }).id;

    // Outside 60s window
    await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/measurements`,
      payload: { metric: 'latency_ms', value: 999, timestamp: now - 120_000 },
    });
    // Inside 60s window
    await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/measurements`,
      payload: { metric: 'latency_ms', value: 100, timestamp: now - 10_000 },
    });
    await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/measurements`,
      payload: { metric: 'latency_ms', value: 200, timestamp: now - 5_000 },
    });

    const summaryRes = await app.inject({
      method: 'GET',
      url: `/services/${serviceId}/metrics/summary?windowMs=60000`,
    });
    expect(summaryRes.statusCode).toBe(200);
    const body = summaryRes.json();
    expect(body.windowMs).toBe(60_000);
    expect(body.metrics).toEqual([
      {
        metric: 'latency_ms',
        count: 2,
        min: 100,
        max: 200,
        avg: 150,
        p95: 200,
        latestValue: 200,
        latestEventTimestamp: now - 5_000,
      },
    ]);

    const badWindow = await app.inject({
      method: 'GET',
      url: `/services/${serviceId}/metrics/summary?windowMs=50`,
    });
    expect(badWindow.statusCode).toBe(400);
  });

  it('opens and resolves METRIC_THRESHOLD incidents deterministically without duplicates', async () => {
    const events: RealtimeDomainEvent[] = [];
    eventHub.subscribe((e) => events.push(e));

    const svcRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'checkout-api' },
    });
    const serviceId = (svcRes.json() as { id: string }).id;

    // Create rule: avg(latency_ms) > 200 over 60s, minSamples = 2
    const ruleRes = await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/rules`,
      payload: {
        metric: 'latency_ms',
        operator: 'gt',
        threshold: 200,
        windowMs: 60_000,
        minSamples: 2,
      },
    });
    expect(ruleRes.statusCode).toBe(201);
    const rule = ruleRes.json() as { id: string; metric: string };

    // Verify GET /rules returns it
    const listRes = await app.inject({ method: 'GET', url: `/services/${serviceId}/rules` });
    expect(listRes.statusCode).toBe(200);
    expect((listRes.json() as { rules: unknown[] }).rules).toHaveLength(1);

    // 1st high sample -> insufficient (minSamples = 2), no incident
    await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/measurements`,
      payload: { metric: 'latency_ms', value: 300 },
    });
    let incRes = await app.inject({ method: 'GET', url: `/incidents?serviceId=${serviceId}` });
    expect((incRes.json() as { incidents: unknown[] }).incidents).toHaveLength(0);

    // 2nd high sample -> avg = 350 > 200 -> opens METRIC_THRESHOLD incident
    now += 1_000;
    await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/measurements`,
      payload: { metric: 'latency_ms', value: 400 },
    });
    incRes = await app.inject({ method: 'GET', url: `/incidents?serviceId=${serviceId}&status=open` });
    const openIncidents = (incRes.json() as { incidents: Array<{ incidentType: string; status: string }> })
      .incidents;
    expect(openIncidents).toHaveLength(1);
    expect(openIncidents[0]?.incidentType).toBe('METRIC_THRESHOLD');
    expect(events.some((e) => e.type === 'incident.opened')).toBe(true);

    // 3rd high sample -> still only 1 open incident (no duplicate)
    now += 1_000;
    await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/measurements`,
      payload: { metric: 'latency_ms', value: 500 },
    });
    incRes = await app.inject({ method: 'GET', url: `/incidents?serviceId=${serviceId}&status=open` });
    expect((incRes.json() as { incidents: unknown[] }).incidents).toHaveLength(1);

    // Advance window past old spikes, send 2 healthy samples -> resolves incident
    now += 120_000;
    await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/measurements`,
      payload: { metric: 'latency_ms', value: 50 },
    });
    now += 1_000;
    await app.inject({
      method: 'POST',
      url: `/services/${serviceId}/measurements`,
      payload: { metric: 'latency_ms', value: 60 },
    });

    incRes = await app.inject({ method: 'GET', url: `/incidents?serviceId=${serviceId}&status=resolved` });
    const resolvedIncidents = (
      incRes.json() as { incidents: Array<{ incidentType: string; resolvedAt: number | null }> }
    ).incidents;
    expect(resolvedIncidents).toHaveLength(1);
    expect(resolvedIncidents[0]?.incidentType).toBe('METRIC_THRESHOLD');
    expect(resolvedIncidents[0]?.resolvedAt).toBe(now);
    expect(events.some((e) => e.type === 'incident.resolved')).toBe(true);

    // Delete rule -> 204, second delete -> 404
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/services/${serviceId}/rules/${rule.id}`,
    });
    expect(delRes.statusCode).toBe(204);
    const delAgain = await app.inject({
      method: 'DELETE',
      url: `/services/${serviceId}/rules/${rule.id}`,
    });
    expect(delAgain.statusCode).toBe(404);
  });
});
