import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadApiConfig, type ApiConfig } from '../src/config.js';
import {
  DEFAULT_MIGRATIONS_DIR,
  loadMigrations,
  runMigrations,
} from '../src/db/migrations.js';
import {
  computeReachableIds,
  wouldCreateCycle,
} from '../src/services/dependency-service.js';
import { createIncident } from '../src/services/incident-service-horizon.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';

function makeConfig(): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'false',
  } as NodeJS.ProcessEnv);
}

describe('dependency graph algorithms (unit)', () => {
  it('detects direct, two-hop, and multi-hop cycles while allowing diamond DAGs', () => {
    const edges = [
      { serviceId: 'A', dependsOnServiceId: 'B' },
      { serviceId: 'B', dependsOnServiceId: 'C' },
      { serviceId: 'A', dependsOnServiceId: 'D' },
    ];

    expect(wouldCreateCycle(edges, 'A', 'A')).toBe(true);
    expect(wouldCreateCycle(edges, 'B', 'A')).toBe(true);
    expect(wouldCreateCycle(edges, 'C', 'A')).toBe(true);
    // Diamond D -> C is valid (no cycle)
    expect(wouldCreateCycle(edges, 'D', 'C')).toBe(false);
  });

  it('computes transitive upstream dependencies and downstream blast radius deterministically', () => {
    const edges = [
      { serviceId: 'web', dependsOnServiceId: 'api' },
      { serviceId: 'api', dependsOnServiceId: 'payments' },
      { serviceId: 'payments', dependsOnServiceId: 'postgres' },
      { serviceId: 'api', dependsOnServiceId: 'postgres' },
    ];

    expect(computeReachableIds(edges, 'web', 'upstream')).toEqual([
      'api',
      'payments',
      'postgres',
    ]);
    expect(computeReachableIds(edges, 'postgres', 'downstream')).toEqual([
      'api',
      'payments',
      'web',
    ]);
    expect(computeReachableIds(edges, 'postgres', 'upstream')).toEqual([]);
  });
});

describe('service dependency routes and impact analysis (API)', () => {
  let temp: TempDatabase;
  let now: number;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);
    now = 1_700_000_000_000;

    app = buildApp({
      config: makeConfig(),
      database: temp.database,
      readMigrationStatus: async () => ({
        applied: ['001', '002', '003', '004', '005', '006'],
        pending: [],
        orphaned: [],
      }),
      clock: { now: () => now },
    });
  });

  afterEach(async () => {
    await app.close();
    await temp.cleanup();
  });

  it('creates edges, rejects self-dependencies, duplicates, and cycles, and computes root-cause impact', async () => {
    const createSvc = async (name: string): Promise<string> => {
      const res = await app.inject({ method: 'POST', url: '/services', payload: { name } });
      expect(res.statusCode).toBe(201);
      return (res.json() as { id: string }).id;
    };

    const gatewayId = await createSvc('api-gateway');
    const paymentsId = await createSvc('payment-api');
    const dbId = await createSvc('postgres-db');

    // Heartbeat all 3 services; then let postgres-db go stale and open an incident on it.
    await app.inject({ method: 'POST', url: `/services/${gatewayId}/heartbeats`, payload: {} });
    await app.inject({ method: 'POST', url: `/services/${paymentsId}/heartbeats`, payload: {} });
    await app.inject({ method: 'POST', url: `/services/${dbId}/heartbeats`, payload: {} });

    now += 40_000;
    await app.inject({ method: 'POST', url: `/services/${gatewayId}/heartbeats`, payload: {} });
    await app.inject({ method: 'POST', url: `/services/${paymentsId}/heartbeats`, payload: {} });

    await createIncident(temp.database, {
      id: 'inc_0123456789abcdef1',
      incidentType: 'SERVICE_STALE',
      serviceId: dbId,
      status: 'open',
      openedAt: now,
    });

    // Self-dependency -> 400
    const selfRes = await app.inject({
      method: 'POST',
      url: `/services/${gatewayId}/dependencies`,
      payload: { dependsOnServiceId: gatewayId },
    });
    expect(selfRes.statusCode).toBe(400);

    // gateway -> payments -> postgres
    const e1 = await app.inject({
      method: 'POST',
      url: `/services/${gatewayId}/dependencies`,
      payload: { dependsOnServiceId: paymentsId },
    });
    expect(e1.statusCode).toBe(201);

    const e2 = await app.inject({
      method: 'POST',
      url: `/services/${paymentsId}/dependencies`,
      payload: { dependsOnServiceId: dbId },
    });
    expect(e2.statusCode).toBe(201);

    // Duplicate -> 409
    const dup = await app.inject({
      method: 'POST',
      url: `/services/${gatewayId}/dependencies`,
      payload: { dependsOnServiceId: paymentsId },
    });
    expect(dup.statusCode).toBe(409);

    // Cycle (postgres -> gateway) -> 409
    const cycle = await app.inject({
      method: 'POST',
      url: `/services/${dbId}/dependencies`,
      payload: { dependsOnServiceId: gatewayId },
    });
    expect(cycle.statusCode).toBe(409);

    // Full graph
    const graphRes = await app.inject({ method: 'GET', url: '/dependencies/graph' });
    expect(graphRes.statusCode).toBe(200);
    const graph = graphRes.json() as {
      nodes: Array<{ id: string; status: string; openIncidentCount: number }>;
      edges: unknown[];
    };
    expect(graph.nodes).toHaveLength(3);
    expect(graph.edges).toHaveLength(2);

    // Impact on gateway should report payments + postgres upstream, and postgres as affectedUpstream!
    const impactRes = await app.inject({
      method: 'GET',
      url: `/services/${gatewayId}/impact`,
    });
    expect(impactRes.statusCode).toBe(200);
    const impact = impactRes.json() as {
      upstream: Array<{ id: string }>;
      downstream: Array<{ id: string }>;
      affectedUpstream: Array<{ id: string; status: string; openIncidentCount: number }>;
    };
    expect(impact.upstream.map((n) => n.id).sort()).toEqual([dbId, paymentsId].sort());
    expect(impact.downstream).toEqual([]);
    expect(impact.affectedUpstream).toHaveLength(1);
    expect(impact.affectedUpstream[0]).toMatchObject({
      id: dbId,
      status: 'stale',
      openIncidentCount: 1,
    });

    // Remove edge -> 204, second delete -> 404
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/services/${gatewayId}/dependencies/${paymentsId}`,
    });
    expect(delRes.statusCode).toBe(204);

    const delAgain = await app.inject({
      method: 'DELETE',
      url: `/services/${gatewayId}/dependencies/${paymentsId}`,
    });
    expect(delAgain.statusCode).toBe(404);
  });
});
