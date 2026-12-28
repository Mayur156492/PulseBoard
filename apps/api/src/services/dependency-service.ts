import {
  toServerTimestamp,
  type DependencyGraphNode,
  type DependencyGraphResponse,
  type ServiceDependencyEdge,
  type ServiceImpactResponse,
} from '@pulseboard/shared';

import { AppError } from '../errors.js';
import type { Database } from '../ports.js';
import { classifyServiceStatus } from './incident-service-horizon.js';
import { findServiceById } from './service-repository.js';

const DEFAULT_STALE_THRESHOLD_MS = 30_000;

interface DependencyRow {
  readonly service_id: string;
  readonly depends_on_service_id: string;
  readonly created_at: number;
}

interface ServiceNodeRow {
  readonly id: string;
  readonly name: string;
  readonly received_at: number | null;
  readonly open_incident_count: number;
}

export interface SimpleEdge {
  readonly serviceId: string;
  readonly dependsOnServiceId: string;
}

/**
 * Pure deterministic cycle check.
 *
 * Adding `serviceId -> dependsOnServiceId` creates a cycle iff `serviceId` is
 * already reachable by following outgoing dependency edges starting from
 * `dependsOnServiceId` (or if both endpoints are equal).
 */
export function wouldCreateCycle(
  edges: readonly SimpleEdge[],
  serviceId: string,
  dependsOnServiceId: string,
): boolean {
  if (serviceId === dependsOnServiceId) return true;

  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    let targets = adjacency.get(edge.serviceId);
    if (targets === undefined) {
      targets = [];
      adjacency.set(edge.serviceId, targets);
    }
    targets.push(edge.dependsOnServiceId);
  }

  const visited = new Set<string>([dependsOnServiceId]);
  const queue: string[] = [dependsOnServiceId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const nextList = adjacency.get(current);
    if (nextList === undefined) continue;
    for (const next of nextList) {
      if (next === serviceId) return true;
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  return false;
}

/**
 * Pure deterministic BFS returning all transitively reachable service IDs
 * (excluding `startId`) sorted lexicographically for stable output.
 *
 * - `upstream`: services that `startId` depends on (directly or transitively).
 * - `downstream`: services that depend on `startId` (blast radius).
 */
export function computeReachableIds(
  edges: readonly SimpleEdge[],
  startId: string,
  direction: 'upstream' | 'downstream',
): string[] {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const from = direction === 'upstream' ? edge.serviceId : edge.dependsOnServiceId;
    const to = direction === 'upstream' ? edge.dependsOnServiceId : edge.serviceId;
    let targets = adjacency.get(from);
    if (targets === undefined) {
      targets = [];
      adjacency.set(from, targets);
    }
    targets.push(to);
  }

  const visited = new Set<string>([startId]);
  const reachable: string[] = [];
  const queue: string[] = [startId];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const nextList = adjacency.get(current);
    if (nextList === undefined) continue;
    for (const next of nextList) {
      if (!visited.has(next)) {
        visited.add(next);
        reachable.push(next);
        queue.push(next);
      }
    }
  }

  return reachable.sort();
}

async function listAllEdges(database: Database): Promise<ServiceDependencyEdge[]> {
  const rows = await database.query<DependencyRow>(
    `SELECT service_id, depends_on_service_id, created_at
       FROM service_dependencies
      ORDER BY service_id COLLATE BINARY ASC, depends_on_service_id COLLATE BINARY ASC`,
  );
  return rows.map((row) => ({
    serviceId: row.service_id,
    dependsOnServiceId: row.depends_on_service_id,
    createdAt: toServerTimestamp(row.created_at),
  }));
}

async function listAllNodes(
  database: Database,
  nowMs: number,
  staleThresholdMs = DEFAULT_STALE_THRESHOLD_MS,
): Promise<DependencyGraphNode[]> {
  const rows = await database.query<ServiceNodeRow>(
    `SELECT
       s.id AS id,
       s.name AS name,
       h.received_at AS received_at,
       (SELECT COUNT(*) FROM incidents i WHERE i.service_id = s.id AND i.status = 'open') AS open_incident_count
     FROM services s
     LEFT JOIN heartbeats h ON h.service_id = s.id
     ORDER BY s.name ASC, s.id COLLATE BINARY ASC`,
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    status: classifyServiceStatus(row.received_at, nowMs, staleThresholdMs),
    openIncidentCount: Number(row.open_incident_count),
    lastHeartbeatAt: row.received_at !== null ? toServerTimestamp(row.received_at) : null,
  }));
}

