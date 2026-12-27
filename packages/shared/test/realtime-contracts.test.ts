import { describe, expect, it } from 'vitest';

import {
  isClientRealtimeMessage,
  isServerRealtimeMessage,
  parseClientRealtimeMessage,
  parseServerRealtimeMessage,
  toServerTimestamp,
} from '../src/index.js';

const TS = toServerTimestamp(1_700_000_000_000);
const VALID_SERVICE_ID = 'svc_0123456789abcdef1';

describe('realtime WebSocket message schemas', () => {
  it('validates server realtime messages', () => {
    expect(isServerRealtimeMessage({ type: 'connected', serverTime: TS })).toBe(true);
    expect(isServerRealtimeMessage({ type: 'pong', serverTime: TS })).toBe(true);
    expect(
      isServerRealtimeMessage({
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'Malformed frame',
      }),
    ).toBe(true);
    expect(
      isServerRealtimeMessage({
        type: 'service.registered',
        serverTime: TS,
        service: { id: VALID_SERVICE_ID, name: 'payment-api', createdAt: TS },
      }),
    ).toBe(true);
    expect(
      isServerRealtimeMessage({
        type: 'service.heartbeat',
        serverTime: TS,
        heartbeat: { serviceId: VALID_SERVICE_ID, receivedAt: TS, status: 'healthy' },
      }),
    ).toBe(true);
    expect(
      isServerRealtimeMessage({
        type: 'measurement.created',
        serverTime: TS,
        measurement: {
          id: 'msr_0123456789abcdef1',
          serviceId: VALID_SERVICE_ID,
          metric: 'latency_ms',
          value: 25.5,
          eventTimestamp: TS,
          receivedAt: TS,
        },
      }),
    ).toBe(true);
    expect(
      isServerRealtimeMessage({
        type: 'incident.opened',
        serverTime: TS,
        incident: {
          id: 'inc_0123456789abcdef1',
          serviceId: VALID_SERVICE_ID,
          incidentType: 'SERVICE_STALE',
          status: 'open',
          openedAt: TS,
          resolvedAt: null,
        },
      }),
    ).toBe(true);
    expect(
      isServerRealtimeMessage({
        type: 'incident.resolved',
        serverTime: TS,
        incident: {
          id: 'inc_0123456789abcdef1',
          serviceId: VALID_SERVICE_ID,
          incidentType: 'SERVICE_STALE',
          status: 'resolved',
          openedAt: TS,
          resolvedAt: TS + 5000,
        },
      }),
    ).toBe(true);
  });

  it('rejects malformed server realtime messages', () => {
    expect(isServerRealtimeMessage(null)).toBe(false);
    expect(isServerRealtimeMessage([])).toBe(false);
    expect(isServerRealtimeMessage({ type: 'unknown', serverTime: TS })).toBe(false);
    expect(isServerRealtimeMessage({ type: 'connected', serverTime: 'now' })).toBe(false);
    expect(parseServerRealtimeMessage('{not-json')).toBeNull();
    expect(parseServerRealtimeMessage(JSON.stringify({ type: 'nope' }))).toBeNull();
  });

  it('validates client realtime messages and rejects unknown fields or bad service IDs', () => {
    expect(isClientRealtimeMessage({ type: 'ping' })).toBe(true);
    expect(isClientRealtimeMessage({ type: 'subscribe' })).toBe(true);
    expect(isClientRealtimeMessage({ type: 'subscribe', serviceId: VALID_SERVICE_ID })).toBe(true);

    expect(isClientRealtimeMessage({ type: 'ping', extra: true })).toBe(false);
    expect(isClientRealtimeMessage({ type: 'subscribe', serviceId: 'bad-id' })).toBe(false);
    expect(isClientRealtimeMessage({ type: 'subscribe', extra: 1 })).toBe(false);
    expect(isClientRealtimeMessage({ type: 'admin.override' })).toBe(false);
    expect(parseClientRealtimeMessage('not-json')).toBeNull();
    expect(
      parseClientRealtimeMessage(JSON.stringify({ type: 'subscribe', serviceId: VALID_SERVICE_ID })),
    ).toEqual({ type: 'subscribe', serviceId: VALID_SERVICE_ID });
  });
});
