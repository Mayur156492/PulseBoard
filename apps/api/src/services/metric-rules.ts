import {
  isMetricRuleOperator,
  toServerTimestamp,
  type BreachedRuleEvidence,
  type IncidentEvidence,
  type MetricAggregate,
  type MetricRuleCreateRequest,
  type MetricRuleListResponse,
  type MetricRuleOperator,
  type MetricRuleResponse,
} from '@pulseboard/shared';

import { AppError } from '../errors.js';
import type { Database } from '../ports.js';
import type { RealtimeEventHub } from '../realtime/event-hub.js';
import { generateServiceId } from './id-generation.js';
import { createIncidentId } from './incident-id-generator.js';
import {
  createIncident,
  findOpenIncidentByServiceId,
  updateIncident,
} from './incident-service-horizon.js';
import {
  getServiceMetricSummary,
  MAX_SUMMARY_WINDOW_MS,
  MIN_SUMMARY_WINDOW_MS,
} from './metric-aggregation.js';

export interface MetricRuleRow {
  readonly id: string;
  readonly service_id: string;
  readonly metric: string;
  readonly operator: MetricRuleOperator;
  readonly threshold: number;
  readonly window_ms: number;
  readonly min_samples: number;
  readonly created_at: number;
}

export type ThresholdEvaluation = 'insufficient' | 'breached' | 'normal';

function mapRow(row: MetricRuleRow): MetricRuleResponse {
  return {
    id: row.id,
    serviceId: row.service_id,
    metric: row.metric,
    operator: row.operator,
    threshold: row.threshold,
    windowMs: row.window_ms,
    minSamples: row.min_samples,
    createdAt: toServerTimestamp(row.created_at),
  };
}

/**
 * Pure deterministic threshold check against an aggregated window.
 */
export function evaluateRuleThreshold(
  rule: Pick<MetricRuleResponse, 'operator' | 'threshold' | 'minSamples'>,
  aggregate: MetricAggregate | null,
): ThresholdEvaluation {
  if (aggregate === null || aggregate.count < rule.minSamples) {
    return 'insufficient';
  }

  const value = aggregate.avg;
  switch (rule.operator) {
    case 'gt':
      return value > rule.threshold ? 'breached' : 'normal';
    case 'gte':
      return value >= rule.threshold ? 'breached' : 'normal';
    case 'lt':
      return value < rule.threshold ? 'breached' : 'normal';
    case 'lte':
      return value <= rule.threshold ? 'breached' : 'normal';
  }
}

