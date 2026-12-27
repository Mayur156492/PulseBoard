/**
 * Wire contracts for authentication status and scoped service ingestion tokens
 * (Milestone 9). Pure types and runtime validators only.
 */

import type { ServerTimestamp } from './time.js';

export type AuthRole = 'operator' | 'service';

export interface AuthStatusResponse {
  readonly authEnabled: boolean;
  readonly authenticated: boolean;
  readonly role?: AuthRole;
  readonly serviceId?: string;
}

export interface ServiceTokenCreateRequest {
  readonly label: string;
}

export interface ServiceTokenSummary {
  readonly id: string;
  readonly serviceId: string;
  readonly label: string;
  readonly createdAt: ServerTimestamp;
  readonly revokedAt: ServerTimestamp | null;
}

export interface ServiceTokenCreatedResponse {
  readonly token: string;
  readonly metadata: ServiceTokenSummary;
}

export interface ServiceTokenListResponse {
  readonly tokens: readonly ServiceTokenSummary[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isAuthStatusResponse(value: unknown): value is AuthStatusResponse {
  if (!isRecord(value)) return false;
  if (typeof value['authEnabled'] !== 'boolean' || typeof value['authenticated'] !== 'boolean') {
    return false;
  }
  if (value['role'] !== undefined && value['role'] !== 'operator' && value['role'] !== 'service') {
    return false;
  }
  if (value['serviceId'] !== undefined && typeof value['serviceId'] !== 'string') {
    return false;
  }
  return true;
}

export function isServiceTokenSummary(value: unknown): value is ServiceTokenSummary {
  if (!isRecord(value)) return false;
  const revokedAt = value['revokedAt'];
  return (
    typeof value['id'] === 'string' &&
    typeof value['serviceId'] === 'string' &&
    typeof value['label'] === 'string' &&
    isNonNegativeInt(value['createdAt']) &&
    (revokedAt === null || isNonNegativeInt(revokedAt))
  );
}

export function isServiceTokenCreatedResponse(
  value: unknown,
): value is ServiceTokenCreatedResponse {
  if (!isRecord(value)) return false;
  return typeof value['token'] === 'string' && isServiceTokenSummary(value['metadata']);
}

export function isServiceTokenListResponse(value: unknown): value is ServiceTokenListResponse {
  if (!isRecord(value) || !Array.isArray(value['tokens'])) return false;
  return value['tokens'].every(isServiceTokenSummary);
}
