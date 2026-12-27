import type { ServiceDependencyCreateRequest } from '@pulseboard/shared';
import type { FastifyInstance } from 'fastify';

import type { ApiConfig } from '../config.js';
import { AppError } from '../errors.js';
import type { Clock, Database } from '../ports.js';
import {
  addServiceDependency,
  getDependencyGraph,
  getServiceImpact,
  removeServiceDependency,
} from '../services/dependency-service.js';
import { SERVICE_ID_PATTERN } from '../services/id-generation.js';

export interface DependencyRouteDependencies {
  readonly database: Database;
  readonly clock: Clock;
  readonly config: ApiConfig;
}

/**
 * Registers service dependency graph and impact routes:
 * - GET    /dependencies/graph
 * - POST   /services/:serviceId/dependencies
 * - DELETE /services/:serviceId/dependencies/:dependsOnServiceId
 * - GET    /services/:serviceId/impact
 */
export function registerDependencyRoutes(
  app: FastifyInstance,
  deps: DependencyRouteDependencies,
): void {
  const { database, clock } = deps;

  app.get('/dependencies/graph', async (_request, reply) => {
    const graph = await getDependencyGraph(database, clock.now());
    return reply.code(200).send(graph);
  });

  app.post(
    '/services/:serviceId/dependencies',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            serviceId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
          },
          required: ['serviceId'],
        },
        body: {
          type: 'object',
          properties: {
            dependsOnServiceId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
          },
          required: ['dependsOnServiceId'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const { serviceId } = request.params as { serviceId: string };
      const { dependsOnServiceId } = request.body as ServiceDependencyCreateRequest;
      const edge = await addServiceDependency(
        database,
        serviceId,
        dependsOnServiceId,
        clock.now(),
      );
      return reply.code(201).send(edge);
    },
  );

  app.delete(
    '/services/:serviceId/dependencies/:dependsOnServiceId',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            serviceId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
            dependsOnServiceId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
          },
          required: ['serviceId', 'dependsOnServiceId'],
        },
      },
    },
    async (request, reply) => {
      const { serviceId, dependsOnServiceId } = request.params as {
        serviceId: string;
        dependsOnServiceId: string;
      };
      const removed = await removeServiceDependency(database, serviceId, dependsOnServiceId);
      if (!removed) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: 'Dependency not found',
        });
      }
      return reply.code(204).send();
    },
  );

  app.get(
    '/services/:serviceId/impact',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            serviceId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
          },
          required: ['serviceId'],
        },
      },
    },
    async (request, reply) => {
      const { serviceId } = request.params as { serviceId: string };
      const impact = await getServiceImpact(database, serviceId, clock.now());
      return reply.code(200).send(impact);
    },
  );
}
