import type { MetricRuleCreateRequest } from '@pulseboard/shared';
import type { FastifyInstance } from 'fastify';

import type { ApiConfig } from '../config.js';
import { AppError } from '../errors.js';
import type { Clock, Database } from '../ports.js';
import type { RealtimeEventHub } from '../realtime/event-hub.js';
import { SERVICE_ID_PATTERN } from '../services/id-generation.js';
import {
  getServiceMetricSummary,
  normalizeWindowMs,
} from '../services/metric-aggregation.js';
import {
  deleteMetricRule,
  evaluateServiceMetricRules,
  listMetricRules,
  upsertMetricRule,
} from '../services/metric-rules.js';
import { findServiceById } from '../services/service-repository.js';

export interface MetricRouteDependencies {
  readonly database: Database;
  readonly clock: Clock;
  readonly config: ApiConfig;
  readonly eventHub?: RealtimeEventHub;
}

/**
 * Registers metric aggregation and deterministic threshold rule routes:
 * - GET    /services/:serviceId/metrics/summary
 * - POST   /services/:serviceId/rules
 * - GET    /services/:serviceId/rules
 * - DELETE /services/:serviceId/rules/:ruleId
 */
export function registerMetricRoutes(
  app: FastifyInstance,
  deps: MetricRouteDependencies,
): void {
  const { database, clock, eventHub } = deps;

  app.get(
    '/services/:serviceId/metrics/summary',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            serviceId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
          },
          required: ['serviceId'],
        },
        querystring: {
          type: 'object',
          properties: {
            windowMs: { type: 'string' },
            metric: { type: 'string', minLength: 1, maxLength: 128 },
          },
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const { serviceId } = request.params as { serviceId: string };
      const service = await findServiceById(database, serviceId);
      if (service === null) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: `Service not found: ${serviceId}`,
        });
      }

      const query = request.query as { windowMs?: string; metric?: string };
      const windowMs = normalizeWindowMs(query.windowMs);
      const summary = await getServiceMetricSummary(database, serviceId, clock.now(), {
        windowMs,
        ...(query.metric !== undefined ? { metric: query.metric } : {}),
      });
      return reply.code(200).send(summary);
    },
  );

  app.get(
    '/services/:serviceId/rules',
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
      const service = await findServiceById(database, serviceId);
      if (service === null) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: `Service not found: ${serviceId}`,
        });
      }

      const result = await listMetricRules(database, serviceId);
      return reply.code(200).send(result);
    },
  );

  app.post(
    '/services/:serviceId/rules',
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
            metric: { type: 'string', minLength: 1, maxLength: 128 },
            operator: { type: 'string', enum: ['gt', 'gte', 'lt', 'lte'] },
            threshold: { type: 'number' },
            windowMs: { type: 'integer', minimum: 1000, maximum: 86_400_000 },
            minSamples: { type: 'integer', minimum: 1, maximum: 10_000 },
          },
          required: ['metric', 'operator', 'threshold', 'windowMs'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const { serviceId } = request.params as { serviceId: string };
      const service = await findServiceById(database, serviceId);
      if (service === null) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: `Service not found: ${serviceId}`,
        });
      }

      const now = clock.now();
      const body = request.body as MetricRuleCreateRequest;
      const rule = await upsertMetricRule(database, serviceId, body, now);
      await evaluateServiceMetricRules(database, serviceId, now, eventHub);
      return reply.code(201).send(rule);
    },
  );

  app.delete(
    '/services/:serviceId/rules/:ruleId',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            serviceId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
            ruleId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
          },
          required: ['serviceId', 'ruleId'],
        },
      },
    },
    async (request, reply) => {
      const { serviceId, ruleId } = request.params as { serviceId: string; ruleId: string };
      const service = await findServiceById(database, serviceId);
      if (service === null) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: `Service not found: ${serviceId}`,
        });
      }

      const deleted = await deleteMetricRule(database, serviceId, ruleId);
      if (!deleted) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: `Rule not found: ${ruleId}`,
        });
      }

      return reply.code(204).send();
    },
  );
}
