import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPostgresRateLimitMiddleware, resolveRateLimitPolicy } from '../server/security/postgresRateLimit.ts';

test('shared limiter atomically blocks requests above the configured threshold', async () => {
  let count = 0;
  let queryText = '';
  const pool: any = {
    query: async (sql: string) => {
      if (sql.trim().startsWith('DELETE FROM security_rate_limit_buckets')) return { rows: [] };
      queryText = sql;
      count += 1;
      return { rows: [{ request_count: count, expires_at: new Date(Date.now() + 60_000).toISOString() }] };
    }
  };
  const app = express();
  app.use((req, res, next) => {
    res.locals.authSession = { id: 'session-1' };
    res.locals.tenantContext = { tenantId: 'tenant-1', ownerId: 'owner-1', role: 'owner' };
    next();
  });
  app.use(createPostgresRateLimitMiddleware({
    pool,
    hashSecret: 'unit-test-secret',
    resolvePolicy: () => ({ windowMs: 60_000, maxRequests: 1, scope: 'approval-write' })
  }));
  app.post('/approval', (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/approval';
  try {
    assert.equal((await fetch(url, { method: 'POST' })).status, 200);
    const limited = await fetch(url, { method: 'POST' });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after') !== null, true);
    assert.match(queryText, /ON CONFLICT \(bucket_hash\) DO UPDATE/);
    assert.match(queryText, /RETURNING request_count, expires_at/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('shared limiter fails closed when its database is unavailable', async () => {
  const app = express();
  app.use(createPostgresRateLimitMiddleware({ pool: null, resolvePolicy: () => ({ windowMs: 1000, maxRequests: 1, scope: 'test' }) }));
  app.post('/protected', (_req, res) => res.sendStatus(204));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + '/protected', { method: 'POST' });
    assert.equal(response.status, 503);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});


test('shared route policies cover consequential actions; auth uses its router-local guard', () => {
  assert.equal(resolveRateLimitPolicy('/bootstrap-owner', 'POST'), null);
  assert.equal(resolveRateLimitPolicy('/login', 'POST'), null);
  assert.equal(resolveRateLimitPolicy('/approval-requests/123/approve', 'POST')?.maxRequests, 12);
  assert.equal(resolveRateLimitPolicy('/video/render', 'POST')?.maxRequests, 8);
  assert.equal(resolveRateLimitPolicy('/phase4/marketing-video/create', 'POST')?.maxRequests, 8);
  assert.equal(resolveRateLimitPolicy('/phase4/customer-autopilot/guide', 'POST')?.scope, 'phase4-active-action');
  assert.equal(resolveRateLimitPolicy('/health', 'GET'), null);
});
