/**
 * Wire contracts for the service dependency graph and root-cause impact context
 * (Milestone 8). Pure types and runtime validators only.
 */

import { isServiceStatus, type ServiceStatus } from './service-contracts.js';
import type { ServerTimestamp } from './time.js';

export interface ServiceDependencyCreateRequest {
  readonly dependsOnServiceId: string;
}

export interface ServiceDependencyEdge {
  readonly serviceId: string;
  readonly dependsOnServiceId: string;
  readonly createdAt: ServerTimestamp;
}

export interface DependencyGraphNode {
  readonly id: string;
  readonly name: string;
  readonly status: ServiceStatus;
  readonly openIncidentCount: number;
  readonly lastHeartbeatAt?: ServerTimestamp | null;
}

export interface DependencyGraphResponse {
  readonly nodes: readonly DependencyGraphNode[];
  readonly edges: readonly ServiceDependencyEdge[];
}

export interface ServiceImpactResponse {
  readonly serviceId: string;
  readonly upstream: readonly DependencyGraphNode[];
  readonly downstream: readonly DependencyGraphNode[];
  readonly affectedUpstream: readonly DependencyGraphNode[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isServiceDependencyEdge(value: unknown): value is ServiceDependencyEdge {
  if (!isRecord(value)) return false;
  return (
    typeof value['serviceId'] === 'string' &&
    typeof value['dependsOnServiceId'] === 'string' &&
    isNonNegativeInt(value['createdAt'])
  );
}

export function isDependencyGraphNode(value: unknown): value is DependencyGraphNode {
  if (!isRecord(value)) return false;
  const lastHeartbeatAt = value['lastHeartbeatAt'];
  return (
    typeof value['id'] === 'string' &&
    typeof value['name'] === 'string' &&
    isServiceStatus(value['status']) &&
    isNonNegativeInt(value['openIncidentCount']) &&
    (lastHeartbeatAt === undefined || lastHeartbeatAt === null || isNonNegativeInt(lastHeartbeatAt))
  );
}

export function isDependencyGraphResponse(value: unknown): value is DependencyGraphResponse {
  if (!isRecord(value)) return false;
  return (
    Array.isArray(value['nodes']) &&
    value['nodes'].every(isDependencyGraphNode) &&
    Array.isArray(value['edges']) &&
    value['edges'].every(isServiceDependencyEdge)
  );
}

export function isServiceImpactResponse(value: unknown): value is ServiceImpactResponse {
  if (!isRecord(value)) return false;
  return (
    typeof value['serviceId'] === 'string' &&
    Array.isArray(value['upstream']) &&
    value['upstream'].every(isDependencyGraphNode) &&
    Array.isArray(value['downstream']) &&
    value['downstream'].every(isDependencyGraphNode) &&
    Array.isArray(value['affectedUpstream']) &&
    value['affectedUpstream'].every(isDependencyGraphNode)
  );
}
