import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadApiConfig, type ApiConfig } from '../src/config.js';
import { DEFAULT_MIGRATIONS_DIR, loadMigrations, runMigrations } from '../src/db/migrations.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';

function makeConfig(overrides: Record<string, string> = {}): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'false',
    ...overrides,
  } as NodeJS.ProcessEnv);
}

describe('deployment and change markers', () => {
  let temp: TempDatabase;
  let app: ReturnType<typeof buildApp>;
  let now: number;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);
    now = 1_700_000_000_000;
  });

  afterEach(async () => {
    if (app !== undefined) {
      await app.close();
    }
    await temp.cleanup();
  });

  it('persists markers scoped by service and filters accurately by time range', async () => {
    app = buildApp({
      config: makeConfig(),
      database: temp.database,
      readMigrationStatus: async () => ({ applied: ['010'], pending: [], orphaned: [] }),
      clock: { now: () => now },
    });

    const svcARes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'payments-api' },
    });
    const svcA = svcARes.json() as { id: string };

    const svcBRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'billing-api' },
    });
    const svcB = svcBRes.json() as { id: string };

    // Record two markers on service A at distinct timestamps and one on service B
    const m1 = await app.inject({
      method: 'POST',
      url: `/services/${svcA.id}/markers`,
      payload: {
        kind: 'deployment',
        title: 'Release v2.4.0',
        version: 'v2.4.0',
        timestamp: now - 60_000,
      },
    });
    expect(m1.statusCode).toBe(201);
    expect(m1.json()).toMatchObject({
      serviceId: svcA.id,
      kind: 'deployment',
      title: 'Release v2.4.0',
      version: 'v2.4.0',
      timestamp: now - 60_000,
    });

    const m2 = await app.inject({
      method: 'POST',
      url: `/services/${svcA.id}/markers`,
      payload: {
        kind: 'config',
        title: 'Increase DB pool size',
        timestamp: now - 10_000,
      },
    });
    expect(m2.statusCode).toBe(201);

    await app.inject({
      method: 'POST',
      url: `/services/${svcB.id}/markers`,
      payload: {
        kind: 'deployment',
        title: 'Billing v1.0.1',
        timestamp: now - 30_000,
      },
    });

    // Listing service A returns only service A markers, newest first
    const allA = await app.inject({ method: 'GET', url: `/services/${svcA.id}/markers` });
    expect(allA.statusCode).toBe(200);
    const markersA = (allA.json() as { markers: Array<{ title: string }> }).markers;
    expect(markersA.map((m) => m.title)).toEqual(['Increase DB pool size', 'Release v2.4.0']);

    // Time-range filter returns only markers within [from, to]
    const ranged = await app.inject({
      method: 'GET',
      url: `/services/${svcA.id}/markers?from=${String(now - 20_000)}&to=${String(now)}`,
    });
    expect(ranged.statusCode).toBe(200);
    expect((ranged.json() as { markers: Array<{ title: string }> }).markers).toHaveLength(1);
    expect((ranged.json() as { markers: Array<{ title: string }> }).markers[0]?.title).toBe(
      'Increase DB pool size',
    );
  });

  it('allows a deployment pipeline using a scoped service token to post markers only for its own service', async () => {
    const operatorToken = 'op_secret_token_for_marker_test';
    app = buildApp({
      config: makeConfig({ AUTH_ENABLED: 'true', AUTH_OPERATOR_TOKEN: operatorToken }),
      database: temp.database,
      readMigrationStatus: async () => ({ applied: ['010'], pending: [], orphaned: [] }),
      clock: { now: () => now },
    });

    const svcA = (
      await app.inject({
        method: 'POST',
        url: '/services',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { name: 'checkout-api' },
      })
    ).json() as { id: string };

    const svcB = (
      await app.inject({
        method: 'POST',
        url: '/services',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { name: 'orders-api' },
      })
    ).json() as { id: string };

    const tokRes = await app.inject({
      method: 'POST',
      url: `/services/${svcA.id}/tokens`,
      headers: { authorization: `Bearer ${operatorToken}` },
      payload: { label: 'ci-deploy-pipeline' },
    });
    const { token: svcToken } = tokRes.json() as { token: string };

    // Pipeline can record a marker for its own service
    const okRes = await app.inject({
      method: 'POST',
      url: `/services/${svcA.id}/markers`,
      headers: { authorization: `Bearer ${svcToken}` },
      payload: { kind: 'deployment', title: 'CI deploy #42', version: 'sha-abc123' },
    });
    expect(okRes.statusCode).toBe(201);

    // Pipeline CANNOT record a marker for another service (403 Forbidden)
    const forbiddenRes = await app.inject({
      method: 'POST',
      url: `/services/${svcB.id}/markers`,
      headers: { authorization: `Bearer ${svcToken}` },
      payload: { kind: 'deployment', title: 'Cross-service attempt' },
    });
    expect(forbiddenRes.statusCode).toBe(403);
  });
});
