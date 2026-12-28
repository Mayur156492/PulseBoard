import type * as dns from 'node:dns';
import { lookup as dnsLookup } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';

import {
  toServerTimestamp,
  type IncidentResponse,
  type NotificationConfigResponse,
  type NotificationConfigUpdateRequest,
  type NotificationDeliveriesResponse,
  type NotificationDeliveryRecord,
  type NotificationEventType,
  type RealtimeDomainEvent,
} from '@pulseboard/shared';

import { AppError } from '../errors.js';
import type { Clock, Database } from '../ports.js';
import type { RealtimeEventHub } from '../realtime/event-hub.js';
import { generateServiceId } from './id-generation.js';
import { findServiceById } from './service-repository.js';

const SETTINGS_ROW_ID = 'default';
const DEFAULT_DELIVERY_LIMIT = 50;
const DELIVERY_TIMEOUT_MS = 5_000;

interface SettingsRow {
  readonly webhook_url: string;
  readonly enabled: number;
  readonly updated_at: number;
}

interface DeliveryRow {
  readonly id: string;
  readonly event_type: NotificationEventType;
  readonly incident_id: string | null;
  readonly service_id: string | null;
  readonly target_url: string;
  readonly status: 'delivered' | 'failed';
  readonly http_status: number | null;
  readonly error_msg: string | null;
  readonly attempted_at: number;
}

export interface NotificationDispatcher {
  sendTestNotification(): Promise<NotificationDeliveryRecord>;
  drain(): Promise<void>;
  close(): Promise<void>;
}

export interface WebhookDestinationPolicy {
  /** Optional explicit allowlist of lowercased hostnames. When non-empty, only these hosts are permitted. */
  readonly allowedHosts?: readonly string[];
  /** Permit plain `http:` destinations; defaults to `false` (HTTPS only). */
  readonly allowHttp?: boolean;
}

export type HostResolver = (hostname: string) => Promise<readonly string[]>;

export interface PinnedAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

