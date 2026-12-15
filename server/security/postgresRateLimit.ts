import { createHmac } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { getPostgresPool } from '../../database.ts';
import { queueOwnerAuditLog } from '../ownerAudit.ts';

type RateLimitPool = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<{ request_count: number; expires_at: Date | string }> }>;
};

type RatePolicy = { windowMs: number; maxRequests: number; scope: string };

let lastCleanupMinute = -1;

function digest(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}

function positive(value: number, fallback: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function auditThrottle(req: Request, action: string, status: 'blocked'|'error', details: string) {
  try {
    queueOwnerAuditLog({ category: 'security', action, status, details, ip: req.ip });
  } catch { /* unauthenticated login throttles have no Owner audit context */ }
}

function policyFor(path: string, method: string): RatePolicy | null {
  if (method === 'OPTIONS' || method === 'GET' || method === 'HEAD') return null;
  if (/^\/approval-requests(?:\/[^/]+\/(?:approve|reject))?$/.test(path)) {
    return { windowMs: 60_000, maxRequests: 12, scope: 'approval-write' };
  }
  if (/^\/phase4\/(customer-autopilot|marketing-video|post-automation|public-share)(\/|$)/.test(path)) {
    return { windowMs: 60_000, maxRequests: 8, scope: 'phase4-active-action' };
  }
  if (/^\/(video|research|publishing|accounting|tasks|aaksh\/work\/tasks|sheets\/sync|worker-agents\/delegate|github\/commit|autopilot|automation\/trigger)(\/|$)/.test(path)) {
    return { windowMs: 60_000, maxRequests: 8, scope: 'consequential-action' };
  }
  return null;
}

/**
 * Shared PostgreSQL fixed-window limiter for consequential actions.
 * Pre-authentication endpoints use a router-local limiter in auth.ts. Only a one-way digest is persisted; request bodies and credentials
 * are never stored. Database errors fail closed for matched high-risk routes.
 */
export function createPostgresRateLimitMiddleware(options: {
  pool?: RateLimitPool | null;
  hashSecret?: string;
  resolvePolicy?: (req: Request, res: Response) => RatePolicy | null;
} = {}): RequestHandler {
  const pool = options.pool === undefined ? getPostgresPool() as unknown as RateLimitPool | null : options.pool;
  const resolvePolicy = options.resolvePolicy ?? ((req) => policyFor(req.path, req.method));
  const hashSecret = options.hashSecret ?? process.env.RATE_LIMIT_HASH_SECRET ?? process.env.DATABASE_URL ?? process.env.POSTGRES_URL ?? '';

  return async (req, res, next) => {
    const policy = resolvePolicy(req, res);
    if (!policy) return next();
    if (!pool || !hashSecret) {
      console.error('[SHARED_RATE_LIMIT_CONFIG_UNAVAILABLE]', {
        scope: policy.scope, route: req.path, hasPool: Boolean(pool), hasHashSecret: Boolean(hashSecret)
      });
      return res.status(503).json({ error: 'Shared request protection is unavailable; this action is blocked.' });
    }

    const windowMs = positive(policy.windowMs, 60_000);
    const maxRequests = positive(policy.maxRequests, 10);
    const tenant = res.locals.tenantContext as { tenantId?: string } | undefined;
    const session = res.locals.authSession as { id?: string } | undefined;
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const identity = [policy.scope, req.method, req.path, ip, tenant?.tenantId || 'preauth', session?.id || 'anonymous'].join('\n');
    const key = digest(identity, hashSecret);
    const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));

    try {
      const cleanupMinute = Math.floor(Date.now() / 60_000);
      if (cleanupMinute !== lastCleanupMinute) {
        lastCleanupMinute = cleanupMinute;
        try {
          await pool.query(
            `DELETE FROM security_rate_limit_buckets
              WHERE bucket_hash IN (
                SELECT bucket_hash FROM security_rate_limit_buckets
                 WHERE expires_at < NOW() - INTERVAL '1 hour'
                 ORDER BY expires_at ASC LIMIT 500
              )`
          );
        } catch { /* expired-counter cleanup is best effort; enforcement remains atomic */ }
      }
      const result = await pool.query(
        `WITH clock AS (
           SELECT to_timestamp(floor(extract(epoch FROM NOW()) / $2) * $2) AS window_start
         )
         INSERT INTO security_rate_limit_buckets
           (bucket_hash, window_started_at, request_count, expires_at, updated_at)
         SELECT $1, clock.window_start, 1,
                clock.window_start + ($2 * INTERVAL '1 second'), NOW()
           FROM clock
         ON CONFLICT (bucket_hash) DO UPDATE
           SET request_count = CASE
                 WHEN security_rate_limit_buckets.window_started_at < EXCLUDED.window_started_at THEN 1
                 ELSE security_rate_limit_buckets.request_count + 1
               END,
               window_started_at = GREATEST(security_rate_limit_buckets.window_started_at, EXCLUDED.window_started_at),
               expires_at = EXCLUDED.expires_at,
               updated_at = NOW()
         RETURNING request_count, expires_at`,
        [key, windowSeconds]
      );
      const row = result.rows[0];
      if (!row) {
        auditThrottle(req, 'Shared rate limiter unavailable', 'error', 'High-risk request blocked because no shared counter was returned.');
        return res.status(503).json({ error: 'Shared request protection returned no counter; this action is blocked.' });
      }
      const count = Number(row.request_count);
      const resetAt = new Date(row.expires_at).getTime();
      const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
      res.setHeader('RateLimit-Limit', String(maxRequests));
      res.setHeader('RateLimit-Remaining', String(Math.max(0, maxRequests - count)));
      res.setHeader('RateLimit-Reset', String(retryAfter));
      if (count > maxRequests) {
        auditThrottle(req, 'Rate limit exceeded', 'blocked', `Request throttled for protected route ${req.path}.`);
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({ error: 'Too many requests. Please wait before trying again.', retryAfterSeconds: retryAfter });
      }
      return next();
    } catch (error) {
      const candidate = error as { code?: unknown; name?: unknown };
      console.error('[SHARED_RATE_LIMIT_STORE_UNAVAILABLE]', {
        scope: policy.scope, route: req.path,
        errorCode: typeof candidate?.code === 'string' ? candidate.code.slice(0, 40) : 'UNKNOWN',
        errorName: typeof candidate?.name === 'string' ? candidate.name.slice(0, 60) : 'UnknownError'
      });
      auditThrottle(req, 'Shared rate limiter database error', 'error', 'High-risk request blocked because the shared rate-limit store failed.');
      return res.status(503).json({ error: 'Shared request protection is unavailable; this action is blocked.' });
    }
  };
}

export { policyFor as resolveRateLimitPolicy };
