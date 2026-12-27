/**
 * Explicit wire schemas for PulseBoard real-time WebSocket messages
 * (pulseboard-architecture rule 3: WebSocket messages must use explicit schemas).
 *
 * Pure types and runtime validators only — no I/O or socket dependencies.
 */

import { isIncidentResponse, type IncidentResponse } from './incident-contracts.js';
import { isMeasurementResponse, type MeasurementResponse } from './measurement-contracts.js';
import {
  isServiceHeartbeatResponse,
  isServiceRegistrationResponse,
  SERVICE_ID_PATTERN_SOURCE,
  type ServiceHeartbeatResponse,
  type ServiceRegistrationResponse,
} from './service-contracts.js';
import type { ServerTimestamp } from './time.js';

const SERVICE_ID_REGEX = new RegExp(SERVICE_ID_PATTERN_SOURCE);

export type RealtimeErrorCode = 'INVALID_MESSAGE' | 'MESSAGE_TOO_LARGE';

export type ServerRealtimeMessage =
  | {
      readonly type: 'connected';
      readonly serverTime: ServerTimestamp;
    }
  | {
      readonly type: 'pong';
      readonly serverTime: ServerTimestamp;
    }
  | {
      readonly type: 'error';
      readonly code: RealtimeErrorCode;
      readonly message: string;
    }
  | {
      readonly type: 'service.registered';
      readonly serverTime: ServerTimestamp;
      readonly service: ServiceRegistrationResponse;
    }
  | {
      readonly type: 'service.heartbeat';
      readonly serverTime: ServerTimestamp;
      readonly heartbeat: ServiceHeartbeatResponse;
    }
  | {
      readonly type: 'measurement.created';
      readonly serverTime: ServerTimestamp;
      readonly measurement: MeasurementResponse;
    }
  | {
      readonly type: 'incident.opened';
      readonly serverTime: ServerTimestamp;
      readonly incident: IncidentResponse;
    }
  | {
      readonly type: 'incident.resolved';
      readonly serverTime: ServerTimestamp;
      readonly incident: IncidentResponse;
    };

export type RealtimeDomainEvent = Extract<
  ServerRealtimeMessage,
  | { readonly type: 'service.registered' }
  | { readonly type: 'service.heartbeat' }
  | { readonly type: 'measurement.created' }
  | { readonly type: 'incident.opened' }
  | { readonly type: 'incident.resolved' }
>;

export type ClientRealtimeMessage =
  | { readonly type: 'ping' }
  | {
      readonly type: 'subscribe';
      readonly serviceId?: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is ServerTimestamp {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isServerRealtimeMessage(value: unknown): value is ServerRealtimeMessage {
  if (!isRecord(value) || typeof value['type'] !== 'string') return false;

  switch (value['type']) {
    case 'connected':
    case 'pong':
      return isNonNegativeInt(value['serverTime']);
    case 'error':
      return (
        (value['code'] === 'INVALID_MESSAGE' || value['code'] === 'MESSAGE_TOO_LARGE') &&
        typeof value['message'] === 'string'
      );
    case 'service.registered':
      return (
        isNonNegativeInt(value['serverTime']) &&
        isServiceRegistrationResponse(value['service'])
      );
    case 'service.heartbeat':
      return (
        isNonNegativeInt(value['serverTime']) &&
        isServiceHeartbeatResponse(value['heartbeat'])
      );
    case 'measurement.created':
      return (
        isNonNegativeInt(value['serverTime']) &&
        isMeasurementResponse(value['measurement'])
      );
    case 'incident.opened':
    case 'incident.resolved':
      return (
        isNonNegativeInt(value['serverTime']) &&
        isIncidentResponse(value['incident'])
      );
    default:
      return false;
  }
}

export function isClientRealtimeMessage(value: unknown): value is ClientRealtimeMessage {
  if (!isRecord(value) || typeof value['type'] !== 'string') return false;

  const keys = Object.keys(value);
  if (value['type'] === 'ping') {
    return keys.length === 1;
  }

  if (value['type'] === 'subscribe') {
    if (keys.length === 1) return true;
    if (keys.length === 2 && value['serviceId'] !== undefined) {
      return typeof value['serviceId'] === 'string' && SERVICE_ID_REGEX.test(value['serviceId']);
    }
    return false;
  }

  return false;
}

export function parseServerRealtimeMessage(raw: string): ServerRealtimeMessage | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isServerRealtimeMessage(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseClientRealtimeMessage(raw: string): ClientRealtimeMessage | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isClientRealtimeMessage(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
