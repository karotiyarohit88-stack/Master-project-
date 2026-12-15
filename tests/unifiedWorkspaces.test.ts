import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createUnifiedWorkspaceRouter } from '../unifiedWorkspaces.ts';
import { createApprovalGatewayRouter, createApprovalExecutionGuard } from '../server/approvalGateway.ts';

const TASK_ID = '2c4c3d4e-5f60-4a71-8b92-123456789abc';
const TENANT_A = '11111111-2222-4333-8444-555555555555';

class WorkspaceDb {
  task: Record<string, any> | null = null;
  events: Array<{ type: string; status: string }> = [];
  approvals: Array<Record<string, any>> = [];
  queries: Array<{ sql: string; values: unknown[] }> = [];

  async query(sql: string, values: unknown[] = []) {
    this.queries.push({ sql: sql.replace(/\\s+/g, ' ').trim(), values });
    if (/INSERT INTO action_approval_requests/.test(sql)) {
      const approval = { approval_id: '44444444-4444-4444-8444-444444444444', tenant_id: values[0], owner_id: values[1], requested_by: values[2], action_type: values[3], cost_class: values[4], payload: JSON.parse(String(values[5])), payload_hash: values[6], status: 'pending', expires_at: new Date(Date.now() + 86400000).toISOString() };
      this.approvals.push(approval);
      return { rows: [approval] };
    }
    if (/UPDATE action_approval_requests SET status='expired'/.test(sql)) return { rows: [] };
    if (/SELECT .* FROM action_approval_requests/.test(sql)) return { rows: this.approvals.filter(x => x.tenant_id === values[0]) };
    if (/SELECT id, owner_id, original_prompt, payload, status/.test(sql)) {
      const moduleMatches = !sql.includes("payload->>'module' = 'publishing'") || this.task?.payload?.module === 'publishing';
      return { rows: this.task && values[0] === TENANT_A && moduleMatches ? [this.task] : [] };
    }
    return { rows: [] };
  }

