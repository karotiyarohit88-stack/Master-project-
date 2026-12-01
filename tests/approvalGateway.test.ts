import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { approvalPayloadHash, createApprovalGatewayRouter, createApprovalExecutionGuard } from '../server/approvalGateway.ts';

test('approval payload hash is deterministic regardless of object key order', () => {
  assert.equal(approvalPayloadHash({a:1,b:{x:true,y:'z'}}), approvalPayloadHash({b:{y:'z',x:true},a:1}));
});
test('approval payload hash binds changed payload values', () => {
  assert.notEqual(approvalPayloadHash({amount:10}), approvalPayloadHash({amount:11}));
});

const OWNER = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const TENANT = '33333333-3333-4333-8333-333333333333';
const APPROVAL = '44444444-4444-4444-8444-444444444444';

async function withHttpServer(app: express.Express, run: (url: string) => Promise<void>) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Approval gateway test server did not bind.');
  try { await run('http://127.0.0.1:' + address.port); }
  finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
}

test('Admin cannot approve or reject through the unified gateway', async () => {
  let databaseCalls = 0;
  const pool: any = {
    query: async () => { databaseCalls++; return { rows: [] }; },
    connect: async () => { databaseCalls++; return { query: async () => ({ rows: [] }), release: () => undefined }; }
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.authSession = { id: ADMIN };
    res.locals.tenantContext = { tenantId: TENANT, ownerId: OWNER, role: 'admin' };
    next();
  });
  app.use('/api', createApprovalGatewayRouter({ pool }));
  await withHttpServer(app, async url => {
    const response = await fetch(url + '/api/approval-requests/' + APPROVAL + '/approve', { method: 'POST' });
    assert.equal(response.status, 403);
  });
  assert.equal(databaseCalls, 0);
});

test('execution fails closed when the approval migration/table is missing', async () => {
  let dispatched = false;
  const pool: any = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        const error = new Error('relation action_approval_requests does not exist') as Error & { code: string };
        error.code = '42P01';
        throw error;
      },
      release: () => undefined
    })
  };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.authSession = { id: OWNER };
    res.locals.tenantContext = { tenantId: TENANT, ownerId: OWNER, role: 'owner' };
    next();
  });
  app.use('/api', createApprovalExecutionGuard({ pool }));
  app.post('/api/project/apply-proposal', (_req, res) => { dispatched = true; res.sendStatus(204); });
  await withHttpServer(app, async url => {
    const response = await fetch(url + '/api/project/apply-proposal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ approvalId: APPROVAL, payload: { proposalId: 'proposal-1' } })
    });
    assert.equal(response.status, 503);
    const body = await response.json() as any;
    assert.equal(body.code, 'APPROVAL_GATEWAY_UNAVAILABLE');
  });
  assert.equal(dispatched, false);
});
