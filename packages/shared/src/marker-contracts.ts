/**
 * Wire contracts for deployment and configuration change markers.
 * Pure types and runtime validators only.
 */

import type { ServerTimestamp } from './time.js';

export type ChangeMarkerKind = 'deployment' | 'config';

export interface ChangeMarkerCreateRequest {
  readonly kind?: ChangeMarkerKind;
  readonly title: string;
  readonly version?: string;
  /** Epoch milliseconds when the change occurred; defaults to server time. */
  readonly timestamp?: number;
}

export interface ChangeMarkerResponse {
  readonly id: string;
  readonly serviceId: string;
  readonly kind: ChangeMarkerKind;
  readonly title: string;
  readonly version?: string;
  readonly timestamp: ServerTimestamp;
  readonly createdAt: ServerTimestamp;
}

export interface ChangeMarkerListResponse {
  readonly markers: readonly ChangeMarkerResponse[];
}

const VALID_KINDS = new Set<string>(['deployment', 'config']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isChangeMarkerResponse(value: unknown): value is ChangeMarkerResponse {
  if (!isRecord(value)) return false;
  const version = value['version'];
  return (
    typeof value['id'] === 'string' &&
    typeof value['serviceId'] === 'string' &&
    typeof value['kind'] === 'string' &&
    VALID_KINDS.has(value['kind']) &&
    typeof value['title'] === 'string' &&
    (version === undefined || typeof version === 'string') &&
    isNonNegativeInt(value['timestamp']) &&
    isNonNegativeInt(value['createdAt'])
  );
}

export function isChangeMarkerListResponse(value: unknown): value is ChangeMarkerListResponse {
  if (!isRecord(value) || !Array.isArray(value['markers'])) return false;
  return value['markers'].every(isChangeMarkerResponse);
}