export interface PinnedWebhookRequest {
  readonly url: URL;
  readonly addresses: readonly PinnedAddress[];
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

export interface PinnedWebhookResponse {
  readonly status: number;
}

export type WebhookTransport = (
  request: PinnedWebhookRequest,
) => Promise<PinnedWebhookResponse>;

export interface PinnedWebhookTransportOptions {
  /** Optional custom HTTPS agent (for transport-level tests with local TLS servers). */
  readonly httpsAgent?: https.Agent;
  /** Optional custom HTTP agent (for transport-level tests). */
  readonly httpAgent?: http.Agent;
}

export interface NotificationDispatcherOptions {
  readonly database: Database;
  readonly clock: Clock;
  readonly eventHub: RealtimeEventHub;
  /**
   * Injectable transport for tests; defaults to `createPinnedWebhookTransport()`,
   * which binds each socket directly to the policy-validated IP address(es)
   * without a second DNS lookup while preserving Host, SNI, and TLS verification.
   */
  readonly transport?: WebhookTransport;
  /** Legacy test injection hook; if provided without `transport`, used in isolated unit tests. */
  readonly fetchImpl?: typeof fetch;
  /** Outbound destination SSRF policy applied to both test and incident deliveries. */
  readonly policy?: WebhookDestinationPolicy;
  /** Injectable DNS resolver for deterministic SSRF tests; defaults to `dns.lookup(..., { all: true })`. */
  readonly resolveHost?: HostResolver;
  /** Optional hook checked before sending service-scoped incident notifications (Task 2 muting). */
  readonly isServiceMuted?: (serviceId: string, nowMs: number) => Promise<boolean>;
  /** Optional base URL for building shareable incident links in payloads (Task 4). */
  readonly dashboardBaseUrl?: string;
}

/**
 * Creates the production outbound webhook transport using `node:https` / `node:http`
 * with a pinned `lookup` callback so sockets connect strictly to the IP addresses
 * already approved by the destination policy (preventing DNS rebinding / second
 * unrestricted DNS lookups), while preserving the original hostname for `Host`,
 * TLS SNI (`servername`), and strict certificate verification (`rejectUnauthorized: true`).
 * Redirects are never followed.
 */
export function createPinnedWebhookTransport(
  transportOptions: PinnedWebhookTransportOptions = {},
): WebhookTransport {
  return (request: PinnedWebhookRequest): Promise<PinnedWebhookResponse> => {
    const { url, addresses, body, headers, timeoutMs } = request;
    if (addresses.length === 0) {
      return Promise.reject(new Error('No validated destination addresses available'));
    }

    const pinnedLookup = (
      _hostname: string,
      lookupOptions:
        | dns.LookupOptions
        | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void),
      maybeCallback?: (
        err: NodeJS.ErrnoException | null,
        address: string | dns.LookupAddress[],
        family?: number,
      ) => void,
    ): void => {
      const callback = typeof lookupOptions === 'function' ? lookupOptions : maybeCallback;
      if (callback === undefined) return;
      const all =
        typeof lookupOptions === 'object' &&
        lookupOptions !== null &&
        lookupOptions.all === true;
      const primary = addresses[0]!;
      if (all) {
        (callback as unknown as (err: null, addresses: dns.LookupAddress[]) => void)(
          null,
          addresses.map((entry) => ({ address: entry.address, family: entry.family })),
        );
      } else {
        (callback as unknown as (err: null, address: string, family: number) => void)(
          null,
          primary.address,
          primary.family,
        );
      }
    };

    return new Promise<PinnedWebhookResponse>((resolve, reject) => {
      const isHttps = url.protocol === 'https:';
      const defaultPort = isHttps ? 443 : 80;
      const port = url.port.length > 0 ? Number(url.port) : defaultPort;
      const rawHostname = normalizeHostname(url.hostname);
      const bodyBytes = Buffer.byteLength(body, 'utf8');

      const requestHeaders: Record<string, string | number> = {
        ...headers,
        host: url.host,
        'content-length': bodyBytes,
      };

      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(timeoutMs)
          : undefined;

      const onResponse = (res: http.IncomingMessage): void => {
        const status = res.statusCode ?? 0;
        res.resume();
        resolve({ status });
      };

      let req: http.ClientRequest;
      if (isHttps) {
        const httpsOptions: https.RequestOptions = {
          protocol: 'https:',
          hostname: rawHostname,
          port,
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          headers: requestHeaders,
          lookup: pinnedLookup as unknown as http.RequestOptions['lookup'],
          // Explicit TLS hostname verification and SNI using the original hostname.
          rejectUnauthorized: true,
          ...(isIP(rawHostname) === 0 ? { servername: rawHostname } : {}),
          agent: transportOptions.httpsAgent ?? false,
          ...(signal !== undefined ? { signal } : {}),
        };
        req = https.request(httpsOptions, onResponse);
      } else {
        const httpOptions: http.RequestOptions = {
          protocol: 'http:',
          hostname: rawHostname,
          port,
          path: `${url.pathname}${url.search}`,
          method: 'POST',
          headers: requestHeaders,
          lookup: pinnedLookup as unknown as http.RequestOptions['lookup'],
          agent: transportOptions.httpAgent ?? false,
          ...(signal !== undefined ? { signal } : {}),
        };
        req = http.request(httpOptions, onResponse);
      }

      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error(`Webhook delivery timed out after ${String(timeoutMs)}ms`));
      });

      req.on('error', (error) => {
        reject(error);
      });

      req.end(body);
    });
  };
}

