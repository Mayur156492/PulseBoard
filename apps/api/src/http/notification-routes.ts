import type { NotificationConfigUpdateRequest } from '@pulseboard/shared';
import type { FastifyInstance } from 'fastify';

import type { ApiConfig } from '../config.js';
import type { Clock, Database } from '../ports.js';
import {
  getNotificationConfig,
  listNotificationDeliveries,
  updateNotificationConfig,
  type NotificationDispatcher,
} from '../services/notification-service.js';

export interface NotificationRouteDependencies {
  readonly database: Database;
  readonly clock: Clock;
  readonly config: ApiConfig;
  readonly dispatcher: NotificationDispatcher;
}

/**
 * Registers webhook notification configuration, test delivery, and delivery log routes:
 * - GET  /notifications/config
 * - PUT  /notifications/config
 * - POST /notifications/test
 * - GET  /notifications/deliveries
 */
export function registerNotificationRoutes(
  app: FastifyInstance,
  deps: NotificationRouteDependencies,
): void {
  const { database, clock, dispatcher } = deps;

  app.get('/notifications/config', async (_request, reply) => {
    const result = await getNotificationConfig(database);
    return reply.code(200).send(result);
  });

  app.put(
    '/notifications/config',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            webhookUrl: { type: 'string', maxLength: 2048 },
            enabled: { type: 'boolean' },
          },
          required: ['webhookUrl', 'enabled'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const body = request.body as NotificationConfigUpdateRequest;
      const result = await updateNotificationConfig(
        database,
        body,
        clock.now(),
        deps.config.notifications,
      );
      return reply.code(200).send(result);
    },
  );

  app.post('/notifications/test', async (_request, reply) => {
    const delivery = await dispatcher.sendTestNotification();
    return reply.code(200).send({ delivery });
  });

  app.get(
    '/notifications/deliveries',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            limit: { type: 'string' },
          },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const query = request.query as { limit?: string };
      const parsedLimit =
        query.limit !== undefined && query.limit.trim().length > 0 ? Number(query.limit) : 50;
      const limit = Number.isInteger(parsedLimit) && parsedLimit >= 1 ? parsedLimit : 50;
      const result = await listNotificationDeliveries(database, limit);
      return reply.code(200).send(result);
    },
  );
}
