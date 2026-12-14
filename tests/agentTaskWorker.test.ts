import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimNextAgentTask, completeLeasedAgentTask, failLeasedAgentTask, renewAgentTaskLease, checkpointRunwayTask
} from '../agentTaskWorker.ts';

const TASK_ID = '2c4c3d4e-5f60-4a71-8b92-123456789abc';
const TENANT_ID = '11111111-2222-4333-8444-555555555555';

class WorkerDb {
  queries: { sql: string; values: unknown[] }[] = [];
  returnTask = true;
  halted = false;
  hasHaltState = true;
  approvalAlreadyConsumed = false;
  executionState: Record<string, unknown> = {};
  async connect() {
    return {
      query: async (sql: string, values: unknown[] = []) => {
        this.queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), values });
        if (/SELECT id, tenant_id, owner_id, execution_state, tenant_owner_id FROM candidate/.test(sql)) return { rows: this.returnTask ? [{
          id: TASK_ID, tenant_id: TENANT_ID, owner_id: 'creator-1', execution_state: this.executionState, tenant_owner_id: '11111111-1111-4111-8111-111111111111'
        }] : [] };
        if (/SELECT halted FROM owner_emergency_halt/.test(sql)) return { rows: this.hasHaltState ? [{ halted: this.halted }] : [] };
        if (/UPDATE action_approval_requests/.test(sql)) return { rows: this.approvalAlreadyConsumed ? [] : [{ approval_id: '33333333-3333-4333-8333-333333333333' }] };
        if (/SELECT approval_id, payload_hash/.test(sql)) return { rows: this.approvalAlreadyConsumed ? [{ approval_id: '33333333-3333-4333-8333-333333333333', payload_hash: 'a'.repeat(64) }] : [] };
        if (/UPDATE agent_tasks/.test(sql) && /LEASE_EXPIRED_MAX_ATTEMPTS/.test(sql)) return { rows: [] };
        if (/UPDATE agent_tasks/.test(sql) && /CASE WHEN attempts/.test(sql)) return { rows: [{ id: TASK_ID, owner_id: 'creator-1', status: 'retry_wait' }] };
        if (/UPDATE agent_tasks/.test(sql)) return { rows: [{
          id: TASK_ID, tenant_id: TENANT_ID, owner_id: 'creator-1', task_type: 'read_only',
          original_prompt: 'Read a report', normalized_task: null, payload: {},
          attempts: 1, max_attempts: 3, lease_owner: values[0], lease_expires_at: new Date(Date.now() + 120000).toISOString()
        }] };
        return { rows: [] };
      },
      release: () => undefined
    };
  }
}

