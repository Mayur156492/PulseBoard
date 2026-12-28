import type { FastifyInstance } from 'fastify';

import type { Clock, Database } from '../ports.js';
import {
  createServiceMute,
  endServiceMute,
  readServiceMuteResponse,
} from '../services/mute-service.js';

export interface MuteRoutesDependencies {
  readonly database: Database;
  readonly clock: Clock;
}

export function registerMuteRoutes(
  app: FastifyInstance,
  dependencies: MuteRoutesDependencies,
): void {
  const { database, clock } = dependencies;

  app.get<{ Params: { serviceId: string } }>(
    '/services/:serviceId/mute',
    async (request, reply) => {
      const response = await readServiceMuteResponse(
        database,
        request.params.serviceId,
        clock.now(),
      );
      return reply.status(200).send(response);
    },
  );

  app.post<{ Params: { serviceId: string } }>(
    '/services/:serviceId/mute',
    async (request, reply) => {
      const response = await createServiceMute(
        database,
        request.params.serviceId,
        request.body,
        clock.now(),
      );
      return reply.status(201).send(response);
    },
  );

  app.delete<{ Params: { serviceId: string } }>(
    '/services/:serviceId/mute',
    async (request, reply) => {
      const response = await endServiceMute(database, request.params.serviceId, clock.now());
      return reply.status(200).send(response);
    },
  );
}
