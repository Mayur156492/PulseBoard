import type { AuthStatusResponse, ServiceTokenCreateRequest } from '@pulseboard/shared';
import type { FastifyInstance } from 'fastify';

import {
  authenticateToken,
  createServiceToken,
  extractBearerToken,
  isAuthorizedForHttpRequest,
  listServiceTokens,
  revokeServiceToken,
} from '../auth/auth-service.js';
import type { ApiConfig } from '../config.js';
import { AppError } from '../errors.js';
import type { Clock, Database } from '../ports.js';
import { SERVICE_ID_PATTERN } from '../services/id-generation.js';

export interface AuthRouteDependencies {
  readonly database: Database;
  readonly clock: Clock;
  readonly config: ApiConfig;
}

const PUBLIC_GET_PATHS = new Set<string>(['/health', '/ready', '/auth/status', '/ws']);

function stripQueryString(url: string): string {
  const qIndex = url.indexOf('?');
  return qIndex === -1 ? url : url.slice(0, qIndex);
}

/**
 * Registers authentication/authorization enforcement and token management routes:
 * - Global `onRequest` guard when `config.auth.enabled === true`
 * - GET    /auth/status
 * - POST   /services/:serviceId/tokens
 * - GET    /services/:serviceId/tokens
 * - DELETE /services/:serviceId/tokens/:tokenId
 */
export function registerAuthRoutes(
  app: FastifyInstance,
  deps: AuthRouteDependencies,
): void {
  const { database, clock, config } = deps;

  if (config.auth.enabled) {
    app.addHook('onRequest', async (request) => {
      if (request.method === 'OPTIONS') {
        return;
      }

      const path = stripQueryString(request.url);
      if (request.method === 'GET' && PUBLIC_GET_PATHS.has(path)) {
        return;
      }

      const token = extractBearerToken(request.headers.authorization);
      const principal = await authenticateToken(database, config.auth, token);
      if (principal === null) {
        throw new AppError({
          code: 'UNAUTHORIZED',
          statusCode: 401,
          message: 'Valid bearer token required',
        });
      }

      if (!isAuthorizedForHttpRequest(principal, request.method, path)) {
        throw new AppError({
          code: 'FORBIDDEN',
          statusCode: 403,
          message: 'Insufficient permissions for this resource',
        });
      }
    });
  }

  app.get('/auth/status', async (request, reply) => {
    if (!config.auth.enabled) {
      const response: AuthStatusResponse = {
        authEnabled: false,
        authenticated: true,
        role: 'operator',
      };
      return reply.code(200).send(response);
    }

    const token = extractBearerToken(request.headers.authorization);
    const principal = await authenticateToken(database, config.auth, token);
    if (principal === null) {
      const response: AuthStatusResponse = {
        authEnabled: true,
        authenticated: false,
      };
      return reply.code(200).send(response);
    }

    const response: AuthStatusResponse =
      principal.role === 'operator'
        ? { authEnabled: true, authenticated: true, role: 'operator' }
        : {
            authEnabled: true,
            authenticated: true,
            role: 'service',
            serviceId: principal.serviceId,
          };
    return reply.code(200).send(response);
  });

  app.post(
    '/services/:serviceId/tokens',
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
            label: { type: 'string', minLength: 1, maxLength: 128 },
          },
          required: ['label'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      const { serviceId } = request.params as { serviceId: string };
      const { label } = request.body as ServiceTokenCreateRequest;
      const created = await createServiceToken(database, serviceId, label, clock.now());
      return reply.code(201).send(created);
    },
  );

  app.get(
    '/services/:serviceId/tokens',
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
      const result = await listServiceTokens(database, serviceId);
      return reply.code(200).send(result);
    },
  );

  app.delete(
    '/services/:serviceId/tokens/:tokenId',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            serviceId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
            tokenId: { type: 'string', pattern: SERVICE_ID_PATTERN.source },
          },
          required: ['serviceId', 'tokenId'],
        },
      },
    },
    async (request, reply) => {
      const { serviceId, tokenId } = request.params as { serviceId: string; tokenId: string };
      const revoked = await revokeServiceToken(database, serviceId, tokenId, clock.now());
      if (!revoked) {
        throw new AppError({
          code: 'NOT_FOUND',
          statusCode: 404,
          message: `Active token not found: ${tokenId}`,
        });
      }
      return reply.code(204).send();
    },
  );
}
