/**
 * Wire contracts for metric aggregation rollups and deterministic threshold rules
 * (Milestone 7). Pure types and runtime validators only.
 */

import type { ServerTimestamp } from './time.js';

export type MetricRuleOperator = 'gt' | 'gte' | 'lt' | 'lte';

export interface MetricAggregate {
  readonly metric: string;
  readonly count: number;
  readonly min: number;
  readonly max: number;
  readonly avg: number;
  readonly p95: number;
  readonly latestValue: number;
  readonly latestEventTimestamp: ServerTimestamp;
}

export interface MetricSummaryResponse {
  readonly serviceId: string;
  readonly windowMs: number;
  readonly from: ServerTimestamp;
  readonly to: ServerTimestamp;
  readonly metrics: readonly MetricAggregate[];
}

export interface MetricRuleCreateRequest {
  readonly metric: string;
  readonly operator: MetricRuleOperator;
  readonly threshold: number;
  readonly windowMs: number;
  readonly minSamples?: number;
}

export interface MetricRuleResponse {
  readonly id: string;
  readonly serviceId: string;
  readonly metric: string;
  readonly operator: MetricRuleOperator;
  readonly threshold: number;
  readonly windowMs: number;
  readonly minSamples: number;
  readonly createdAt: ServerTimestamp;
}

export interface MetricRuleListResponse {
  readonly rules: readonly MetricRuleResponse[];
}

const VALID_OPERATORS = new Set<string>(['gt', 'gte', 'lt', 'lte']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isMetricRuleOperator(value: unknown): value is MetricRuleOperator {
  return typeof value === 'string' && VALID_OPERATORS.has(value);
}

export function isMetricAggregate(value: unknown): value is MetricAggregate {
  if (!isRecord(value)) return false;
  return (
    typeof value['metric'] === 'string' &&
    typeof value['count'] === 'number' &&
    Number.isSafeInteger(value['count']) &&
    value['count'] >= 1 &&
    isFiniteNumber(value['min']) &&
    isFiniteNumber(value['max']) &&
    isFiniteNumber(value['avg']) &&
    isFiniteNumber(value['p95']) &&
    isFiniteNumber(value['latestValue']) &&
    isNonNegativeInt(value['latestEventTimestamp'])
  );
}

export function isMetricSummaryResponse(value: unknown): value is MetricSummaryResponse {
  if (!isRecord(value)) return false;
  return (
    typeof value['serviceId'] === 'string' &&
    typeof value['windowMs'] === 'number' &&
    Number.isSafeInteger(value['windowMs']) &&
    value['windowMs'] > 0 &&
    isNonNegativeInt(value['from']) &&
    isNonNegativeInt(value['to']) &&
    Array.isArray(value['metrics']) &&
    value['metrics'].every(isMetricAggregate)
  );
}

export function isMetricRuleResponse(value: unknown): value is MetricRuleResponse {
  if (!isRecord(value)) return false;
  return (
    typeof value['id'] === 'string' &&
    typeof value['serviceId'] === 'string' &&
    typeof value['metric'] === 'string' &&
    isMetricRuleOperator(value['operator']) &&
    isFiniteNumber(value['threshold']) &&
    typeof value['windowMs'] === 'number' &&
    Number.isSafeInteger(value['windowMs']) &&
    value['windowMs'] > 0 &&
    typeof value['minSamples'] === 'number' &&
    Number.isSafeInteger(value['minSamples']) &&
    value['minSamples'] >= 1 &&
    isNonNegativeInt(value['createdAt'])
  );
}

export function isMetricRuleListResponse(value: unknown): value is MetricRuleListResponse {
  if (!isRecord(value) || !Array.isArray(value['rules'])) return false;
  return value['rules'].every(isMetricRuleResponse);
}
