import * as https from 'node:https';
import type * as net from 'node:net';
import type { Duplex } from 'node:stream';
import * as tls from 'node:tls';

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
  createPinnedWebhookTransport,
  type NotificationDispatcher,
} from '../src/services/notification-service.js';
import {
  createIncidentScheduler,
  createIncidentSchedulerState,
  type IncidentSchedulerHandle,
} from '../src/wiring/incident-wiring.js';
import { createTempDatabase, type TempDatabase } from './helpers/database.js';
import { generateSelfSignedCertForHost } from './helpers/tls-cert.js';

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
  let webhookCalls: Array<{ url: string; body: Record<string, unknown>; redirect?: string }>;
  let nextWebhookResponse: () => Promise<Response>;
  let resolvedIpsByHost: Record<string, readonly string[]>;

  beforeEach(async () => {
    temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);

    now = 1_700_000_000_000;
    const clock = { now: () => now };
    eventHub = createRealtimeEventHub();
    webhookCalls = [];
    nextWebhookResponse = async () => new Response('ok', { status: 200 });
    resolvedIpsByHost = {
      'hooks.example.test': ['93.184.216.34'],
      'rebind.example.test': ['169.254.169.254'],
    };

    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      webhookCalls.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        ...(init?.redirect !== undefined ? { redirect: init.redirect } : {}),
      });
      return nextWebhookResponse();
    }) as unknown as typeof fetch;

    dispatcher = createNotificationDispatcher({
      database: temp.database,
      clock,
      eventHub,
      fetchImpl,
      resolveHost: async (hostname) => resolvedIpsByHost[hostname] ?? ['93.184.216.34'],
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

  it('blocks disallowed destinations (non-HTTPS, loopback, private/metadata IPs, DNS rebinding) and disables redirects for both test and incident deliveries', async () => {
    // 1. Config endpoint rejects non-HTTPS, credentials, localhost, and private/metadata IPs
    const rejectedUrls = [
      'http://hooks.example.test/insecure',
      'https://user:pass@hooks.example.test/creds',
      'https://localhost/hook',
      'https://127.0.0.1/hook',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/internal',
      'https://[::1]/loopback',
      'https://metadata.google.internal/computeMetadata/v1/',
    ];
    for (const badUrl of rejectedUrls) {
      const res = await app.inject({
        method: 'PUT',
        url: '/notifications/config',
        payload: { webhookUrl: badUrl, enabled: true },
      });
      expect(res.statusCode).toBe(400);
    }

    // 2. Host resolving to a metadata/private IP (DNS rebinding) is blocked before fetch for BOTH test & incident deliveries
    const rebindCfg = await app.inject({
      method: 'PUT',
      url: '/notifications/config',
      payload: { webhookUrl: 'https://rebind.example.test/hook', enabled: true },
    });
    expect(rebindCfg.statusCode).toBe(200);

    const testBlockedRes = await app.inject({ method: 'POST', url: '/notifications/test' });
    expect(testBlockedRes.statusCode).toBe(200);
    expect(testBlockedRes.json()).toMatchObject({
      delivery: {
        status: 'failed',
        httpStatus: null,
        errorMessage: expect.stringContaining('outbound policy'),
      },
    });
    expect(webhookCalls).toHaveLength(0);

    // Incident delivery to the same rebinding host is also blocked before fetch
    const svcRes = await app.inject({
      method: 'POST',
      url: '/services',
      payload: { name: 'ssrf-guard-api' },
    });
    const serviceId = (svcRes.json() as { id: string }).id;
    await app.inject({ method: 'POST', url: `/services/${serviceId}/heartbeats`, payload: {} });
    now += 40_000;
    scheduler.scheduleService(serviceId);
    await new Promise((r) => setTimeout(r, 25));
    await dispatcher.drain();
    expect(webhookCalls).toHaveLength(0);

    // 3. Approved HTTPS destination disables redirects (redirect: 'manual') and treats 3xx as failed
    await app.inject({
      method: 'PUT',
      url: '/notifications/config',
      payload: { webhookUrl: 'https://hooks.example.test/ops', enabled: true },
    });
    nextWebhookResponse = async () =>
      new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } });

    const redirectTestRes = await app.inject({ method: 'POST', url: '/notifications/test' });
    expect(redirectTestRes.statusCode).toBe(200);
    expect(redirectTestRes.json()).toMatchObject({
      delivery: {
        status: 'failed',
        httpStatus: 302,
        errorMessage: expect.stringContaining('redirects are not allowed'),
      },
    });
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0]?.redirect).toBe('manual');

    // 4. Approved HTTPS destination returning 200 succeeds with redirect: 'manual'
    nextWebhookResponse = async () => new Response('ok', { status: 200 });
    const okTestRes = await app.inject({ method: 'POST', url: '/notifications/test' });
    expect(okTestRes.statusCode).toBe(200);
    expect(okTestRes.json()).toMatchObject({
      delivery: {
        status: 'delivered',
        httpStatus: 200,
      },
    });
    expect(webhookCalls).toHaveLength(2);
    expect(webhookCalls[1]?.redirect).toBe('manual');
  });
});

