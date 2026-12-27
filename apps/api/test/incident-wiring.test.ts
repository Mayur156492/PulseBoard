import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { loadApiConfig, type ApiConfig } from '../src/config.js';
import {
  DEFAULT_MIGRATIONS_DIR,
  loadMigrations,
  runMigrations,
} from '../src/db/migrations.js';
import type { Database } from '../src/ports.js';
import {
  findOpenIncidentByServiceId,
  listIncidentsForService,
} from '../src/services/incident-service-horizon.js';
import {
  createIncidentScheduler,
  createIncidentSchedulerState,
  type IncidentSchedulerHandle,
} from '../src/wiring/incident-wiring.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';
import { makeTestServiceId } from './helpers/id-generation.js';

function makeConfig(): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'false',
  } as NodeJS.ProcessEnv);
}

describe('incident scheduler wiring', () => {
  let temp: TempDatabase;
  let scheduler: IncidentSchedulerHandle | undefined;

  const staleServiceId = makeTestServiceId(10);
  const healthyServiceId = makeTestServiceId(11);
  const unknownServiceId = makeTestServiceId(12);

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);

    const createdAt = 1_700_000_000_000;
    await temp.database.execute(
      `INSERT INTO services (id, name, description, created_at) VALUES (?, ?, NULL, ?)`,
      [staleServiceId, 'stale-svc', createdAt],
    );
    await temp.database.execute(
      `INSERT INTO services (id, name, description, created_at) VALUES (?, ?, NULL, ?)`,
      [healthyServiceId, 'healthy-svc', createdAt],
    );
    await temp.database.execute(
      `INSERT INTO services (id, name, description, created_at) VALUES (?, ?, NULL, ?)`,
      [unknownServiceId, 'unknown-svc', createdAt],
    );

    await temp.database.execute(
      `INSERT INTO heartbeats (service_id, received_at, client_ts) VALUES (?, ?, NULL)`,
      [staleServiceId, createdAt],
    );
    await temp.database.execute(
      `INSERT INTO heartbeats (service_id, received_at, client_ts) VALUES (?, ?, NULL)`,
      [healthyServiceId, createdAt + 50_000],
    );
  });

  afterEach(async () => {
    if (scheduler !== undefined) {
      await scheduler.stop();
      scheduler = undefined;
    }
    await temp.cleanup();
  });

  it('reconciles stale services on start and cancels its timer on stop', async () => {
    const now = 1_700_000_060_000;
    let armedCount = 0;
    let cancelledCount = 0;

    const state = createIncidentSchedulerState();
    scheduler = createIncidentScheduler(
      temp.database,
      { now: () => now },
      {
        staleThresholdMs: 30_000,
        tickIntervalMs: 60_000,
        incidentType: 'SERVICE_STALE',
      },
      state,
      () => {
        armedCount += 1;
      },
      () => {
        cancelledCount += 1;
      },
    );

    await scheduler.start();

    expect(scheduler.running).toBe(true);
    expect(armedCount).toBe(1);

    const staleIncident = await findOpenIncidentByServiceId(temp.database, staleServiceId);
    const healthyIncident = await findOpenIncidentByServiceId(temp.database, healthyServiceId);
    const unknownIncident = await findOpenIncidentByServiceId(temp.database, unknownServiceId);

    expect(staleIncident).not.toBeNull();
    expect(staleIncident?.status).toBe('open');
    expect(staleIncident?.opened_at).toBe(now);
    expect(healthyIncident).toBeNull();
    expect(unknownIncident).toBeNull();

    await scheduler.stop();
    await scheduler.stop(); // idempotent

    expect(scheduler.running).toBe(false);
    expect(scheduler.shuttingDown).toBe(true);
    expect(cancelledCount).toBe(1);
  });

  it('resolves an open incident when a heartbeat arrives through the HTTP route', async () => {
    let currentTime = 1_700_000_060_000;
    const clock = { now: () => currentTime };
    const state = createIncidentSchedulerState();

    scheduler = createIncidentScheduler(
      temp.database,
      clock,
      {
        staleThresholdMs: 30_000,
        tickIntervalMs: 60_000,
        incidentType: 'SERVICE_STALE',
      },
      state,
      () => {},
      () => {},
    );

    await scheduler.start();

    const openBefore = await findOpenIncidentByServiceId(temp.database, staleServiceId);
    expect(openBefore).not.toBeNull();

    const app = buildApp({
      config: makeConfig(),
      database: temp.database,
      readMigrationStatus: async () => ({
        applied: ['001', '002', '003', '004'],
        pending: [],
        orphaned: [],
      }),
      clock,
      startedAt: currentTime - 1_000,
      incidentScheduler: scheduler,
    });

    try {
      currentTime += 5_000;
      const response = await app.inject({
        method: 'POST',
        url: `/services/${staleServiceId}/heartbeats`,
        payload: {},
      });
      expect(response.statusCode).toBe(200);

      // Stopping drains the heartbeat-triggered evaluation deterministically.
      await scheduler.stop();

      const openAfter = await findOpenIncidentByServiceId(temp.database, staleServiceId);
      expect(openAfter).toBeNull();

      const listed = await listIncidentsForService(
        temp.database,
        { serviceId: staleServiceId },
        currentTime,
      );
      expect(listed.incidents).toHaveLength(1);
      expect(listed.incidents[0]?.status).toBe('resolved');
      expect(listed.incidents[0]?.resolvedAt).toBe(currentTime);
    } finally {
      await app.close();
    }
  });

  it('coalesces overlapping scheduleService calls without concurrent evaluations and drains on stop', async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    let serviceLookupCount = 0;
    let releaseFirstLookup: (() => void) | undefined;

    const firstLookupGate = new Promise<void>((resolve) => {
      releaseFirstLookup = resolve;
    });

    const wrappedDatabase: Database = {
      execute: (sql, params) => temp.database.execute(sql, params),
      executeScript: (sql) => temp.database.executeScript(sql),
      transaction: (work) => temp.database.transaction(work),
      close: () => temp.database.close(),
      query: async <T>(sql: string, params?: readonly unknown[]): Promise<T[]> => {
        if (sql.includes('FROM services WHERE id = ?')) {
          serviceLookupCount += 1;
          concurrent += 1;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          try {
            if (serviceLookupCount === 1) {
              await firstLookupGate;
            }
            return await temp.database.query<T>(sql, params);
          } finally {
            concurrent -= 1;
          }
        }
        return temp.database.query<T>(sql, params);
      },
    };

    const now = 1_700_000_055_000;
    const state = createIncidentSchedulerState();
    scheduler = createIncidentScheduler(
      wrappedDatabase,
      { now: () => now },
      {
        staleThresholdMs: 30_000,
        tickIntervalMs: 60_000,
        incidentType: 'SERVICE_STALE',
      },
      state,
      () => {},
      () => {},
    );

    // Start with no services so startup reconciliation does not consume the gate.
    await temp.database.execute('DELETE FROM services');
    await scheduler.start();

    await temp.database.execute(
      `INSERT INTO services (id, name, description, created_at) VALUES (?, ?, NULL, ?)`,
      [healthyServiceId, 'healthy-svc', now - 10_000],
    );
    await temp.database.execute(
      `INSERT INTO heartbeats (service_id, received_at, client_ts) VALUES (?, ?, NULL)`,
      [healthyServiceId, now - 5_000],
    );

    // Burst 4 overlapping notifications for the same service.
    scheduler.scheduleService(healthyServiceId);
    scheduler.scheduleService(healthyServiceId);
    scheduler.scheduleService(healthyServiceId);
    scheduler.scheduleService(healthyServiceId);

    expect(state.activeByService.has(healthyServiceId)).toBe(true);
    expect(state.pendingByService.has(healthyServiceId)).toBe(true);

    // Release the first lookup so the coalesced follow-up runs, then drain via stop().
    releaseFirstLookup?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await scheduler.stop();

    expect(maxConcurrent).toBe(1);
    expect(serviceLookupCount).toBe(2);
    expect(state.activeByService.size).toBe(0);
    expect(state.pendingByService.size).toBe(0);
  });
});
