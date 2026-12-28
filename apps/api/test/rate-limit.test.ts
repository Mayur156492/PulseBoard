import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadApiConfig, type ApiConfig } from '../src/config.js';
import {
  DEFAULT_MIGRATIONS_DIR,
  loadMigrations,
  runMigrations,
} from '../src/db/migrations.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';

function makeRateLimitedConfig(maxRequests: number, windowMs: number): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'false',
    RATE_LIMIT_ENABLED: 'true',
    RATE_LIMIT_MAX: String(maxRequests),
    RATE_LIMIT_WINDOW_MS: String(windowMs),
  } as NodeJS.ProcessEnv);
}

describe('HTTP rate limiting', () => {
  let temp: TempDatabase;
  let now: number;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);
    now = 1_700_000_000_000;

    app = buildApp({
      config: makeRateLimitedConfig(2, 10_000),
      database: temp.database,
      readMigrationStatus: async () => ({
        applied: ['001', '002', '003', '004', '005', '006', '007'],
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

  it('enforces maxRequests per window, sets Retry-After, exempts health probes, and resets after windowMs', async () => {
    const r1 = await app.inject({ method: 'GET', url: '/services' });
    expect(r1.statusCode).toBe(200);
    expect(r1.headers['x-ratelimit-limit']).toBe('2');
    expect(r1.headers['x-ratelimit-remaining']).toBe('1');

    const r2 = await app.inject({ method: 'GET', url: '/services' });
    expect(r2.statusCode).toBe(200);
    expect(r2.headers['x-ratelimit-remaining']).toBe('0');

    // 3rd request within window -> 429 RATE_LIMITED
    const r3 = await app.inject({ method: 'GET', url: '/services' });
    expect(r3.statusCode).toBe(429);
    expect(r3.headers['retry-after']).toBe('10');
    expect((r3.json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED');

    // /health remains exempt so liveness probes never fail under load
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);

    // Advance clock past window -> requests succeed again
    now += 10_001;
    const r4 = await app.inject({ method: 'GET', url: '/services' });
    expect(r4.statusCode).toBe(200);
    expect(r4.headers['x-ratelimit-remaining']).toBe('1');
  });
});
