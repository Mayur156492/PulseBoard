import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import { buildApp } from '../src/app.js';
import { ConfigError, loadApiConfig, type ApiConfig } from '../src/config.js';
import {
  DEFAULT_MIGRATIONS_DIR,
  loadMigrations,
  runMigrations,
} from '../src/db/migrations.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';

const OPERATOR_TOKEN = 'op_super_secret_token_1234567890';

function makeAuthConfig(env: Record<string, string> = {}): ApiConfig {
  return loadApiConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    CORS_ENABLED: 'false',
    AUTH_ENABLED: 'true',
    AUTH_OPERATOR_TOKEN: OPERATOR_TOKEN,
    ...env,
  } as NodeJS.ProcessEnv);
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

describe('authentication configuration validation', () => {
  it('rejects AUTH_ENABLED=true without a sufficiently long operator token', () => {
    expect(() =>
      loadApiConfig({
        NODE_ENV: 'test',
        CORS_ENABLED: 'false',
        AUTH_ENABLED: 'true',
      } as NodeJS.ProcessEnv),
    ).toThrow(ConfigError);

    expect(() =>
      loadApiConfig({
        NODE_ENV: 'test',
        CORS_ENABLED: 'false',
        AUTH_ENABLED: 'true',
        AUTH_OPERATOR_TOKEN: 'too-short',
      } as NodeJS.ProcessEnv),
    ).toThrow(ConfigError);
  });
});

describe('authentication, scoped service tokens, and WebSocket auth', () => {
  let temp: TempDatabase;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);

    app = buildApp({
      config: makeAuthConfig(),
      database: temp.database,
      readMigrationStatus: async () => ({
        applied: ['001', '002', '003', '004', '005', '006', '007'],
        pending: [],
        orphaned: [],
      }),
      clock: { now: () => 1_700_000_000_000 },
    });
  });

  afterEach(async () => {
    await app.close();
    await temp.cleanup();
  });

  it('allows public health/auth status routes while rejecting unauthenticated API calls with 401', async () => {
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);

    const status = await app.inject({ method: 'GET', url: '/auth/status' });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({ authEnabled: true, authenticated: false });

    const services = await app.inject({ method: 'GET', url: '/services' });
    expect(services.statusCode).toBe(401);
    expect((services.json() as { error: { code: string } }).error.code).toBe('UNAUTHORIZED');
  });

  it('enforces operator vs scoped service token authorization, blocks IDOR, and honors revocation', async () => {
    const opHeaders = { authorization: `Bearer ${OPERATOR_TOKEN}` };

    // Operator auth status
    const opStatus = await app.inject({ method: 'GET', url: '/auth/status', headers: opHeaders });
    expect(opStatus.json()).toEqual({
      authEnabled: true,
      authenticated: true,
      role: 'operator',
    });

    // Operator registers two services
    const svcARes = await app.inject({
      method: 'POST',
      url: '/services',
      headers: opHeaders,
      payload: { name: 'service-a' },
    });
    const svcBRes = await app.inject({
      method: 'POST',
      url: '/services',
      headers: opHeaders,
      payload: { name: 'service-b' },
    });
    expect(svcARes.statusCode).toBe(201);
    expect(svcBRes.statusCode).toBe(201);
    const svcA = (svcARes.json() as { id: string }).id;
    const svcB = (svcBRes.json() as { id: string }).id;

    // Operator creates a scoped ingestion token for service-a
    const tokRes = await app.inject({
      method: 'POST',
      url: `/services/${svcA}/tokens`,
      headers: opHeaders,
      payload: { label: 'ci-agent' },
    });
    expect(tokRes.statusCode).toBe(201);
    const createdToken = tokRes.json() as {
      token: string;
      metadata: { id: string; serviceId: string; label: string; revokedAt: number | null };
    };
    expect(createdToken.token.startsWith('pb_svc_')).toBe(true);
    expect(createdToken.metadata.revokedAt).toBeNull();

    // Listing tokens never leaks raw token or hash
    const listTokRes = await app.inject({
      method: 'GET',
      url: `/services/${svcA}/tokens`,
      headers: opHeaders,
    });
    expect(listTokRes.statusCode).toBe(200);
    expect(listTokRes.body).not.toContain(createdToken.token);

    const svcAHeaders = { authorization: `Bearer ${createdToken.token}` };

    // Service A token CAN ingest its own heartbeat & measurement
    const ownHb = await app.inject({
      method: 'POST',
      url: `/services/${svcA}/heartbeats`,
      headers: svcAHeaders,
      payload: {},
    });
    expect(ownHb.statusCode).toBe(200);

    const ownMeas = await app.inject({
      method: 'POST',
      url: `/services/${svcA}/measurements`,
      headers: svcAHeaders,
      payload: { metric: 'latency_ms', value: 15 },
    });
    expect(ownMeas.statusCode).toBe(201);

    // IDOR prevention: Service A token CANNOT ingest for Service B -> 403 FORBIDDEN
    const otherHb = await app.inject({
      method: 'POST',
      url: `/services/${svcB}/heartbeats`,
      headers: svcAHeaders,
      payload: {},
    });
    expect(otherHb.statusCode).toBe(403);
    expect((otherHb.json() as { error: { code: string } }).error.code).toBe('FORBIDDEN');

    // Privilege escalation prevention: Service A token CANNOT list services or read incidents -> 403
    const listSvc = await app.inject({
      method: 'GET',
      url: '/services',
      headers: svcAHeaders,
    });
    expect(listSvc.statusCode).toBe(403);

    const listInc = await app.inject({
      method: 'GET',
      url: '/incidents',
      headers: svcAHeaders,
    });
    expect(listInc.statusCode).toBe(403);

    // Revoke token -> immediate 401 on subsequent ingestion
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/services/${svcA}/tokens/${createdToken.metadata.id}`,
      headers: opHeaders,
    });
    expect(revokeRes.statusCode).toBe(204);

    const afterRevoke = await app.inject({
      method: 'POST',
      url: `/services/${svcA}/heartbeats`,
      headers: svcAHeaders,
      payload: {},
    });
    expect(afterRevoke.statusCode).toBe(401);
  });

  it('requires operator authentication for WebSocket /ws when auth is enabled', async () => {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;

    // Unauthenticated WS -> 1008
    expect(await waitForCloseCode(wsUrl)).toBe(1008);

    // Invalid token WS -> 1008
    expect(await waitForCloseCode(`${wsUrl}?token=wrong-token`)).toBe(1008);

    // Valid operator token connects and receives connected handshake
    const connected = await new Promise<boolean>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(OPERATOR_TOKEN)}`);
      ws.once('message', (data) => {
        const parsed = JSON.parse(data.toString('utf8')) as { type: string };
        ws.close();
        resolve(parsed.type === 'connected');
      });
      ws.once('error', reject);
    });
    expect(connected).toBe(true);
  });
});