export async function upsertMetricRule(
  database: Database,
  serviceId: string,
  request: MetricRuleCreateRequest,
  nowMs: number,
): Promise<MetricRuleResponse> {
  const metric = request.metric.trim();
  if (metric.length === 0 || metric.length > 128) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'metric must be between 1 and 128 characters',
      details: [{ path: 'body.metric', message: 'invalid length' }],
    });
  }

  if (!isMetricRuleOperator(request.operator)) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'operator must be one of gt, gte, lt, lte',
      details: [{ path: 'body.operator', message: 'invalid operator' }],
    });
  }

  if (typeof request.threshold !== 'number' || !Number.isFinite(request.threshold)) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'threshold must be a finite number',
      details: [{ path: 'body.threshold', message: 'must be finite' }],
    });
  }

  if (
    !Number.isInteger(request.windowMs) ||
    request.windowMs < MIN_SUMMARY_WINDOW_MS ||
    request.windowMs > MAX_SUMMARY_WINDOW_MS
  ) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: `windowMs must be an integer between ${String(MIN_SUMMARY_WINDOW_MS)} and ${String(MAX_SUMMARY_WINDOW_MS)}`,
      details: [{ path: 'body.windowMs', message: 'out of range' }],
    });
  }

  const minSamples = request.minSamples ?? 1;
  if (!Number.isInteger(minSamples) || minSamples < 1 || minSamples > 10_000) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'minSamples must be an integer between 1 and 10000',
      details: [{ path: 'body.minSamples', message: 'out of range' }],
    });
  }

  const existing = await database.query<MetricRuleRow>(
    `SELECT id, service_id, metric, operator, threshold, window_ms, min_samples, created_at
       FROM metric_rules
      WHERE service_id = ? AND metric = ?`,
    [serviceId, metric],
  );

  if (existing[0] !== undefined) {
    const id = existing[0].id;
    await database.execute(
      `UPDATE metric_rules
          SET operator = ?, threshold = ?, window_ms = ?, min_samples = ?
        WHERE id = ?`,
      [request.operator, request.threshold, request.windowMs, minSamples, id],
    );
    return {
      id,
      serviceId,
      metric,
      operator: request.operator,
      threshold: request.threshold,
      windowMs: request.windowMs,
      minSamples,
      createdAt: toServerTimestamp(existing[0].created_at),
    };
  }

  const id = generateServiceId();
  const createdAt = Math.max(0, Math.trunc(nowMs));
  await database.execute(
    `INSERT INTO metric_rules (id, service_id, metric, operator, threshold, window_ms, min_samples, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, serviceId, metric, request.operator, request.threshold, request.windowMs, minSamples, createdAt],
  );

  return {
    id,
    serviceId,
    metric,
    operator: request.operator,
    threshold: request.threshold,
    windowMs: request.windowMs,
    minSamples,
    createdAt: toServerTimestamp(createdAt),
  };
}

export async function listMetricRules(
  database: Database,
  serviceId: string,
): Promise<MetricRuleListResponse> {
  const rows = await database.query<MetricRuleRow>(
    `SELECT id, service_id, metric, operator, threshold, window_ms, min_samples, created_at
       FROM metric_rules
      WHERE service_id = ?
      ORDER BY metric ASC, id COLLATE BINARY ASC`,
    [serviceId],
  );
  return { rules: rows.map(mapRow) };
}

export async function deleteMetricRule(
  database: Database,
  serviceId: string,
  ruleId: string,
): Promise<boolean> {
  const existing = await database.query<{ id: string }>(
    `SELECT id FROM metric_rules WHERE id = ? AND service_id = ?`,
    [ruleId, serviceId],
  );
  if (existing.length === 0) return false;
  await database.execute(`DELETE FROM metric_rules WHERE id = ? AND service_id = ?`, [
    ruleId,
    serviceId,
  ]);
  return true;
}

/**
 * Evaluates all deterministic metric threshold rules for a service and
 * opens/resolves a `METRIC_THRESHOLD` incident as needed.
 */
export async function evaluateServiceMetricRules(
  database: Database,
  serviceId: string,
  nowMs: number,
  eventHub?: RealtimeEventHub,
): Promise<void> {
  const { rules } = await listMetricRules(database, serviceId);
  if (rules.length === 0) return;

  const breachedRules: BreachedRuleEvidence[] = [];
  let anyNormal = false;

  for (const rule of rules) {
    const summary = await getServiceMetricSummary(database, serviceId, nowMs, {
      windowMs: rule.windowMs,
      metric: rule.metric,
    });
    const aggregate = summary.metrics[0] ?? null;
    const verdict = evaluateRuleThreshold(rule, aggregate);
    if (verdict === 'breached' && aggregate !== null) {
      breachedRules.push({
        ruleId: rule.id,
        metric: rule.metric,
        operator: rule.operator,
        threshold: rule.threshold,
        observedAvg: aggregate.avg,
        sampleCount: aggregate.count,
        windowMs: rule.windowMs,
      });
    } else if (verdict === 'normal') {
      anyNormal = true;
    }
  }

  const anyBreached = breachedRules.length > 0;
  const openIncident = await findOpenIncidentByServiceId(
    database,
    serviceId,
    'METRIC_THRESHOLD',
  );

  if (anyBreached && openIncident === null) {
    const incidentId = await createIncidentId(database, serviceId);
    const openedAt = Math.max(0, Math.trunc(nowMs));
    const initiating = breachedRules[0]!;
    const evidence: IncidentEvidence = {
      initiatingRuleId: initiating.ruleId,
      initiatingMetric: initiating.metric,
      breachedRules,
    };
    await createIncident(database, {
      id: incidentId,
      incidentType: 'METRIC_THRESHOLD',
      serviceId,
      status: 'open',
      openedAt,
      evidence,
    });
    eventHub?.publish({
      type: 'incident.opened',
      serverTime: toServerTimestamp(openedAt),
      incident: {
        id: incidentId,
        serviceId,
        incidentType: 'METRIC_THRESHOLD',
        status: 'open',
        openedAt,
        resolvedAt: null,
        evidence,
      },
    });
    return;
  }

  if (!anyBreached && anyNormal && openIncident !== null) {
    const resolvedAt = Math.max(0, Math.trunc(nowMs));
    await updateIncident(database, openIncident.id, {
      status: 'resolved',
      resolvedAt,
    });
    eventHub?.publish({
      type: 'incident.resolved',
      serverTime: toServerTimestamp(resolvedAt),
      incident: {
        id: openIncident.id,
        serviceId: openIncident.service_id,
        incidentType: 'METRIC_THRESHOLD',
        status: 'resolved',
        openedAt: openIncident.opened_at,
        resolvedAt,
      },
    });
  }
}
