import { randomUUID } from 'node:crypto';

import {
  toServerTimestamp,
  type ServiceMuteRecord,
  type ServiceMuteResponse,
} from '@pulseboard/shared';

import { AppError } from '../errors.js';
import type { Database } from '../ports.js';
import { findServiceById } from './service-repository.js';

const MAX_MUTE_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_REASON_LENGTH = 200;

interface MuteRow {
  readonly id: string;
  readonly service_id: string;
  readonly muted_until: number;
  readonly reason: string | null;
  readonly created_at: number;
  readonly ended_at: number | null;
}

function mapMuteRow(row: MuteRow): ServiceMuteRecord {
  return {
    id: row.id,
    serviceId: row.service_id,
    mutedUntil: toServerTimestamp(row.muted_until),
    ...(row.reason !== null ? { reason: row.reason } : {}),
    createdAt: toServerTimestamp(row.created_at),
    endedAt: row.ended_at !== null ? toServerTimestamp(row.ended_at) : null,
  };
}

export async function getActiveServiceMute(
  database: Database,
  serviceId: string,
  nowMs: number,
): Promise<ServiceMuteRecord | null> {
  const rows = await database.query<MuteRow>(
    `SELECT id, service_id, muted_until, reason, created_at, ended_at
       FROM service_mutes
      WHERE service_id = ?
        AND ended_at IS NULL
        AND muted_until > ?
      ORDER BY created_at DESC
      LIMIT 1`,
    [serviceId, nowMs],
  );
  const row = rows[0];
  return row !== undefined ? mapMuteRow(row) : null;
}

export async function isServiceMuted(
  database: Database,
  serviceId: string,
  nowMs: number,
): Promise<boolean> {
  const mute = await getActiveServiceMute(database, serviceId, nowMs);
  return mute !== null;
}

export async function readServiceMuteResponse(
  database: Database,
  serviceId: string,
  nowMs: number,
): Promise<ServiceMuteResponse> {
  const service = await findServiceById(database, serviceId);
  if (service === undefined) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Service ${serviceId} was not found`,
    });
  }
  const mute = await getActiveServiceMute(database, serviceId, nowMs);
  return { mute };
}

export async function createServiceMute(
  database: Database,
  serviceId: string,
  body: unknown,
  nowMs: number,
): Promise<ServiceMuteResponse> {
  const service = await findServiceById(database, serviceId);
  if (service === undefined) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Service ${serviceId} was not found`,
    });
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'Request body must be a JSON object',
    });
  }

  const record = body as Record<string, unknown>;
  const mutedUntil = record['mutedUntil'];
  if (typeof mutedUntil !== 'number' || !Number.isSafeInteger(mutedUntil)) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'mutedUntil must be an epoch timestamp in milliseconds',
      details: [{ path: 'body.mutedUntil', message: 'must be a safe integer' }],
    });
  }
  if (mutedUntil <= nowMs) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'mutedUntil must be in the future',
      details: [{ path: 'body.mutedUntil', message: 'must be greater than current time' }],
    });
  }
  if (mutedUntil - nowMs > MAX_MUTE_DURATION_MS) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'Maintenance mute cannot exceed 30 days',
      details: [{ path: 'body.mutedUntil', message: 'exceeds maximum duration' }],
    });
  }

  const rawReason = record['reason'];
  let reason: string | null = null;
  if (rawReason !== undefined && rawReason !== null) {
    if (typeof rawReason !== 'string') {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'reason must be a string',
        details: [{ path: 'body.reason', message: 'expected string' }],
      });
    }
    const trimmed = rawReason.trim();
    if (trimmed.length > MAX_REASON_LENGTH) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: `reason must be at most ${String(MAX_REASON_LENGTH)} characters`,
        details: [{ path: 'body.reason', message: 'too long' }],
      });
    }
    reason = trimmed.length > 0 ? trimmed : null;
  }

  // End any currently active mute for this service before inserting the replacement.
  await database.execute(
    `UPDATE service_mutes
        SET ended_at = ?
      WHERE service_id = ?
        AND ended_at IS NULL`,
    [nowMs, serviceId],
  );

  const id = `mut_${randomUUID().replace(/-/g, '').slice(0, 17)}`;
  await database.execute(
    `INSERT INTO service_mutes (id, service_id, muted_until, reason, created_at, ended_at)
     VALUES (?, ?, ?, ?, ?, NULL)`,
    [id, serviceId, mutedUntil, reason, nowMs],
  );

  return {
    mute: {
      id,
      serviceId,
      mutedUntil: toServerTimestamp(mutedUntil),
      ...(reason !== null ? { reason } : {}),
      createdAt: toServerTimestamp(nowMs),
      endedAt: null,
    },
  };
}

export async function endServiceMute(
  database: Database,
  serviceId: string,
  nowMs: number,
): Promise<ServiceMuteResponse> {
  const service = await findServiceById(database, serviceId);
  if (service === undefined) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Service ${serviceId} was not found`,
    });
  }

  await database.execute(
    `UPDATE service_mutes
        SET ended_at = ?
      WHERE service_id = ?
        AND ended_at IS NULL`,
    [nowMs, serviceId],
  );

  return { mute: null };
}
