/** Contracts for measurement ingestion and listing. */

import type { ServerTimestamp } from './time.js';

export interface MeasurementCreateRequest {
  readonly metric: string;
  readonly value: number;
  readonly timestamp?: number;
}

export interface MeasurementResponse {
  readonly id: string;
  readonly serviceId: string;
  readonly metric: string;
  readonly value: number;
  readonly eventTimestamp: ServerTimestamp;
  readonly receivedAt: ServerTimestamp;
}

export interface MeasurementListQuery {
  readonly metric?: string;
  readonly from?: number;
  readonly to?: number;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface MeasurementListResponse {
  readonly measurements: readonly MeasurementResponse[];
  readonly nextCursor?: string;
}

/** Runtime shape of a decoded pagination cursor. */

export interface MeasurementCursor {
  readonly eventTimestamp: number;
  readonly receivedAt: number;
  readonly id: string;
  readonly fingerprint: {
    readonly serviceId: string;
    readonly metric: string | null;
    readonly from: number | null;
    readonly to: number | null;
    readonly limit: number;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isMeasurementResponse(value: unknown): value is MeasurementResponse {
  if (!isRecord(value)) return false;
  return (
    typeof value['id'] === 'string' &&
    typeof value['serviceId'] === 'string' &&
    typeof value['metric'] === 'string' &&
    typeof value['value'] === 'number' &&
    Number.isFinite(value['value']) &&
    isNonNegativeInt(value['eventTimestamp']) &&
    isNonNegativeInt(value['receivedAt'])
  );
}

export function isMeasurementListResponse(value: unknown): value is MeasurementListResponse {
  if (!isRecord(value) || !Array.isArray(value['measurements'])) return false;
  if (value['nextCursor'] !== undefined && typeof value['nextCursor'] !== 'string') return false;
  return value['measurements'].every(isMeasurementResponse);
}