export async function addServiceDependency(
  database: Database,
  serviceId: string,
  dependsOnServiceId: string,
  nowMs: number,
): Promise<ServiceDependencyEdge> {
  if (serviceId === dependsOnServiceId) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: 'A service cannot depend on itself',
      details: [{ path: 'body.dependsOnServiceId', message: 'cannot equal serviceId' }],
    });
  }

  const [source, target] = await Promise.all([
    findServiceById(database, serviceId),
    findServiceById(database, dependsOnServiceId),
  ]);

  if (source === null) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Service not found: ${serviceId}`,
    });
  }
  if (target === null) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Dependency target service not found: ${dependsOnServiceId}`,
    });
  }

  const edges = await listAllEdges(database);
  if (
    edges.some(
      (e) => e.serviceId === serviceId && e.dependsOnServiceId === dependsOnServiceId,
    )
  ) {
    throw new AppError({
      code: 'CONFLICT',
      statusCode: 409,
      message: 'Dependency already exists',
    });
  }

  if (wouldCreateCycle(edges, serviceId, dependsOnServiceId)) {
    throw new AppError({
      code: 'CONFLICT',
      statusCode: 409,
      message: 'Dependency would create a cycle',
    });
  }

  const createdAt = Math.max(0, Math.trunc(nowMs));
  await database.execute(
    `INSERT INTO service_dependencies (service_id, depends_on_service_id, created_at)
     VALUES (?, ?, ?)`,
    [serviceId, dependsOnServiceId, createdAt],
  );

  return {
    serviceId,
    dependsOnServiceId,
    createdAt: toServerTimestamp(createdAt),
  };
}

export async function removeServiceDependency(
  database: Database,
  serviceId: string,
  dependsOnServiceId: string,
): Promise<boolean> {
  const existing = await database.query<{ service_id: string }>(
    `SELECT service_id
       FROM service_dependencies
      WHERE service_id = ? AND depends_on_service_id = ?`,
    [serviceId, dependsOnServiceId],
  );
  if (existing.length === 0) return false;

  await database.execute(
    `DELETE FROM service_dependencies
      WHERE service_id = ? AND depends_on_service_id = ?`,
    [serviceId, dependsOnServiceId],
  );
  return true;
}

export async function getDependencyGraph(
  database: Database,
  nowMs: number,
): Promise<DependencyGraphResponse> {
  const [nodes, edges] = await Promise.all([
    listAllNodes(database, nowMs),
    listAllEdges(database),
  ]);
  return { nodes, edges };
}

export async function getServiceImpact(
  database: Database,
  serviceId: string,
  nowMs: number,
): Promise<ServiceImpactResponse> {
  const service = await findServiceById(database, serviceId);
  if (service === null) {
    throw new AppError({
      code: 'NOT_FOUND',
      statusCode: 404,
      message: `Service not found: ${serviceId}`,
    });
  }

  const [nodes, edges] = await Promise.all([
    listAllNodes(database, nowMs),
    listAllEdges(database),
  ]);

  const nodeById = new Map<string, DependencyGraphNode>(nodes.map((n) => [n.id, n]));
  const upstreamIds = computeReachableIds(edges, serviceId, 'upstream');
  const downstreamIds = computeReachableIds(edges, serviceId, 'downstream');

  const upstream = upstreamIds
    .map((id) => nodeById.get(id))
    .filter((n): n is DependencyGraphNode => n !== undefined);
  const downstream = downstreamIds
    .map((id) => nodeById.get(id))
    .filter((n): n is DependencyGraphNode => n !== undefined);

  const affectedUpstream = upstream.filter(
    (node) => node.status === 'stale' || node.openIncidentCount > 0,
  );

  return {
    serviceId,
    upstream,
    downstream,
    affectedUpstream,
  };
}
