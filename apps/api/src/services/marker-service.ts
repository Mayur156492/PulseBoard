import { randomUUID } from 'node:crypto';

import {
  toServerTimestamp,
  type ChangeMarkerKind,
  type ChangeMarkerListResponse,
  type ChangeMarkerResponse,
} from '@pulseboard/shared';

import { AppError } from '../errors.js';
import type { Database } from '../ports.js';
import { findServiceById } from './service-repository.js';

const MAX_TITLE_LENGTH = 160;
const MAX_VERSION_LENGTH = 80;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface MarkerRow {
  readonly id: string;
  readonly service_id: string;
  readonly kind: ChangeMarkerKind;
  readonly title: string;
  readonly version: string | null;
  readonly timestamp: number;
  readonly created_at: number;
}

function mapMarkerRow(row: MarkerRow): ChangeMarkerResponse {
  return {
    id: row.id,
    serviceId: row.service_id,
    kind: row.kind,
    title: row.title,
    ...(row.version !== null ? { version: row.version } : {}),
    timestamp: toServerTimestamp(row.timestamp),
    createdAt: toServerTimestamp(row.created_at),
  };
}

export async function createChangeMarker(
  database: Database,
  serviceId: string,
  body: unknown,
  nowMs: number,
): Promise<ChangeMarkerResponse> {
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

  const rawKind = record['kind'];
  let kind: ChangeMarkerKind = 'deployment';
  if (rawKind !== undefined) {
    if (rawKind !== 'deployment' && rawKind !== 'config') {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'kind must be "deployment" or "config"',
        details: [{ path: 'body.kind', message: 'invalid kind' }],
      });
    }
    kind = rawKind;
  }

  const rawTitle = record['title'];
  if (typeof rawTitle !== 'string' || rawTitle.trim().length === 0) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'title is required and must be a non-empty string',
      details: [{ path: 'body.title', message: 'required' }],
    });
  }
  const title = rawTitle.trim();
  if (title.length > MAX_TITLE_LENGTH) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: `title must be at most ${String(MAX_TITLE_LENGTH)} characters`,
      details: [{ path: 'body.title', message: 'too long' }],
    });
  }

  const rawVersion = record['version'];
  let version: string | null = null;
  if (rawVersion !== undefined && rawVersion !== null) {
    if (typeof rawVersion !== 'string') {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'version must be a string',
        details: [{ path: 'body.version', message: 'expected string' }],
      });
    }
    const trimmedVersion = rawVersion.trim();
    if (trimmedVersion.length > MAX_VERSION_LENGTH) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: `version must be at most ${String(MAX_VERSION_LENGTH)} characters`,
        details: [{ path: 'body.version', message: 'too long' }],
      });
    }
    version = trimmedVersion.length > 0 ? trimmedVersion : null;
  }

  const rawTimestamp = record['timestamp'];
  let timestamp = Math.max(0, Math.trunc(nowMs));
  if (rawTimestamp !== undefined) {
    if (typeof rawTimestamp !== 'number' || !Number.isSafeInteger(rawTimestamp) || rawTimestamp < 0) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'timestamp must be a non-negative epoch millisecond integer',
        details: [{ path: 'body.timestamp', message: 'invalid timestamp' }],
      });
    }
    timestamp = rawTimestamp;
  }

  const id = `mrk_${randomUUID().replace(/-/g, '').slice(0, 17)}`;
  const createdAt = Math.max(0, Math.trunc(nowMs));

  await database.execute(
    `INSERT INTO change_markers (id, service_id, kind, title, version, timestamp, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, serviceId, kind, title, version, timestamp, createdAt],
  );

  return {
    id,
    serviceId,
    kind,
    title,
    ...(version !== null ? { version } : {}),
    timestamp: toServerTimestamp(timestamp),
    createdAt: toServerTimestamp(createdAt),
  };
}

export interface ListChangeMarkersQuery {
  readonly from?: number;
  readonly to?: number;
  readonly limit?: number;
}

export async function listChangeMarkers(
  database: Database,
  serviceId: string,
  query: ListChangeMarkersQuery = {},
): Promise<ChangeMarkerListResponse> {
  const service = await findServiceById(database, serviceId);
  if (service === undefined) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Service ${serviceId} was not found`,
    });
  }

  const clauses: string[] = ['service_id = ?'];
  const params: Array<string | number> = [serviceId];

  if (query.from !== undefined) {
    clauses.push('timestamp >= ?');
    params.push(query.from);
  }
  if (query.to !== undefined) {
    clauses.push('timestamp <= ?');
    params.push(query.to);
  }

  const limit = Math.min(MAX_LIMIT, Math.max(1, query.limit ?? DEFAULT_LIMIT));
  params.push(limit);

  const rows = await database.query<MarkerRow>(
    `SELECT id, service_id, kind, title, version, timestamp, created_at
       FROM change_markers
      WHERE ${clauses.join(' AND ')}
      ORDER BY timestamp DESC, id COLLATE BINARY DESC
      LIMIT ?`,
    params,
  );

  return { markers: rows.map(mapMarkerRow) };
}