const BLOCKED_HOSTNAMES = new Set<string>([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);

function normalizeHostname(rawHost: string): string {
  const lower = rawHost.trim().toLowerCase().replace(/\.+$/, '');
  if (lower.startsWith('[') && lower.endsWith(']')) {
    return lower.slice(1, -1);
  }
  return lower;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return true;
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = octets as [number, number, number, number];

  if (a === 0) return true; // 0.0.0.0/8 (this network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

/**
 * Returns true if the given IPv4 or IPv6 literal is loopback, private,
 * link-local, metadata, multicast, or otherwise non-public.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = normalizeHostname(rawIp);
  const ipVersion = isIP(ip);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (ipVersion === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (lower.startsWith('::ffff:')) {
      const suffix = lower.slice('::ffff:'.length);
      if (isIP(suffix) === 4) {
        return isPrivateOrReservedIpv4(suffix);
      }
      const hexParts = suffix.split(':');
      if (hexParts.length === 2) {
        const hi = Number.parseInt(hexParts[0]!, 16);
        const lo = Number.parseInt(hexParts[1]!, 16);
        if (Number.isInteger(hi) && Number.isInteger(lo) && hi >= 0 && hi <= 0xffff && lo >= 0 && lo <= 0xffff) {
          const ipv4 = `${String((hi >> 8) & 0xff)}.${String(hi & 0xff)}.${String((lo >> 8) & 0xff)}.${String(lo & 0xff)}`;
          return isPrivateOrReservedIpv4(ipv4);
        }
      }
      return true;
    }
    const firstHextet = Number.parseInt(lower.split(':')[0] ?? '', 16);
    if (Number.isNaN(firstHextet)) return true;
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (firstHextet === 0) return true; // reserved / unspecified / IPv4-compatible
    return false;
  }
  return true;
}

function checkStaticDestinationPolicy(
  raw: string,
  policy: WebhookDestinationPolicy = {},
): { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: string } {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'webhookUrl must be a valid URL' };
  }

  const allowHttp = policy.allowHttp === true;
  if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) {
    return {
      ok: false,
      reason: allowHttp
        ? 'webhookUrl must use http or https protocol'
        : 'webhookUrl must use https protocol',
    };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, reason: 'webhookUrl must not include embedded credentials' };
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (hostname.length === 0) {
    return { ok: false, reason: 'webhookUrl must specify a destination host' };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return { ok: false, reason: `Destination host "${hostname}" is not allowed by outbound policy` };
  }

  if (isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    return {
      ok: false,
      reason: `Destination IP "${hostname}" is in a private or reserved range`,
    };
  }

  const allowedHosts = policy.allowedHosts ?? [];
  if (allowedHosts.length > 0) {
    const normalizedAllowlist = new Set(allowedHosts.map(normalizeHostname));
    if (!normalizedAllowlist.has(hostname)) {
      return {
        ok: false,
        reason: `Destination host "${hostname}" is not in the configured webhook allowlist`,
      };
    }
  }

  return { ok: true, url: parsed };
}

async function defaultResolveHost(hostname: string): Promise<readonly string[]> {
  if (isIP(hostname) !== 0) {
    return [hostname];
  }
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => entry.address);
}

function validateWebhookUrl(raw: string, policy: WebhookDestinationPolicy = {}): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';
  const verdict = checkStaticDestinationPolicy(trimmed, policy);
  if (!verdict.ok) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: verdict.reason,
      details: [{ path: 'body.webhookUrl', message: verdict.reason }],
    });
  }
  return verdict.url.toString();
}

function mapDeliveryRow(row: DeliveryRow): NotificationDeliveryRecord {
  return {
    id: row.id,
    eventType: row.event_type,
    incidentId: row.incident_id,
    serviceId: row.service_id,
    targetUrl: row.target_url,
    status: row.status,
    httpStatus: row.http_status,
    errorMessage: row.error_msg,
    attemptedAt: toServerTimestamp(row.attempted_at),
  };
}

export async function getNotificationConfig(
  database: Database,
): Promise<NotificationConfigResponse> {
  const rows = await database.query<SettingsRow>(
    `SELECT webhook_url, enabled, updated_at
       FROM notification_settings
      WHERE id = ?`,
    [SETTINGS_ROW_ID],
  );
  const row = rows[0];
  if (row === undefined) {
    return { webhookUrl: '', enabled: false, updatedAt: null };
  }
  return {
    webhookUrl: row.webhook_url,
    enabled: row.enabled === 1,
    updatedAt: toServerTimestamp(row.updated_at),
  };
}

export async function updateNotificationConfig(
  database: Database,
  request: NotificationConfigUpdateRequest,
  nowMs: number,
  policy: WebhookDestinationPolicy = {},
): Promise<NotificationConfigResponse> {
  const webhookUrl = validateWebhookUrl(request.webhookUrl, policy);
  if (request.enabled && webhookUrl.length === 0) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'webhookUrl is required when notifications are enabled',
      details: [{ path: 'body.webhookUrl', message: 'required when enabled' }],
    });
  }

  const updatedAt = Math.max(0, Math.trunc(nowMs));
  await database.execute(
    `INSERT INTO notification_settings (id, webhook_url, enabled, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       webhook_url = excluded.webhook_url,
       enabled = excluded.enabled,
       updated_at = excluded.updated_at`,
    [SETTINGS_ROW_ID, webhookUrl, request.enabled ? 1 : 0, updatedAt],
  );

  return {
    webhookUrl,
    enabled: request.enabled,
    updatedAt: toServerTimestamp(updatedAt),
  };
}

export async function listNotificationDeliveries(
  database: Database,
  limit = DEFAULT_DELIVERY_LIMIT,
): Promise<NotificationDeliveriesResponse> {
  const bounded = Math.max(1, Math.min(200, Math.trunc(limit)));
  const rows = await database.query<DeliveryRow>(
    `SELECT id, event_type, incident_id, service_id, target_url, status, http_status, error_msg, attempted_at
       FROM notification_deliveries
      ORDER BY attempted_at DESC, id COLLATE BINARY DESC
      LIMIT ?`,
    [bounded],
  );
  return { deliveries: rows.map(mapDeliveryRow) };
}

async function recordDelivery(
  database: Database,
  record: NotificationDeliveryRecord,
): Promise<void> {
  await database.execute(
    `INSERT INTO notification_deliveries
       (id, event_type, incident_id, service_id, target_url, status, http_status, error_msg, attempted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.eventType,
      record.incidentId,
      record.serviceId,
      record.targetUrl,
      record.status,
      record.httpStatus,
      record.errorMessage,
      record.attemptedAt,
    ],
  );
}

/**
 * Creates an explicitly owned webhook notification dispatcher bound to the
 * app's `RealtimeEventHub`. Delivery errors are recorded persistently and
 * never interrupt incident tracking.
 */
export function createNotificationDispatcher(
  options: NotificationDispatcherOptions,
): NotificationDispatcher {
  const { database, clock, eventHub } = options;
  const policy = options.policy ?? {};
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  const sendRequest: WebhookTransport =
    options.transport ??
    (options.fetchImpl !== undefined
      ? async (req) => {
          const response = await options.fetchImpl!(req.url.toString(), {
            method: 'POST',
            redirect: 'manual',
            headers: { ...req.headers },
            body: req.body,
            signal:
              typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                ? AbortSignal.timeout(req.timeoutMs)
                : null,
          });
          if (response.type === 'opaqueredirect') {
            return { status: response.status >= 300 && response.status < 400 ? response.status : 302 };
          }
          return { status: response.status };
        }
      : createPinnedWebhookTransport());
  const inFlight = new Set<Promise<void>>();
  let closed = false;

  const deliverPayload = async (
    eventType: NotificationEventType,
    targetUrl: string,
    payload: Record<string, unknown>,
    meta: { readonly incidentId: string | null; readonly serviceId: string | null },
  ): Promise<NotificationDeliveryRecord> => {
    const id = generateServiceId();
    const attemptedAt = toServerTimestamp(Math.max(0, Math.trunc(clock.now())));

    let status: 'delivered' | 'failed' = 'failed';
    let httpStatus: number | null = null;
    let errorMessage: string | null = null;

    try {
      // Enforce destination policy at delivery time for both test and incident
      // notifications, then bind the connection directly to the validated IP(s)
      // so no second unrestricted DNS lookup occurs.
      const staticVerdict = checkStaticDestinationPolicy(targetUrl, policy);
      if (!staticVerdict.ok) {
        errorMessage = `Webhook destination blocked by outbound policy: ${staticVerdict.reason}`;
      } else {
        const hostname = normalizeHostname(staticVerdict.url.hostname);
        const resolvedIps = await resolveHost(hostname);
        if (resolvedIps.length === 0) {
          errorMessage = `Webhook destination blocked: could not resolve host "${hostname}"`;
        } else {
          const blockedIp = resolvedIps.find((ip) => isPrivateOrReservedIp(ip));
          if (blockedIp !== undefined) {
            errorMessage = `Webhook destination blocked by outbound policy: host "${hostname}" resolved to non-public address`;
          } else {
            const pinnedAddresses: PinnedAddress[] = [];
            for (const rawIp of resolvedIps) {
              const normalizedIp = normalizeHostname(rawIp);
              const family = isIP(normalizedIp);
              if (family === 4 || family === 6) {
                pinnedAddresses.push({ address: normalizedIp, family });
              }
            }
            if (pinnedAddresses.length === 0) {
              errorMessage = `Webhook destination blocked: no valid IP addresses resolved for "${hostname}"`;
            } else {
              const response = await sendRequest({
                url: staticVerdict.url,
                addresses: pinnedAddresses,
                body: JSON.stringify(payload),
                headers: {
                  'content-type': 'application/json',
                  'user-agent': 'PulseBoard-Webhook/1.0',
                },
                timeoutMs: DELIVERY_TIMEOUT_MS,
              });
              httpStatus = response.status;
              if (response.status >= 300 && response.status < 400) {
                errorMessage = `Webhook redirects are not allowed (HTTP ${String(response.status)})`;
              } else if (response.status >= 200 && response.status < 300) {
                status = 'delivered';
              } else {
                errorMessage = `Webhook responded with HTTP ${String(response.status)}`;
              }
            }
          }
        }
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'Webhook delivery failed';
    }

    const record: NotificationDeliveryRecord = {
      id,
      eventType,
      incidentId: meta.incidentId,
      serviceId: meta.serviceId,
      targetUrl,
      status,
      httpStatus,
      errorMessage,
      attemptedAt,
    };

    try {
      await recordDelivery(database, record);
    } catch {
      // Never allow delivery logging errors to interrupt incident lifecycle.
    }

    return record;
  };

  const handleIncidentEvent = async (
    eventType: 'incident.opened' | 'incident.resolved',
    incident: IncidentResponse,
  ): Promise<void> => {
    if (closed) return;

    const config = await getNotificationConfig(database);
    if (!config.enabled || config.webhookUrl.length === 0) {
      return;
    }

    const nowMs = clock.now();
    if (options.isServiceMuted !== undefined) {
      const muted = await options.isServiceMuted(incident.serviceId, nowMs);
      if (muted) {
        return;
      }
    }

    const service = await findServiceById(database, incident.serviceId);
    const timestamp =
      eventType === 'incident.resolved' && incident.resolvedAt !== null
        ? incident.resolvedAt
        : incident.openedAt;

    const payload: Record<string, unknown> = {
      event: eventType,
      incidentId: incident.id,
      serviceId: incident.serviceId,
      serviceName: service?.name ?? incident.serviceId,
      incidentType: incident.incidentType,
      status: incident.status,
      timestamp,
      ...(options.dashboardBaseUrl !== undefined
        ? {
            url: `${options.dashboardBaseUrl.replace(/\/+$/, '')}/?view=incidents&incident=${encodeURIComponent(incident.id)}&service=${encodeURIComponent(incident.serviceId)}`,
          }
        : {}),
    };

    await deliverPayload(eventType, config.webhookUrl, payload, {
      incidentId: incident.id,
      serviceId: incident.serviceId,
    });
  };

  const unsubscribe = eventHub.subscribe((event: RealtimeDomainEvent) => {
    if (closed) return;
    if (event.type !== 'incident.opened' && event.type !== 'incident.resolved') {
      return;
    }

    const task = handleIncidentEvent(event.type, event.incident)
      .catch(() => {
        // Isolated from incident tracking and HTTP handlers.
      })
      .finally(() => {
        inFlight.delete(task);
      });
    inFlight.add(task);
  });

  return {
    async sendTestNotification(): Promise<NotificationDeliveryRecord> {
      const config = await getNotificationConfig(database);
      if (config.webhookUrl.length === 0) {
        throw new AppError({
          code: 'VALIDATION_ERROR',
          statusCode: 400,
          message: 'Configure a webhook URL before sending a test notification',
          details: [{ path: 'webhookUrl', message: 'not configured' }],
        });
      }

      const nowMs = Math.max(0, Math.trunc(clock.now()));
      return deliverPayload(
        'test',
        config.webhookUrl,
        {
          event: 'test',
          message: 'PulseBoard test notification',
          timestamp: nowMs,
        },
        { incidentId: null, serviceId: null },
      );
    },

    async drain(): Promise<void> {
      while (inFlight.size > 0) {
        await Promise.allSettled([...inFlight]);
      }
    },

    async close(): Promise<void> {
      closed = true;
      unsubscribe();
      while (inFlight.size > 0) {
        await Promise.allSettled([...inFlight]);
      }
    },
  };
}
