import type { FastifyInstance } from 'fastify';

import type { RateLimitConfig } from '../config.js';
import { AppError } from '../errors.js';
import type { Clock } from '../ports.js';

interface Bucket {
  count: number;
  resetAt: number;
}

const EXEMPT_PATHS = new Set<string>(['/health', '/ready']);
const MAX_TRACKED_KEYS = 10_000;

function stripQuery(url: string): string {
  const idx = url.indexOf('?');
  return idx === -1 ? url : url.slice(0, idx);
}

/**
 * Registers an explicitly owned per-app fixed-window HTTP rate limiter.
 *
 * - Uses the injected `Clock` so window resets are 100% deterministic in tests.
 * - Exempts `/health`, `/ready`, and `OPTIONS` preflight requests so probes
 *   never trigger false restart loops.
 * - Bounds bucket map size and clears state on `app.close()`.
 */
export function registerRateLimit(
  app: FastifyInstance,
  deps: {
    readonly config: RateLimitConfig;
    readonly clock: Clock;
  },
): void {
  const { config, clock } = deps;
  if (!config.enabled) return;

  const buckets = new Map<string, Bucket>();

  app.addHook('onClose', async () => {
    buckets.clear();
  });

  app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'OPTIONS') return;
    const path = stripQuery(request.url);
    if (request.method === 'GET' && EXEMPT_PATHS.has(path)) return;

    const now = clock.now();
    const key = request.ip || 'unknown';
    let bucket = buckets.get(key);

    if (bucket === undefined || now >= bucket.resetAt) {
      if (buckets.size >= MAX_TRACKED_KEYS) {
        // Evict expired entries first; if still full, clear oldest entry.
        for (const [k, b] of buckets.entries()) {
          if (now >= b.resetAt) buckets.delete(k);
        }
        if (buckets.size >= MAX_TRACKED_KEYS) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey !== undefined) buckets.delete(oldestKey);
        }
      }
      bucket = { count: 0, resetAt: now + config.windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, config.maxRequests - bucket.count);

    reply.header('x-ratelimit-limit', String(config.maxRequests));
    reply.header('x-ratelimit-remaining', String(remaining));

    if (bucket.count > config.maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      reply.header('retry-after', String(retryAfterSeconds));
      throw new AppError({
        code: 'RATE_LIMITED',
        statusCode: 429,
        message: 'Too many requests; retry after the current rate-limit window',
      });
    }
  });
}
