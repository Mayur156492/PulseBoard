/**
 * Wire contracts for service maintenance windows and notification muting.
 * Pure types and runtime validators only.
 */

import type { ServerTimestamp } from './time.js';

export interface ServiceMuteCreateRequest {
  /** Epoch milliseconds until which notifications for this service are suppressed. */
  readonly mutedUntil: number;
  /** Optional operator note explaining the maintenance window. */
  readonly reason?: string;
}

export interface ServiceMuteRecord {
  readonly id: string;
  readonly serviceId: string;
  readonly mutedUntil: ServerTimestamp;
  readonly reason?: string;
  readonly createdAt: ServerTimestamp;
  readonly endedAt: ServerTimestamp | null;
}

export interface ServiceMuteResponse {
  readonly mute: ServiceMuteRecord | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isServiceMuteRecord(value: unknown): value is ServiceMuteRecord {
  if (!isRecord(value)) return false;
  const reason = value['reason'];
  const endedAt = value['endedAt'];
  return (
    typeof value['id'] === 'string' &&
    typeof value['serviceId'] === 'string' &&
    isNonNegativeInt(value['mutedUntil']) &&
    (reason === undefined || typeof reason === 'string') &&
    isNonNegativeInt(value['createdAt']) &&
    (endedAt === null || isNonNegativeInt(endedAt))
  );
}

export function isServiceMuteResponse(value: unknown): value is ServiceMuteResponse {
  if (!isRecord(value)) return false;
  const mute = value['mute'];
  return mute === null || isServiceMuteRecord(mute);
}