  async connect() {
    return {
      query: async (sql: string, values: unknown[] = []) => {
        this.queries.push({ sql: sql.replace(/\\s+/g, ' ').trim(), values });
        if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) return { rows: [] };
        if (/INSERT INTO action_approval_requests/.test(sql)) {
          const approval = {
            approval_id: '66666666-6666-4666-8666-666666666666',
            tenant_id: values[0], owner_id: values[1], requested_by: values[2],
            action_type: values[3], cost_class: values[4], payload: JSON.parse(String(values[5])),
            payload_hash: values[6], status: 'pending',
            expires_at: new Date(Date.now() + 86400000).toISOString()
          };
          this.approvals.push(approval);
          return { rows: [approval] };
        }
        if (/UPDATE action_approval_requests/.test(sql)) {
          if (/status='consumed'/.test(sql)) {
            const approval = this.approvals.find(x => x.approval_id === values[0] && x.tenant_id === values[1] && x.owner_id === values[2] && x.status === 'approved' && x.payload_hash === values[3]);
            if (!approval) return { rows: [] };
            approval.status = 'consumed'; approval.consumed_at = new Date().toISOString();
            return { rows: [{ approval_id: approval.approval_id, action_type: approval.action_type, cost_class: approval.cost_class }] };
          }
          const approval = sql.includes('task_id=$1')
            ? this.approvals.find(x => x.task_id === values[0] && x.tenant_id === values[1] && x.owner_id === values[2] && x.status === 'pending')
            : this.approvals.find(x => x.approval_id === values[0] && x.tenant_id === values[1] && x.status === 'pending');
          if (!approval) return { rows: [] };
          approval.status = sql.includes("status='approved'") ? 'approved' : String(values[3] || 'approved');
          approval.approved_by = values[2]; approval.approved_at = new Date().toISOString();
          return { rows: [{ approval_id: approval.approval_id, action_type: approval.action_type, cost_class: approval.cost_class, status: approval.status, approved_at: approval.approved_at, expires_at: approval.expires_at }] };
        }
        if (/INSERT INTO agent_tasks/.test(sql)) {
          if (this.task && this.task.idempotency_key === values[2]) return { rows: [] };
          this.task = {
            id: TASK_ID, tenant_id: values[0], owner_id: values[1],
            idempotency_key: values[2], task_type: 'integration',
            original_prompt: values[3], payload: JSON.parse(String(values[4])),
            status: 'waiting_approval', requires_approval: true,
            approved_by: null, approved_at: null, result: null,
            created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
            completed_at: null
          };
          this.approvals.push({ approval_id: '55555555-5555-4555-8555-555555555555', task_id: TASK_ID, tenant_id: values[0], owner_id: 'user-123', requested_by: values[1], action_type: 'agent_task', cost_class: 'paid', payload_hash: 'task-payload-hash', status: 'pending', expires_at: new Date(Date.now() + 86400000).toISOString() });
          return { rows: [this.task] };
        }
        if (/SELECT id, owner_id, task_type, original_prompt/.test(sql)) {
          return { rows: this.task && this.task.tenant_id === values[0] && this.task.owner_id === values[1] ? [this.task] : [] };
        }
        if (/UPDATE agent_tasks/.test(sql) && /status = 'queued'/.test(sql) && /SET status = 'queued'/.test(sql)) {
          if (!this.task || this.task.id !== values[0] || this.task.tenant_id !== values[1] || this.task.status !== 'waiting_approval') return { rows: [] };
          this.task.status = 'queued'; this.task.approved_by = values[2]; this.task.approved_at = new Date().toISOString();
          return { rows: [{ id: TASK_ID, owner_id: this.task.owner_id }] };
        }
        if (/UPDATE agent_tasks/.test(sql) && /SET status = 'running'/.test(sql)) {
          if (!this.task || this.task.id !== values[0] || this.task.tenant_id !== values[1] || this.task.status !== 'queued' || !this.task.approved_by) return { rows: [] };
          this.task.status = 'running'; this.task.lease_owner = values[2];
          return { rows: [this.task] };
        }
        if (/UPDATE agent_tasks/.test(sql) && /SET status = 'completed'/.test(sql)) {
          if (!this.task || this.task.id !== values[0] || this.task.status !== 'running' || this.task.lease_owner !== values[2]) return { rows: [] };
          this.task.status = 'completed'; this.task.result = JSON.parse(String(values[3]));
          this.task.completed_at = new Date().toISOString();
          return { rows: [{ id: TASK_ID, owner_id: this.task.owner_id }] };
        }
        if (/INSERT INTO agent_task_events/.test(sql)) {
          const eventType = sql.match(/VALUES\s*\(\$1,\s*\$2,\s*\$3,\s*'([^']+)'/i)?.[1] || 'unknown';
          this.events.push({ type: eventType, status: 'recorded' });
          return { rows: [] };
        }
        return { rows: [] };
      },
      release: () => undefined
    };
  }
}

async function withServer(role: 'owner' | 'admin' | 'member', run: (url: string, db: WorkspaceDb, dispatches: string[]) => Promise<void>) {
  const db = new WorkspaceDb();
  const dispatches: string[] = [];
  const routers = createUnifiedWorkspaceRouter({
    pool: db as any,
    dispatchPublishing: async ({ task }) => {
      dispatches.push(task.id);
      return { externalPostId: 'provider-post-123' };
    }
  });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.authSession = { id: 'user-123', role: 'owner' };
    res.locals.tenantContext = { tenantId: TENANT_A, ownerId: 'user-123', role };
    next();
  });
  app.use('/api', createApprovalGatewayRouter({ pool: db as any }));
  app.use('/api', createApprovalExecutionGuard({ pool: db as any }));
  app.use('/api/aaksh', routers.aaksh);
  app.use('/api/publishing', routers.publishing);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  try { await run('http://127.0.0.1:' + address.port, db, dispatches); }
  finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
}

test('AAKSH work task is written to the shared tenant queue and waits for approval', async () => withServer('member', async (url, db) => {
  const response = await fetch(url + '/api/aaksh/work/tasks', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'aaksh-task-001' },
    body: JSON.stringify({ platform: 'website', category: 'seo', title: 'Audit website', description: 'Review the current SEO configuration.' })
  });
  assert.equal(response.status, 201);
  const body = await response.json() as any;
  assert.equal(body.task.status, 'awaiting_approval');
  assert.equal(body.task.approvalRequired, true);
  assert.equal(body.task.source, 'aaksh');
  assert.equal(db.task?.task_type, 'integration');
  assert.equal(db.task?.tenant_id, TENANT_A);
  assert.equal(db.task?.payload.source, 'aaksh');
  assert.ok(db.events.some(x => x.type === 'created'));
}));

