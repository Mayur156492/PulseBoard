import {
  toServerTimestamp,
  type MetricAggregate,
  type MetricSummaryResponse,
} from '@pulseboard/shared';

import { AppError } from '../errors.js';
import type { Database } from '../ports.js';

export const DEFAULT_SUMMARY_WINDOW_MS = 300_000; // 5 minutes
export const MIN_SUMMARY_WINDOW_MS = 1_000; // 1 second
export const MAX_SUMMARY_WINDOW_MS = 86_400_000; // 24 hours

export interface MetricSample {
  readonly id: string;
  readonly value: number;
  readonly eventTimestamp: number;
  readonly receivedAt: number;
}

interface MeasurementSampleRow {
  readonly id: string;
  readonly metric: string;
  readonly value: number;
  readonly event_timestamp: number;
  readonly received_at: number;
}

function roundStat(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Pure, deterministic metric aggregation over a set of finite samples.
 *
 * - `p95` uses the nearest-rank method: `sorted[Math.ceil(0.95 * n) - 1]`.
 * - `latestValue` / `latestEventTimestamp` are determined by total ordering on
 *   `(eventTimestamp ASC, receivedAt ASC, id BINARY ASC)` so tied timestamps
 *   always pick the same sample.
 */
export function computeMetricAggregate(
  metric: string,
  samples: readonly MetricSample[],
): MetricAggregate | null {
  const finite = samples.filter((s) => Number.isFinite(s.value));
  if (finite.length === 0) return null;

  const sortedValues = finite.map((s) => s.value).sort((a, b) => a - b);
  const count = sortedValues.length;
  const min = sortedValues[0]!;
  const max = sortedValues[count - 1]!;
  const sum = sortedValues.reduce((acc, v) => acc + v, 0);
  const avg = roundStat(sum / count);
  const p95Index = Math.max(0, Math.min(count - 1, Math.ceil(0.95 * count) - 1));
  const p95 = sortedValues[p95Index]!;

  // Deterministic latest sample by (eventTimestamp, receivedAt, id).
  let latest = finite[0]!;
  for (let i = 1; i < finite.length; i += 1) {
    const candidate = finite[i]!;
    if (
      candidate.eventTimestamp > latest.eventTimestamp ||
      (candidate.eventTimestamp === latest.eventTimestamp &&
        (candidate.receivedAt > latest.receivedAt ||
          (candidate.receivedAt === latest.receivedAt && candidate.id > latest.id)))
    ) {
      latest = candidate;
    }
  }

  return {
    metric,
    count,
    min,
    max,
    avg,
    p95,
    latestValue: latest.value,
    latestEventTimestamp: toServerTimestamp(latest.eventTimestamp),
  };
}

export function normalizeWindowMs(raw: unknown): number {
  if (raw === undefined || raw === '') {
    return DEFAULT_SUMMARY_WINDOW_MS;
  }
  const parsed = typeof raw === 'string' ? Number(raw) : raw;
  if (
    typeof parsed !== 'number' ||
    !Number.isInteger(parsed) ||
    parsed < MIN_SUMMARY_WINDOW_MS ||
    parsed > MAX_SUMMARY_WINDOW_MS
  ) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: `windowMs must be an integer between ${String(MIN_SUMMARY_WINDOW_MS)} and ${String(MAX_SUMMARY_WINDOW_MS)}`,
      details: [{ path: 'windowMs', message: 'out of allowed range' }],
    });
  }
  return parsed;
}

export async function getServiceMetricSummary(
  database: Database,
  serviceId: string,
  nowMs: number,
  options: { readonly windowMs?: number; readonly metric?: string } = {},
): Promise<MetricSummaryResponse> {
  const windowMs = options.windowMs ?? DEFAULT_SUMMARY_WINDOW_MS;
  const to = Math.max(0, Math.trunc(nowMs));
  const from = Math.max(0, to - windowMs);

  let sql = `
    SELECT id, metric, value, event_timestamp, received_at
      FROM measurements
     WHERE service_id = ?
       AND event_timestamp >= ?
       AND event_timestamp <= ?`;
  const params: unknown[] = [serviceId, from, to];

  if (options.metric !== undefined && options.metric.trim().length > 0) {
    sql += ` AND metric = ?`;
    params.push(options.metric.trim());
  }

  sql += ` ORDER BY metric ASC, event_timestamp ASC, received_at ASC, id COLLATE BINARY ASC`;

  const rows = await database.query<MeasurementSampleRow>(sql, params);

  const grouped = new Map<string, MetricSample[]>();
  for (const row of rows) {
    let list = grouped.get(row.metric);
    if (list === undefined) {
      list = [];
      grouped.set(row.metric, list);
    }
    list.push({
      id: row.id,
      value: row.value,
      eventTimestamp: row.event_timestamp,
      receivedAt: row.received_at,
    });
  }

  const metrics: MetricAggregate[] = [];
  for (const [metricName, samples] of grouped.entries()) {
    const agg = computeMetricAggregate(metricName, samples);
    if (agg !== null) {
      metrics.push(agg);
    }
  }

  return {
    serviceId,
    windowMs,
    from: toServerTimestamp(from),
    to: toServerTimestamp(to),
    metrics,
  };
}
