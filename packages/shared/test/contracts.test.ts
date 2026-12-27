import { describe, expect, it } from 'vitest';

import {
  isDependencyGraphNode,
  isDependencyGraphResponse,
  isIncidentListResponse,
  isIncidentResponse,
  isMeasurementListResponse,
  isMeasurementResponse,
  isMetricAggregate,
  isMetricRuleListResponse,
  isMetricRuleResponse,
  isMetricSummaryResponse,
  isServiceDependencyEdge,
  isServiceDetailResponse,
  isServiceHeartbeatResponse,
  isServiceImpactResponse,
  isServiceListResponse,
  isServiceRegistrationResponse,
  toServerTimestamp,
} from '../src/index.js';

const TS = toServerTimestamp(1_700_000_000_000);

describe('shared wire contract guards', () => {
  const validService = {
    id: 'svc_0123456789abcdef1',
    name: 'payment-api',
    description: 'Handles payments',
    createdAt: TS,
  };

  it('validates service registration and list responses', () => {
    expect(isServiceRegistrationResponse(validService)).toBe(true);
    expect(isServiceRegistrationResponse({ ...validService, description: undefined })).toBe(true);
    expect(isServiceRegistrationResponse({ ...validService, createdAt: -1 })).toBe(false);
    expect(isServiceRegistrationResponse({ ...validService, name: 42 })).toBe(false);

    expect(isServiceListResponse({ services: [validService] })).toBe(true);
    expect(isServiceListResponse({ services: [] })).toBe(true);
    expect(isServiceListResponse({ services: 'bad' })).toBe(false);
  });

  it('validates heartbeat and service detail responses', () => {
    expect(
      isServiceHeartbeatResponse({
        serviceId: validService.id,
        receivedAt: TS,
        status: 'healthy',
      }),
    ).toBe(true);
    expect(
      isServiceHeartbeatResponse({
        serviceId: validService.id,
        receivedAt: TS,
        status: 'down',
      }),
    ).toBe(false);

    expect(
      isServiceDetailResponse({
        service: validService,
        status: 'stale',
        latestHeartbeat: { receivedAt: TS, clientTimestamp: 1_700_000_000_000 },
      }),
    ).toBe(true);
    expect(
      isServiceDetailResponse({
        service: validService,
        status: 'unknown',
      }),
    ).toBe(true);
    expect(
      isServiceDetailResponse({
        service: validService,
        status: 'healthy',
        latestHeartbeat: { receivedAt: 'not-a-number' },
      }),
    ).toBe(false);
  });

  it('validates measurement responses and list envelopes', () => {
    const validMeasurement = {
      id: 'msr_0123456789abcdef1',
      serviceId: validService.id,
      metric: 'latency_ms',
      value: 42.5,
      eventTimestamp: TS,
      receivedAt: TS,
    };

    expect(isMeasurementResponse(validMeasurement)).toBe(true);
    expect(isMeasurementResponse({ ...validMeasurement, value: Number.NaN })).toBe(false);
    expect(isMeasurementResponse({ ...validMeasurement, value: Number.POSITIVE_INFINITY })).toBe(
      false,
    );

    expect(
      isMeasurementListResponse({ measurements: [validMeasurement], nextCursor: 'cursor-1' }),
    ).toBe(true);
    expect(isMeasurementListResponse({ measurements: [validMeasurement] })).toBe(true);
    expect(isMeasurementListResponse({ measurements: [validMeasurement], nextCursor: 123 })).toBe(
      false,
    );
  });

  it('validates incident responses and list envelopes', () => {
    const openIncident = {
      id: 'inc_0123456789abcdef1',
      serviceId: validService.id,
      incidentType: 'SERVICE_STALE',
      status: 'open',
      openedAt: 1_700_000_000_000,
      resolvedAt: null,
    };
    const resolvedIncident = {
      ...openIncident,
      status: 'resolved',
      resolvedAt: 1_700_000_060_000,
    };

    expect(isIncidentResponse(openIncident)).toBe(true);
    expect(isIncidentResponse(resolvedIncident)).toBe(true);
    expect(isIncidentResponse({ ...openIncident, incidentType: 'OTHER' })).toBe(false);
    expect(isIncidentResponse({ ...openIncident, resolvedAt: 'bad' })).toBe(false);

    expect(
      isIncidentListResponse({ incidents: [openIncident, resolvedIncident], nextCursor: 'cur-2' }),
    ).toBe(true);
    expect(isIncidentListResponse({ incidents: 'nope' })).toBe(false);
    expect(
      isIncidentResponse({ ...openIncident, incidentType: 'METRIC_THRESHOLD' }),
    ).toBe(true);
  });

  it('validates metric summary and threshold rule responses', () => {
    const agg = {
      metric: 'latency_ms',
      count: 5,
      min: 10,
      max: 90,
      avg: 45,
      p95: 90,
      latestValue: 50,
      latestEventTimestamp: TS,
    };
    expect(isMetricAggregate(agg)).toBe(true);
    expect(isMetricAggregate({ ...agg, count: 0 })).toBe(false);

    expect(
      isMetricSummaryResponse({
        serviceId: validService.id,
        windowMs: 300_000,
        from: TS,
        to: TS,
        metrics: [agg],
      }),
    ).toBe(true);

    const rule = {
      id: 'rul_0123456789abcdef1',
      serviceId: validService.id,
      metric: 'latency_ms',
      operator: 'gt',
      threshold: 250,
      windowMs: 300_000,
      minSamples: 2,
      createdAt: TS,
    };
    expect(isMetricRuleResponse(rule)).toBe(true);
    expect(isMetricRuleResponse({ ...rule, operator: 'neq' })).toBe(false);
    expect(isMetricRuleListResponse({ rules: [rule] })).toBe(true);
  });

  it('validates dependency graph and service impact responses', () => {
    const node = {
      id: validService.id,
      name: 'payment-api',
      status: 'stale',
      openIncidentCount: 1,
    };
    const edge = {
      serviceId: validService.id,
      dependsOnServiceId: 'svc_fedcba98765432101',
      createdAt: TS,
    };

    expect(isDependencyGraphNode(node)).toBe(true);
    expect(isServiceDependencyEdge(edge)).toBe(true);
    expect(isDependencyGraphResponse({ nodes: [node], edges: [edge] })).toBe(true);
    expect(
      isServiceImpactResponse({
        serviceId: validService.id,
        upstream: [node],
        downstream: [],
        affectedUpstream: [node],
      }),
    ).toBe(true);
  });
});