describe('pinned webhook transport connection binding (TLS + DNS rebinding)', () => {
  it('connects strictly via policy-validated IP without a second DNS lookup, verifies TLS hostname and Host header, rejects redirects, and blocks private IPs before the connection layer', async () => {
    const temp = await createTempDatabase();
    const migrations = await loadMigrations(DEFAULT_MIGRATIONS_DIR);
    await runMigrations(temp.database, migrations);

    const { keyPem, certPem } = generateSelfSignedCertForHost('hooks.example.test');
    let serverStatus = 200;
    let serverLocation: string | undefined;
    const receivedRequests: Array<{ host: string | undefined; url: string | undefined; body: string }> = [];

    const server = https.createServer({ key: keyPem, cert: certPem }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        receivedRequests.push({
          host: req.headers.host,
          url: req.url,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        if (serverLocation !== undefined) {
          res.writeHead(serverStatus, { location: serverLocation });
        } else {
          res.writeHead(serverStatus);
        }
        res.end('ok');
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const serverAddress = server.address() as net.AddressInfo;

    const connectionAttempts: Array<{
      readonly pinnedIps: readonly string[];
      readonly servername: string | undefined;
      readonly rejectUnauthorized: boolean | undefined;
    }> = [];

    // Custom https.Agent that executes the pinned `lookup` provided by `createPinnedWebhookTransport`
    // to verify the exact IP(s) passed to the connection layer, then tunnels to our local TLS test server
    // with strict certificate verification (`rejectUnauthorized: true`) against `options.servername`.
    class ObservingTestHttpsAgent extends https.Agent {
      override createConnection(
        options: https.RequestOptions,
        cb?: (err: Error | null, stream: Duplex) => void,
      ): tls.TLSSocket {
        const pinnedIps: string[] = [];
        const lookupFn = options.lookup as
          | ((
              hostname: string,
              opts: { all?: boolean },
              done: (
                err: NodeJS.ErrnoException | null,
                addresses: Array<{ address: string; family: number }>,
              ) => void,
            ) => void)
          | undefined;
        if (typeof lookupFn === 'function') {
          lookupFn(String(options.host ?? ''), { all: true }, (_err, addrs) => {
            for (const entry of addrs) {
              pinnedIps.push(entry.address);
            }
          });
        }
        const servername =
          typeof options.servername === 'string' ? options.servername : undefined;
        const rejectUnauthorized =
          typeof options.rejectUnauthorized === 'boolean' ? options.rejectUnauthorized : undefined;
        connectionAttempts.push({
          pinnedIps,
          servername,
          rejectUnauthorized,
        });

        const socket = tls.connect(
          {
            host: '127.0.0.1',
            port: serverAddress.port,
            ...(servername !== undefined ? { servername } : {}),
            ca: certPem,
            rejectUnauthorized: rejectUnauthorized ?? true,
          },
          () => {
            cb?.(null, socket);
          },
        );
        socket.on('error', (err) => {
          cb?.(err, socket);
        });
        return socket;
      }
    }

    const now = 1_700_000_000_000;
    const clock = { now: () => now };
    const eventHub = createRealtimeEventHub();

    // Simulate DNS rebinding: 1st call returns approved public IP; a 2nd call would return 127.0.0.1!
    let resolveCount = 0;
    const resolveHost = vi.fn(async (hostname: string): Promise<readonly string[]> => {
      if (hostname === 'blocked.example.test') {
        return ['169.254.169.254'];
      }
      resolveCount += 1;
      if (hostname === 'hooks.example.test' && resolveCount === 1) {
        return ['93.184.216.34'];
      }
      if (hostname === 'hooks.example.test') {
        return ['93.184.216.34'];
      }
      return ['93.184.216.34'];
    });

    const httpsAgent = new ObservingTestHttpsAgent();
    const transport = createPinnedWebhookTransport({ httpsAgent });
    const dispatcher = createNotificationDispatcher({
      database: temp.database,
      clock,
      eventHub,
      transport,
      resolveHost,
    });

    const app = buildApp({
      config: makeConfig(),
      database: temp.database,
      readMigrationStatus: async () => ({ applied: ['011'], pending: [], orphaned: [] }),
      clock,
      eventHub,
      notificationDispatcher: dispatcher,
    });

    try {
      // 1. Approved HTTPS destination: binds strictly to 93.184.216.34, preserves Host + SNI + TLS verification
      await app.inject({
        method: 'PUT',
        url: '/notifications/config',
        payload: { webhookUrl: 'https://hooks.example.test/ops', enabled: true },
      });

      const okRes = await app.inject({ method: 'POST', url: '/notifications/test' });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json()).toMatchObject({
        delivery: { status: 'delivered', httpStatus: 200 },
      });
      // Exactly 1 DNS lookup and 1 connection attempt pinned to the approved IP
      expect(resolveHost).toHaveBeenCalledTimes(1);
      expect(connectionAttempts).toHaveLength(1);
      expect(connectionAttempts[0]).toEqual({
        pinnedIps: ['93.184.216.34'],
        servername: 'hooks.example.test',
        rejectUnauthorized: true,
      });
      expect(receivedRequests).toHaveLength(1);
      expect(receivedRequests[0]?.host).toBe('hooks.example.test');
      expect(receivedRequests[0]?.url).toBe('/ops');

      // 2. Hostname mismatch fails real TLS certificate verification and records failed delivery
      await app.inject({
        method: 'PUT',
        url: '/notifications/config',
        payload: { webhookUrl: 'https://wrong-host.example.test/ops', enabled: true },
      });
      const mismatchRes = await app.inject({ method: 'POST', url: '/notifications/test' });
      expect(mismatchRes.statusCode).toBe(200);
      expect(mismatchRes.json()).toMatchObject({
        delivery: { status: 'failed', httpStatus: null },
      });
      expect(connectionAttempts).toHaveLength(2);
      expect(connectionAttempts[1]?.servername).toBe('wrong-host.example.test');
      expect(connectionAttempts[1]?.rejectUnauthorized).toBe(true);

      // 3. Redirect from real HTTPS server is rejected without following
      serverStatus = 302;
      serverLocation = 'https://169.254.169.254/latest/meta-data/';
      await app.inject({
        method: 'PUT',
        url: '/notifications/config',
        payload: { webhookUrl: 'https://hooks.example.test/ops', enabled: true },
      });
      const redirectRes = await app.inject({ method: 'POST', url: '/notifications/test' });
      expect(redirectRes.statusCode).toBe(200);
      expect(redirectRes.json()).toMatchObject({
        delivery: {
          status: 'failed',
          httpStatus: 302,
          errorMessage: expect.stringContaining('redirects are not allowed'),
        },
      });
      expect(connectionAttempts).toHaveLength(3);

      // 4. Blocked IP NEVER reaches the connection layer (connectionAttempts stays at 3)
      await app.inject({
        method: 'PUT',
        url: '/notifications/config',
        payload: { webhookUrl: 'https://blocked.example.test/ops', enabled: true },
      });
      const blockedRes = await app.inject({ method: 'POST', url: '/notifications/test' });
      expect(blockedRes.statusCode).toBe(200);
      expect(blockedRes.json()).toMatchObject({
        delivery: {
          status: 'failed',
          httpStatus: null,
          errorMessage: expect.stringContaining('outbound policy'),
        },
      });
      expect(connectionAttempts).toHaveLength(3);
    } finally {
      httpsAgent.destroy();
      await dispatcher.close();
      await app.close();
      eventHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await temp.cleanup();
    }
  });
});
