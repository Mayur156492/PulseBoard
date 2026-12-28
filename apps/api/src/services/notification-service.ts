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

export interface NotificationDispatcherOptions {
  readonly database: Database;
  readonly clock: Clock;
  readonly eventHub: RealtimeEventHub;
  /** Injectable for deterministic isolated tests; defaults to global fetch. */
  readonly fetchImpl?: typeof fetch;
  /** Optional hook checked before sending service-scoped incident notifications (Task 2 muting). */
  readonly isServiceMuted?: (serviceId: string, nowMs: number) => Promise<boolean>;
  /** Optional base URL for building shareable incident links in payloads (Task 4). */
  readonly dashboardBaseUrl?: string;
}

function validateWebhookUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'webhookUrl must be a valid http or https URL',
      details: [{ path: 'body.webhookUrl', message: 'invalid URL' }],
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'webhookUrl must use http or https protocol',
      details: [{ path: 'body.webhookUrl', message: 'unsupported protocol' }],
    });
  }
  return parsed.toString();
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
): Promise<NotificationConfigResponse> {
  const webhookUrl = validateWebhookUrl(request.webhookUrl);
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
  const doFetch = options.fetchImpl ?? globalThis.fetch;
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
      const response = await doFetch(targetUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'PulseBoard-Webhook/1.0',
        },
        body: JSON.stringify(payload),
        signal:
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(DELIVERY_TIMEOUT_MS)
            : null,
      });
      httpStatus = response.status;
      if (response.ok) {
        status = 'delivered';
      } else {
        errorMessage = `Webhook responded with HTTP ${String(response.status)}`;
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
