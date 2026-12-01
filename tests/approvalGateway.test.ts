import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { approvalPayloadHash, createApprovalGatewayRouter, createApprovalExecutionGuard } from '../server/approvalGateway.ts';
import { createOwnerAuditMiddleware } from '../server/ownerAudit.ts';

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


test('server classifies costs and rejects unknown providers instead of trusting client costClass', async () => {
  const { classifyApprovalCost } = await import('../server/approvalGateway.ts');
  assert.equal(classifyApprovalCost('code_proposal', { summary: 'review this patch' }), 'free');
  assert.equal(classifyApprovalCost('video_generation', { provider: 'runway' }), 'paid');
  assert.equal(classifyApprovalCost('paid_spending', { provider: 'gemini', estimatedCostInr: 250 }), 'spending');
  assert.equal(classifyApprovalCost('paid_spending', { provider: 'gemini' }), null);
  assert.equal(classifyApprovalCost('publishing', { provider: 'internal' }), null);
  assert.equal(classifyApprovalCost('video_generation', { provider: 'unknown-vendor' }), null);
  assert.equal(classifyApprovalCost('agent_task', { taskType: 'unknown_task' }), null);
  assert.equal(classifyApprovalCost('video_generation', { config: { provider: 'unlisted-provider' } }), null);
});

test('concurrent approval decisions are single-winner and cannot be replayed', async () => {
  let status = 'pending';
  const pool: any = {
    connect: async () => ({
      query: async (sql: string, values: any[] = []) => {
        if (/^BEGIN|^COMMIT|^ROLLBACK/.test(sql.trim())) return { rows: [] };
        if (sql.includes('set_config')) return { rows: [] };
        if (sql.includes('UPDATE action_approval_requests')) {
          if (status !== 'pending' || values[0] !== APPROVAL) return { rows: [] };
          status = values[3];
          return { rows: [{
            approval_id: APPROVAL, action_type: 'code_proposal', cost_class: 'free',
            status, approved_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString(),
            payload_hash: 'a'.repeat(64)
          }] };
        }
        return { rows: [] };
      },
      release: () => undefined
    })
  };
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.authSession = { id: OWNER };
    res.locals.tenantContext = { tenantId: TENANT, ownerId: OWNER, role: 'owner' };
    next();
  });
  app.use('/api', createApprovalGatewayRouter({ pool }));
  await withHttpServer(app, async url => {
    const send = () => fetch(url + '/api/approval-requests/' + APPROVAL + '/approve', { method: 'POST' });
    const responses = await Promise.all([send(), send()]);
    assert.deepEqual(responses.map(x => x.status).sort(), [200, 409]);
  });
  assert.equal(status, 'approved');
});

test('approval migration applies FORCE RLS with both Owner and tenant context', async () => {
  const { readFile } = await import('node:fs/promises');
  const sql = await readFile(new URL('../migrations/20261201_002_phase3_security_observability.sql', import.meta.url), 'utf8');
  assert.match(sql, /ALTER TABLE action_approval_requests ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE action_approval_requests FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /current_setting\('app\.owner_id'/);
  assert.match(sql, /current_setting\('app\.tenant_id'/);
});


test('approval request lifecycle writes Owner-scoped audit metadata without payload contents', async () => {
  const auditRows: any[][] = [];
  const auditPool: any = {
    connect: async () => ({
      query: async (sql: string, values: any[] = []) => {
        if (sql.includes('INSERT INTO owner_audit_logs')) auditRows.push(values);
        return { rows: [] };
      },
      release: () => undefined
    })
  };
  const approvalPool: any = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes('INSERT INTO action_approval_requests')) return { rows: [{
          approval_id: APPROVAL, action_type: 'code_proposal', cost_class: 'free',
          status: 'pending', expires_at: new Date(Date.now() + 86400000).toISOString(), created_at: new Date().toISOString()
        }] };
        return { rows: [] };
      },
      release: () => undefined
    })
  };
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.authSession = { id: OWNER };
    res.locals.tenantContext = { tenantId: TENANT, ownerId: OWNER, role: 'owner' };
    next();
  });
  app.use(createOwnerAuditMiddleware({ pool: auditPool }));
  app.use('/api', createApprovalGatewayRouter({ pool: approvalPool }));
  await withHttpServer(app, async url => {
    const response = await fetch(url + '/api/approval-requests', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actionType: 'code_proposal', costClass: 'spending', payload: { summary: 'private draft text' } })
    });
    assert.equal(response.status, 201);
    const body = await response.json() as any;
    assert.equal(body.approval.cost_class, 'free');
  });
  const event = auditRows.find(row => row[2] === 'approval');
  assert.ok(event);
  assert.equal(event[3], 'Approval request created');
  assert.equal(String(event[5]).includes('private draft text'), false);
});