test('worker claims only approved, non-null-tenant tasks with atomic SKIP LOCKED lease', async () => {
  const db = new WorkerDb();
  const task = await claimNextAgentTask('worker-a', { pool: db as any, leaseSeconds: 120, taskTypes: ['read_only'] });
  assert.equal(task?.id, TASK_ID);
  const claim = db.queries.find(x => /WITH candidate AS/.test(x.sql));
  assert.ok(claim);
  assert.match(claim!.sql, /tenant_id IS NOT NULL/);
  assert.match(claim!.sql, /JOIN app_tenants tenant ON tenant\.id = task\.tenant_id/);
  assert.match(claim!.sql, /FOR UPDATE OF task SKIP LOCKED/);
  assert.doesNotMatch(claim!.sql, /action_approval_requests/, 'RLS-protected approvals are checked only after Owner/tenant context is set.');
  assert.deepEqual(claim!.values, [['read_only']]);
  assert.ok(db.queries.some(x => /set_config\('app\.owner_id'/.test(x.sql) && /set_config\('app\.tenant_id'/.test(x.sql)));
  assert.ok(db.queries.some(x => /UPDATE action_approval_requests/.test(x.sql)));
  const haltCheck = db.queries.find(x => /SELECT halted FROM owner_emergency_halt/.test(x.sql));
  assert.ok(haltCheck);
  assert.deepEqual(haltCheck!.values, ['11111111-1111-4111-8111-111111111111']);
  const lease = db.queries.find(x => /UPDATE agent_tasks/.test(x.sql) && /lease_owner = \$1/.test(x.sql));
  assert.ok(lease);
  assert.deepEqual(lease!.values, ['worker-a', 120, TASK_ID, TENANT_ID]);
  assert.ok(db.queries.some(x => /INSERT INTO agent_task_events/.test(x.sql)));
});

test('worker returns no task and records no event when queue is empty', async () => {
  const db = new WorkerDb(); db.returnTask = false;
  assert.equal(await claimNextAgentTask('worker-a', { pool: db as any, taskTypes: ['read_only'] }), null);
  assert.equal(db.queries.some(x => /INSERT INTO agent_task_events/.test(x.sql)), false);
});

test('completion requires matching tenant, worker lease, running state and unexpired lease', async () => {
  const db = new WorkerDb();
  const completed = await completeLeasedAgentTask({
    taskId: TASK_ID, tenantId: TENANT_ID, workerId: 'worker-a', result: { summary: 'done' }
  }, { pool: db as any });
  assert.equal(completed, true);
  const update = db.queries.find(x => /UPDATE agent_tasks/.test(x.sql));
  assert.ok(update);
  assert.match(update!.sql, /tenant_id = \$2/);
  assert.match(update!.sql, /lease_owner = \$3/);
  assert.match(update!.sql, /lease_expires_at > NOW\(\)/);
  assert.equal(update!.values[1], TENANT_ID);
  assert.ok(db.queries.some(x => /INSERT INTO agent_task_events/.test(x.sql)));
});

test('worker failures schedule bounded retry and do not expose raw error text', async () => {
  const db = new WorkerDb();
  const result = await failLeasedAgentTask({
    taskId: TASK_ID, tenantId: TENANT_ID, workerId: 'worker-a',
    errorCode: 'PROVIDER_TIMEOUT', retryDelaySeconds: 999999
  }, { pool: db as any });
  assert.equal(result, 'retry_wait');
  const update = db.queries.find(x => /UPDATE agent_tasks/.test(x.sql));
  assert.ok(update);
  assert.equal(update!.values[1], TENANT_ID);
  assert.equal(update!.values[3], 3600);
  assert.equal(update!.values[4], 'PROVIDER_TIMEOUT');
});

test('invalid worker identity is rejected before touching the database', async () => {
  const db = new WorkerDb();
  await assert.rejects(() => claimNextAgentTask('worker id with spaces', { pool: db as any }), /Worker ID is invalid/);
  assert.equal(db.queries.length, 0);
});

test('expired final-attempt leases are terminalized rather than stranded forever', async () => {
  const db = new WorkerDb();
  await claimNextAgentTask('worker-a', { pool: db as any, taskTypes: ['read_only'] });
  const sweep = db.queries.find(x => /LEASE_EXPIRED_MAX_ATTEMPTS/.test(x.sql));
  assert.ok(sweep);
  assert.match(sweep!.sql, /tenant_id IS NOT NULL/);
  assert.match(sweep!.sql, /attempts >= max_attempts/);
  assert.ok(db.queries.some(x => /event_type, stage, status, message, details/.test(x.sql)));
});

test('lease renewal requires the current tenant, worker and unexpired lease', async () => {
  const db = new WorkerDb();
  assert.equal(await renewAgentTaskLease({
    taskId: TASK_ID, tenantId: TENANT_ID, workerId: 'worker-a', leaseSeconds: 9999
  }, { pool: db as any }), true);
  const update = db.queries.find(x => /UPDATE agent_tasks/.test(x.sql));
  assert.ok(update);
  assert.match(update!.sql, /tenant_id = \$2/);
  assert.match(update!.sql, /lease_owner = \$3/);
  assert.equal(update!.values[3], 900);
});


test('worker refuses to claim when no registered task types are supplied', async () => {
  const db = new WorkerDb();
  assert.equal(await claimNextAgentTask('worker-a', { pool: db as any }), null);
  assert.equal(db.queries.length, 0);
});

test('worker claim SQL is restricted to its explicit handler allowlist', async () => {
  const db = new WorkerDb();
  await claimNextAgentTask('worker-a', { pool: db as any, taskTypes: ['read_only', 'user_request'] });
  const claim = db.queries.find(x => /WITH candidate AS/.test(x.sql));
  assert.ok(claim);
  assert.match(claim!.sql, /task_type = ANY\(\$1::text\[\]\)/);
  assert.deepEqual(claim!.values[0], ['read_only', 'user_request']);
});


test('worker does not lease a task when the tenant Owner emergency halt is active', async () => {
  const db = new WorkerDb();
  db.halted = true;
  const task = await claimNextAgentTask('worker-a', { pool: db as any, taskTypes: ['read_only'] });
  assert.equal(task, null);
  assert.ok(db.queries.some(x => /SELECT halted FROM owner_emergency_halt/.test(x.sql)));
  assert.equal(db.queries.some(x => /INSERT INTO agent_task_events/.test(x.sql) && /'claimed'/.test(x.sql)), false);
});

test('worker fails closed when the tenant Owner emergency halt row is missing', async () => {
  const db = new WorkerDb();
  db.hasHaltState = false;
  const task = await claimNextAgentTask('worker-a', { pool: db as any, taskTypes: ['read_only'] });
  assert.equal(task, null);
  assert.equal(db.queries.some(x => /UPDATE agent_tasks/.test(x.sql) && /lease_owner = \$1/.test(x.sql)), false);
});


test('Runway submission checkpoint is tenant- and lease-scoped and stores no credentials', async () => {
  const db = new WorkerDb();
  const saved = await checkpointRunwayTask({
    taskId: TASK_ID, tenantId: TENANT_ID, workerId: 'worker-a', state: 'submitting'
  }, { pool: db as any });
  assert.equal(saved, true);
  const update = db.queries.find(x => /SET execution_state = execution_state/.test(x.sql));
  assert.ok(update);
  assert.match(update!.sql, /tenant_id = \$2/);
  assert.match(update!.sql, /lease_owner = \$3/);
  assert.match(update!.sql, /payload->>'module' = 'marketing_video'/);
  assert.match(String(update!.values[3]), /"runwaySubmissionState":"submitting"/);
  assert.doesNotMatch(String(update!.values[3]), /token|secret|password/i);
});

test('Runway provider task ID checkpoint validates opaque ID and reuses the same task lease', async () => {
  const db = new WorkerDb();
  const saved = await checkpointRunwayTask({
    taskId: TASK_ID, tenantId: TENANT_ID, workerId: 'worker-a',
    state: 'submitted', providerTaskId: 'runway-task-123'
  }, { pool: db as any });
  assert.equal(saved, true);
  const update = db.queries.find(x => /SET execution_state = execution_state/.test(x.sql));
  assert.ok(update);
  assert.match(String(update!.values[3]), /"runwayTaskId":"runway-task-123"/);
  await assert.rejects(() => checkpointRunwayTask({
    taskId: TASK_ID, tenantId: TENANT_ID, workerId: 'worker-a',
    state: 'submitted', providerTaskId: 'invalid task id'
  }, { pool: db as any }), /Runway provider task ID is invalid/);
});


test('consumed Owner approval resumes only the same checkpointed Runway task', async () => {
  const db = new WorkerDb();
  db.approvalAlreadyConsumed = true;
  db.executionState = { runwaySubmissionState: 'submitted', runwayTaskId: 'runway-task-123' };
  const task = await claimNextAgentTask('worker-a', { pool: db as any, taskTypes: ['media_generation'] });
  assert.equal(task?.id, TASK_ID);
  assert.ok(db.queries.some(x => /status='consumed' AND consumed_at IS NOT NULL AND expires_at>NOW\(\)/.test(x.sql)));
  assert.ok(db.queries.some(x => /UPDATE agent_tasks/.test(x.sql) && /lease_owner = \$1/.test(x.sql)));
});

test('ambiguous Runway submission without a durable provider ID is never reclaimed', async () => {
  const db = new WorkerDb();
  db.approvalAlreadyConsumed = true;
  db.executionState = { runwaySubmissionState: 'submitting' };
  const task = await claimNextAgentTask('worker-a', { pool: db as any, taskTypes: ['media_generation'] });
  assert.equal(task, null);
  assert.equal(db.queries.some(x => /UPDATE agent_tasks/.test(x.sql) && /lease_owner = \$1/.test(x.sql)), false);
});
