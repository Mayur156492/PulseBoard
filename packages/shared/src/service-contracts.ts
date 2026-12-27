/** Contracts for service registration and heartbeat ingestion. */

import type { ServerTimestamp } from './time.js';

export interface ServiceRegistrationRequest {
  readonly name: string;
  readonly description?: string;
}

export interface ServiceRegistrationResponse {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly createdAt: ServerTimestamp;
}

export interface ServiceListResponse {
  readonly services: readonly ServiceRegistrationResponse[];
}

export interface HeartbeatRequest {
  readonly timestamp?: number;
}

export interface ServiceHeartbeatResponse {
  readonly serviceId: string;
  readonly receivedAt: ServerTimestamp;
  readonly status: ServiceStatus;
}

export type ServiceStatus = 'healthy' | 'stale' | 'unknown';

/**
 * Regex source used to validate service id identifiers.
 *
 * Exported so other packages can reuse the exact same grammar without duplicating
 * the pattern literal.
 */
export const SERVICE_ID_PATTERN_SOURCE = /^[A-Za-z0-9_-]{21}$/.source;

export interface ServiceDetailResponse {
  readonly service: ServiceRegistrationResponse;
  readonly latestHeartbeat?: {
    readonly receivedAt: ServerTimestamp;
    readonly clientTimestamp?: number;
  };
  readonly status: ServiceStatus;
}

const VALID_SERVICE_STATUSES = new Set<string>(['healthy', 'stale', 'unknown']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isServiceStatus(value: unknown): value is ServiceStatus {
  return typeof value === 'string' && VALID_SERVICE_STATUSES.has(value);
}

export function isServiceRegistrationResponse(
  value: unknown,
): value is ServiceRegistrationResponse {
  if (!isRecord(value)) return false;
  if (typeof value['id'] !== 'string' || typeof value['name'] !== 'string') return false;
  if (value['description'] !== undefined && typeof value['description'] !== 'string') return false;
  return isNonNegativeInt(value['createdAt']);
}

export function isServiceListResponse(value: unknown): value is ServiceListResponse {
  if (!isRecord(value) || !Array.isArray(value['services'])) return false;
  return value['services'].every(isServiceRegistrationResponse);
}

export function isServiceHeartbeatResponse(value: unknown): value is ServiceHeartbeatResponse {
  if (!isRecord(value)) return false;
  return (
    typeof value['serviceId'] === 'string' &&
    isNonNegativeInt(value['receivedAt']) &&
    isServiceStatus(value['status'])
  );
}

export function isServiceDetailResponse(value: unknown): value is ServiceDetailResponse {
  if (!isRecord(value)) return false;
  if (!isServiceRegistrationResponse(value['service'])) return false;
  if (!isServiceStatus(value['status'])) return false;
  const hb = value['latestHeartbeat'];
  if (hb !== undefined) {
    if (!isRecord(hb) || !isNonNegativeInt(hb['receivedAt'])) return false;
    if (hb['clientTimestamp'] !== undefined && !isNonNegativeInt(hb['clientTimestamp'])) {
      return false;
    }
  }
  return true;
}
