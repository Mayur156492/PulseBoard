import type { FastifyInstance } from 'fastify';

import { AppError } from '../errors.js';
import type { Clock, Database } from '../ports.js';
import { createChangeMarker, listChangeMarkers } from '../services/marker-service.js';

export interface MarkerRoutesDependencies {
  readonly database: Database;
  readonly clock: Clock;
}

function parseOptionalInt(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: `${name} must be a non-negative integer`,
      details: [{ path: `query.${name}`, message: 'invalid integer' }],
    });
  }
  return parsed;
}

export function registerMarkerRoutes(
  app: FastifyInstance,
  dependencies: MarkerRoutesDependencies,
): void {
  const { database, clock } = dependencies;

  app.post<{ Params: { serviceId: string } }>(
    '/services/:serviceId/markers',
    async (request, reply) => {
      const marker = await createChangeMarker(
        database,
        request.params.serviceId,
        request.body,
        clock.now(),
      );
      return reply.status(201).send(marker);
    },
  );

  app.get<{
    Params: { serviceId: string };
    Querystring: { from?: string; to?: string; limit?: string };
  }>('/services/:serviceId/markers', async (request, reply) => {
    const from = parseOptionalInt(request.query.from, 'from');
    const to = parseOptionalInt(request.query.to, 'to');
    const limit = parseOptionalInt(request.query.limit, 'limit');

    if (from !== undefined && to !== undefined && from > to) {
      throw new AppError({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        message: 'from must be less than or equal to to',
      });
    }

    const result = await listChangeMarkers(database, request.params.serviceId, {
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return reply.status(200).send(result);
  });
}
