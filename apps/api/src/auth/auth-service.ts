import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  toServerTimestamp,
  type AuthRole,
  type ServiceTokenCreatedResponse,
  type ServiceTokenListResponse,
  type ServiceTokenSummary,
} from '@pulseboard/shared';

import type { AuthConfig } from '../config.js';
import { AppError } from '../errors.js';
import type { Database } from '../ports.js';
import { generateServiceId } from '../services/id-generation.js';
import { findServiceById } from '../services/service-repository.js';

export type AuthPrincipal =
  | { readonly role: 'operator' }
  | { readonly role: 'service'; readonly serviceId: string };

interface ServiceTokenRow {
  readonly id: string;
  readonly service_id: string;
  readonly label: string;
  readonly created_at: number;
  readonly revoked_at: number | null;
}

export function hashToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/**
 * Constant-time token comparison over fixed-length SHA-256 digests so neither
 * token length nor prefix matching leaks via timing.
 */
export function timingSafeTokenEqual(candidate: string, expected: string): boolean {
  const candidateDigest = createHash('sha256').update(candidate, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (authorizationHeader === undefined) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorizationHeader.trim());
  return match?.[1] ?? null;
}

/**
 * Resolves a raw bearer token to an authenticated principal, or `null` if invalid
 * or revoked.
 */
export async function authenticateToken(
  database: Database,
  authConfig: AuthConfig,
  rawToken: string | null,
): Promise<AuthPrincipal | null> {
  if (rawToken === null || rawToken.length === 0) {
    return null;
  }

  if (
    authConfig.operatorToken !== undefined &&
    timingSafeTokenEqual(rawToken, authConfig.operatorToken)
  ) {
    return { role: 'operator' };
  }

  const digest = hashToken(rawToken);
  const rows = await database.query<{ service_id: string }>(
    `SELECT service_id
       FROM service_tokens
      WHERE token_hash = ? AND revoked_at IS NULL`,
    [digest],
  );

  const match = rows[0];
  if (match !== undefined) {
    return { role: 'service', serviceId: match.service_id };
  }

  return null;
}

function mapRow(row: ServiceTokenRow): ServiceTokenSummary {
  return {
    id: row.id,
    serviceId: row.service_id,
    label: row.label,
    createdAt: toServerTimestamp(row.created_at),
    revokedAt: row.revoked_at === null ? null : toServerTimestamp(row.revoked_at),
  };
}

export async function createServiceToken(
  database: Database,
  serviceId: string,
  label: string,
  nowMs: number,
): Promise<ServiceTokenCreatedResponse> {
  const trimmedLabel = label.trim();
  if (trimmedLabel.length === 0 || trimmedLabel.length > 128) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'label must be between 1 and 128 characters',
      details: [{ path: 'body.label', message: 'invalid length' }],
    });
  }

  const service = await findServiceById(database, serviceId);
  if (service === null) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Service not found: ${serviceId}`,
    });
  }

  const id = generateServiceId();
  const rawToken = `pb_svc_${randomBytes(24).toString('base64url')}`;
  const digest = hashToken(rawToken);
  const createdAt = Math.max(0, Math.trunc(nowMs));

  await database.execute(
    `INSERT INTO service_tokens (id, service_id, label, token_hash, created_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL)`,
    [id, serviceId, trimmedLabel, digest, createdAt],
  );

  return {
    token: rawToken,
    metadata: {
      id,
      serviceId,
      label: trimmedLabel,
      createdAt: toServerTimestamp(createdAt),
      revokedAt: null,
    },
  };
}

export async function listServiceTokens(
  database: Database,
  serviceId: string,
): Promise<ServiceTokenListResponse> {
  const service = await findServiceById(database, serviceId);
  if (service === null) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Service not found: ${serviceId}`,
    });
  }

  const rows = await database.query<ServiceTokenRow>(
    `SELECT id, service_id, label, created_at, revoked_at
       FROM service_tokens
      WHERE service_id = ?
      ORDER BY created_at DESC, id COLLATE BINARY DESC`,
    [serviceId],
  );

  return { tokens: rows.map(mapRow) };
}

export async function revokeServiceToken(
  database: Database,
  serviceId: string,
  tokenId: string,
  nowMs: number,
): Promise<boolean> {
  const rows = await database.query<{ id: string }>(
    `SELECT id
       FROM service_tokens
      WHERE id = ? AND service_id = ? AND revoked_at IS NULL`,
    [tokenId, serviceId],
  );
  if (rows.length === 0) return false;

  const revokedAt = Math.max(0, Math.trunc(nowMs));
  await database.execute(
    `UPDATE service_tokens
        SET revoked_at = ?
      WHERE id = ? AND service_id = ?`,
    [revokedAt, tokenId, serviceId],
  );
  return true;
}

export function isAuthorizedForHttpRequest(
  principal: AuthPrincipal,
  method: string,
  urlPath: string,
): boolean {
  if (principal.role === 'operator') {
    return true;
  }

  // Service tokens are strictly scoped to heartbeat, measurement, and change-marker
  // ingestion for their own serviceId only (prevents IDOR and privilege escalation).
  if (method !== 'POST') {
    return false;
  }

  const match = /^\/services\/([A-Za-z0-9_-]{21})\/(heartbeats|measurements|markers)$/.exec(urlPath);
  if (match === null) {
    return false;
  }

  return match[1] === principal.serviceId;
}

export type { AuthRole };
