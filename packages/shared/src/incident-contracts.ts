/**
 * Contracts for incident listing and inspection.
 *
 * These types are shared across the API and any future clients of the PulseBoard
 * schema. They do not own persistence or HTTP details.
 */

import { isMetricRuleOperator, type MetricRuleOperator } from './metric-contracts.js';

/** Lifecycle status of an incident. */
export type IncidentStatus = 'open' | 'resolved';

/**
 * Incident categories supported by PulseBoard.
 *
 * - `SERVICE_STALE`: a service stopped sending heartbeats for longer than the stale threshold.
 * - `METRIC_THRESHOLD`: a service's aggregated metric breached a configured threshold rule.
 */
export type IncidentType = 'SERVICE_STALE' | 'METRIC_THRESHOLD';

/**
 * Snapshot of a single metric threshold rule that breached when opening a
 * `METRIC_THRESHOLD` incident.
 */
export interface BreachedRuleEvidence {
  readonly ruleId: string;
  readonly metric: string;
  readonly operator: MetricRuleOperator;
  readonly threshold: number;
  readonly observedAvg: number;
  readonly sampleCount: number;
  readonly windowMs: number;
}

/**
 * Persisted evidence for a `METRIC_THRESHOLD` incident.
 *
 * When multiple rules breach during the same evaluation, `breachedRules`
 * preserves every breached rule in deterministic order (`metric ASC, ruleId ASC`),
 * and `initiatingRuleId` / `initiatingMetric` identify the primary rule for
 * incident-to-chart navigation.
 */
export interface IncidentEvidence {
  readonly initiatingRuleId: string;
  readonly initiatingMetric: string;
  readonly breachedRules: readonly BreachedRuleEvidence[];
}

/**
 * Public incident representation.
 *
 * `resolvedAt` is null while the incident is open and holds the resolution
 * timestamp once resolved. `evidence` is present on newly opened
 * `METRIC_THRESHOLD` incidents and omitted on `SERVICE_STALE` or legacy rows.
 */
export interface IncidentResponse {
  readonly id: string;
  readonly serviceId: string;
  readonly incidentType: IncidentType;
  readonly status: IncidentStatus;
  readonly openedAt: number;
  readonly resolvedAt: number | null;
  readonly evidence?: IncidentEvidence;
}

export interface ResolvedIncidentResponse {
  readonly id: string;
  readonly serviceId: string;
  readonly incidentType: IncidentType;
  readonly status: IncidentStatus;
  readonly openedAt: number;
  readonly resolvedAt: number;
}

export function isResolvedIncident(
  incident: IncidentResponse,
): incident is ResolvedIncidentResponse {
  return incident.resolvedAt !== null;
}

/** Query parameters accepted by the incident listing endpoint. */
export interface IncidentListQuery {
  readonly limit?: number;
  readonly cursor?: string;
  readonly serviceId?: string;
  readonly status?: IncidentStatus;
}

/** Response body of the incident listing endpoint. */
export interface IncidentListResponse {
  readonly incidents: readonly IncidentResponse[];
  readonly nextCursor?: string;
}

/**
 * Runtime shape of a decoded incident pagination cursor.
 *
 * The fingerprint records the filters the page was produced with, so a cursor
 * can only be replayed against an identical query.
 */
export interface IncidentCursor {
  readonly id: string;
  readonly openedAt: number;
  readonly fingerprint: {
    readonly serviceId: string | null;
    readonly status: IncidentStatus | null;
    readonly limit: number;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isBreachedRuleEvidence(value: unknown): value is BreachedRuleEvidence {
  if (!isRecord(value)) return false;
  return (
    typeof value['ruleId'] === 'string' &&
    typeof value['metric'] === 'string' &&
    isMetricRuleOperator(value['operator']) &&
    typeof value['threshold'] === 'number' &&
    Number.isFinite(value['threshold']) &&
    typeof value['observedAvg'] === 'number' &&
    Number.isFinite(value['observedAvg']) &&
    isNonNegativeInt(value['sampleCount']) &&
    isNonNegativeInt(value['windowMs'])
  );
}

export function isIncidentEvidence(value: unknown): value is IncidentEvidence {
  if (!isRecord(value)) return false;
  return (
    typeof value['initiatingRuleId'] === 'string' &&
    typeof value['initiatingMetric'] === 'string' &&
    Array.isArray(value['breachedRules']) &&
    value['breachedRules'].every(isBreachedRuleEvidence)
  );
}

export function isIncidentResponse(value: unknown): value is IncidentResponse {
  if (!isRecord(value)) return false;
  if (typeof value['id'] !== 'string' || typeof value['serviceId'] !== 'string') return false;
  if (value['incidentType'] !== 'SERVICE_STALE' && value['incidentType'] !== 'METRIC_THRESHOLD') {
    return false;
  }
  if (value['status'] !== 'open' && value['status'] !== 'resolved') return false;
  if (!isNonNegativeInt(value['openedAt'])) return false;
  const resolvedAt = value['resolvedAt'];
  if (resolvedAt !== null && !isNonNegativeInt(resolvedAt)) return false;
  const evidence = value['evidence'];
  if (evidence !== undefined && !isIncidentEvidence(evidence)) return false;
  return true;
}

export function isIncidentListResponse(value: unknown): value is IncidentListResponse {
  if (!isRecord(value) || !Array.isArray(value['incidents'])) return false;
  if (value['nextCursor'] !== undefined && typeof value['nextCursor'] !== 'string') return false;
  return value['incidents'].every(isIncidentResponse);
}
