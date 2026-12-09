import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createAuthGuards } from '../auth.ts';

type Membership = { tenant_id: string; owner_id: string; membership_role: string };

async function requestMembership(rows: Membership[], userId: string) {
  const pool = {
    query: async () => ({ rows }),
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined })
  };
  const guards = createAuthGuards({ pool: pool as any });
  const app = express();
  app.use((req, res, next) => {
    res.locals.authSession = { id: userId, role: userId === 'owner-1' ? 'owner' : 'member' };
    next();
  });
  app.get('/tenant', guards.requireTenantMembership, (_req, res) => {
    res.json({ tenant: res.locals.tenantContext });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/tenant`);
    return { status: response.status, body: await response.json() as Record<string, any> };
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('tenant membership grants Owner only when the session user is canonical owner_user_id', async () => {
  const result = await requestMembership([
    { tenant_id: 'tenant-1', owner_id: 'owner-1', membership_role: 'owner' }
  ], 'owner-1');
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.tenant, { tenantId: 'tenant-1', ownerId: 'owner-1', role: 'owner' });
});

test('role-labelled Owner membership is rejected when session user is not tenant owner', async () => {
  const result = await requestMembership([
    { tenant_id: 'tenant-1', owner_id: 'owner-1', membership_role: 'owner' }
  ], 'attacker-2');
  assert.equal(result.status, 403);
  assert.match(String(result.body.error), /does not match the workspace owner/i);
});

test('canonical tenant owner cannot be downgraded to Admin or Member membership', async () => {
  for (const role of ['admin', 'member']) {
    const result = await requestMembership([
      { tenant_id: 'tenant-1', owner_id: 'owner-1', membership_role: role }
    ], 'owner-1');
    assert.equal(result.status, 403, role);
  }
});

test('valid Admin and Member memberships remain tenant-scoped and usable', async () => {
  for (const role of ['admin', 'member']) {
    const result = await requestMembership([
      { tenant_id: 'tenant-1', owner_id: 'owner-1', membership_role: role }
    ], 'user-2');
    assert.equal(result.status, 200, role);
    assert.equal(result.body.tenant.role, role);
  }
});

test('ambiguous multi-tenant membership remains fail-closed pending explicit tenant selection', async () => {
  const result = await requestMembership([
    { tenant_id: 'tenant-1', owner_id: 'owner-1', membership_role: 'admin' },
    { tenant_id: 'tenant-2', owner_id: 'owner-2', membership_role: 'member' }
  ], 'user-2');
  assert.equal(result.status, 409);
});
