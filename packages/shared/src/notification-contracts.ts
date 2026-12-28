/**
 * Wire contracts for incident webhook notifications and delivery history.
 * Pure types and runtime validators only.
 */

import type { ServerTimestamp } from './time.js';

export type NotificationEventType = 'incident.opened' | 'incident.resolved' | 'test';
export type NotificationDeliveryStatus = 'delivered' | 'failed';

export interface NotificationConfigUpdateRequest {
  readonly webhookUrl: string;
  readonly enabled: boolean;
}

export interface NotificationConfigResponse {
  readonly webhookUrl: string;
  readonly enabled: boolean;
  readonly updatedAt: ServerTimestamp | null;
}

export interface NotificationDeliveryRecord {
  readonly id: string;
  readonly eventType: NotificationEventType;
  readonly incidentId: string | null;
  readonly serviceId: string | null;
  readonly targetUrl: string;
  readonly status: NotificationDeliveryStatus;
  readonly httpStatus: number | null;
  readonly errorMessage: string | null;
  readonly attemptedAt: ServerTimestamp;
}

export interface NotificationDeliveriesResponse {
  readonly deliveries: readonly NotificationDeliveryRecord[];
}

export interface NotificationTestResponse {
  readonly delivery: NotificationDeliveryRecord;
}

const VALID_EVENT_TYPES = new Set<string>(['incident.opened', 'incident.resolved', 'test']);
const VALID_DELIVERY_STATUSES = new Set<string>(['delivered', 'failed']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isNotificationConfigResponse(value: unknown): value is NotificationConfigResponse {
  if (!isRecord(value)) return false;
  const updatedAt = value['updatedAt'];
  return (
    typeof value['webhookUrl'] === 'string' &&
    typeof value['enabled'] === 'boolean' &&
    (updatedAt === null || isNonNegativeInt(updatedAt))
  );
}

export function isNotificationDeliveryRecord(value: unknown): value is NotificationDeliveryRecord {
  if (!isRecord(value)) return false;
  return (
    typeof value['id'] === 'string' &&
    typeof value['eventType'] === 'string' &&
    VALID_EVENT_TYPES.has(value['eventType']) &&
    (value['incidentId'] === null || typeof value['incidentId'] === 'string') &&
    (value['serviceId'] === null || typeof value['serviceId'] === 'string') &&
    typeof value['targetUrl'] === 'string' &&
    typeof value['status'] === 'string' &&
    VALID_DELIVERY_STATUSES.has(value['status']) &&
    (value['httpStatus'] === null || typeof value['httpStatus'] === 'number') &&
    (value['errorMessage'] === null || typeof value['errorMessage'] === 'string') &&
    isNonNegativeInt(value['attemptedAt'])
  );
}

export function isNotificationDeliveriesResponse(
  value: unknown,
): value is NotificationDeliveriesResponse {
  if (!isRecord(value) || !Array.isArray(value['deliveries'])) return false;
  return value['deliveries'].every(isNotificationDeliveryRecord);
}

export function isNotificationTestResponse(value: unknown): value is NotificationTestResponse {
  if (!isRecord(value)) return false;
  return isNotificationDeliveryRecord(value['delivery']);
}