test('AAKSH publishing preparation uses the same Master approval queue', async () => withServer('member', async (url, db) => {
  const response = await fetch(url + '/api/aaksh/publishing/prepare', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ topic: 'AI safety', platform: 'youtube' })
  });
  assert.equal(response.status, 201);
  const body = await response.json() as any;
  assert.equal(body.task.status, 'waiting_approval');
  assert.equal(body.task.approvalRequired, true);
  assert.equal(body.task.source, 'aaksh');
  assert.equal(db.task?.payload.module, 'publishing');
  assert.equal(db.task?.payload.action, 'publish');
}));

test('publishing cannot be dispatched before a tenant Owner/Admin approval', async () => withServer('owner', async (url, db, dispatches) => {
  db.task = {
    id: TASK_ID, tenant_id: TENANT_A, owner_id: 'user-123', payload: { source: 'aaksh', topic: 'Test', platform: 'youtube' },
    status: 'waiting_approval', requires_approval: true, approved_by: null, approved_at: null
  };
  const response = await fetch(url + '/api/publishing/publish', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ postId: TASK_ID })
  });
  assert.equal(response.status, 403);
  assert.equal(dispatches.length, 0);
}));

test('tenant Owner approval and provider confirmation complete the shared publishing task', async () => withServer('owner', async (url, db, dispatches) => {
  db.task = {
    id: TASK_ID, tenant_id: TENANT_A, owner_id: 'user-123', payload: { source: 'aaksh', topic: 'Test', platform: 'youtube', caption: 'Caption' },
    status: 'waiting_approval', requires_approval: true, approved_by: null, approved_at: null
  };
  db.approvals.push({ approval_id: '55555555-5555-4555-8555-555555555555', task_id: TASK_ID, tenant_id: TENANT_A, owner_id: 'user-123', requested_by: 'user-123', action_type: 'agent_task', cost_class: 'paid', payload_hash: 'task-payload-hash', status: 'pending', expires_at: new Date(Date.now() + 86400000).toISOString() });
  const approval = await fetch(url + '/api/publishing/approve', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ postId: TASK_ID })
  });
  assert.equal(approval.status, 200);
  assert.equal(db.task.status, 'queued');
  const request = await fetch(url + '/api/approval-requests', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ actionType: 'publishing', costClass: 'paid', payload: { postId: TASK_ID, provider: 'youtube' } })
  });
  assert.equal(request.status, 201);
  const requested = await request.json() as any;
  const ownerDecision = await fetch(url + '/api/approval-requests/' + requested.approval.approval_id + '/approve', { method: 'POST' });
  assert.equal(ownerDecision.status, 200);
  const publish = await fetch(url + '/api/publishing/publish', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ postId: TASK_ID, payload: { postId: TASK_ID, provider: 'youtube' }, approvalId: requested.approval.approval_id })
  });
  assert.equal(publish.status, 200);
  const body = await publish.json() as any;
  assert.equal(body.post.status, 'published');
  assert.equal(body.post.externalPostId, 'provider-post-123');
  assert.deepEqual(dispatches, [TASK_ID]);
  assert.equal(db.task.status, 'completed');
  assert.ok(db.events.some(x => x.type === 'approved'));
  assert.ok(db.events.some(x => x.type === 'published'));
}));

test('publishing approval is tenant-role protected', async () => withServer('member', async (url, db) => {
  db.task = {
    id: TASK_ID, tenant_id: TENANT_A, owner_id: 'user-123', payload: { source: 'aaksh', topic: 'Test' },
    status: 'waiting_approval', requires_approval: true, approved_by: null, approved_at: null
  };
  const response = await fetch(url + '/api/publishing/approve', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ postId: TASK_ID })
  });
  assert.equal(response.status, 403);
}));


test('publishing queue excludes ordinary AAKSH work tasks', async () => withServer('member', async (url) => {
  const create = await fetch(url + '/api/aaksh/work/tasks', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'website', category: 'seo', title: 'Not a publishing draft', description: '' })
  });
  assert.equal(create.status, 201);
  const queue = await fetch(url + '/api/publishing/queue');
  assert.equal(queue.status, 200);
  assert.deepEqual((await queue.json() as any).queue, []);
}));
