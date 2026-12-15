import { randomUUID } from 'node:crypto';
import { getPostgresPool } from './database.ts';

type QueryResult = { rows: any[] };
type WorkerClient = {
  query: (sql: string, values?: unknown[]) => Promise<QueryResult>;
  release: () => void;
};
type WorkerPool = { connect: () => Promise<WorkerClient> };

export type LeasedAgentTask = {
  id: string;
  tenant_id: string;
  owner_id: string;
  tenant_owner_id: string;
  task_type: string;
  original_prompt: string;
  normalized_task: string | null;
  payload: Record<string, unknown>;
  execution_state: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  lease_owner: string;
  lease_expires_at: string;
};

function requirePool(pool?: WorkerPool | null): WorkerPool {
  const activePool = pool === undefined ? getPostgresPool() as unknown as WorkerPool | null : pool;
  if (!activePool) throw new Error('Durable task database is not configured.');
  return activePool;
}

function validateWorkerId(workerId: string): string {
  const value = typeof workerId === 'string' ? workerId.trim() : '';
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(value)) throw new Error('Worker ID is invalid.');
  return value;
}

function validateTaskId(taskId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(taskId)) {
    throw new Error('Task ID is invalid.');
  }
  return taskId;
}

function validateTenantId(tenantId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new Error('Tenant ID is invalid.');
  }
  return tenantId;
}

async function rollback(client: WorkerClient) {
  try { await client.query('ROLLBACK'); } catch { /* preserve original failure */ }
}

/**
 * Atomically leases one eligible task. NULL-tenant legacy tasks and tasks
 * without a recorded human approval are never claimable.
 */
export async function claimNextAgentTask(
  workerIdInput: string,
  options: { leaseSeconds?: number; taskTypes?: string[]; pool?: WorkerPool | null } = {}
): Promise<LeasedAgentTask | null> {
  const workerId = validateWorkerId(workerIdInput);
  const taskTypes = Array.isArray(options.taskTypes) ? [...new Set(options.taskTypes)] : [];
  if (taskTypes.length === 0 || taskTypes.length > 32 || taskTypes.some(type => typeof type !== 'string' || !/^[a-z][a-z0-9_:-]{0,63}$/.test(type))) return null;
  const leaseSeconds = Math.min(Math.max(Math.floor(options.leaseSeconds ?? 120), 30), 900);
  const pool = requirePool(options.pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const exhausted = await client.query(
      `UPDATE agent_tasks
          SET status = 'failed',
              last_error = CASE WHEN execution_state->>'runwaySubmissionState' = 'submitting'
                AND NULLIF(execution_state->>'runwayTaskId','') IS NULL
                THEN 'PROVIDER_SUBMISSION_UNCERTAIN' ELSE 'LEASE_EXPIRED_MAX_ATTEMPTS' END,
              completed_at = NOW(), updated_at = NOW(), lease_owner = NULL, lease_expires_at = NULL
        WHERE tenant_id IS NOT NULL AND status = 'running'
          AND lease_expires_at <= NOW()
          AND (attempts >= max_attempts OR (execution_state->>'runwaySubmissionState' = 'submitting'
            AND NULLIF(execution_state->>'runwayTaskId','') IS NULL))
        RETURNING id, tenant_id, owner_id, attempts, last_error`
    );
    for (const task of exhausted.rows) {
      await client.query(
        `INSERT INTO agent_task_events
           (task_id, tenant_id, owner_id, event_type, stage, status, message, details)
         VALUES ($1, $2, $3, 'lease_expired', 'worker', 'failed', $4, $5::jsonb)`,
        [task.id, task.tenant_id, task.owner_id, 'Worker lease expired after the maximum attempt count.', JSON.stringify({ attempts: task.attempts, errorCode: task.last_error })]
      );
    }
    // Lock a bounded batch of candidate tasks, then check each tenant Owner's
    // halt state under that Owner's RLS context before leasing any task.
    const candidates = await client.query(
      `WITH candidate AS (
         SELECT task.id, task.tenant_id, task.owner_id, task.execution_state,
                tenant.owner_user_id AS tenant_owner_id
           FROM agent_tasks task
           JOIN app_tenants tenant ON tenant.id = task.tenant_id
          WHERE task.tenant_id IS NOT NULL
            AND task.task_type = ANY($1::text[])
            AND task.available_at <= NOW()
            AND task.attempts < task.max_attempts
            AND task.requires_approval = TRUE
            AND NOT (task.status = 'running' AND task.lease_expires_at <= NOW()
              AND task.execution_state->>'runwaySubmissionState' = 'submitting'
              AND NULLIF(task.execution_state->>'runwayTaskId','') IS NULL)
            AND (
              task.status IN ('queued', 'retry_wait')
              OR (task.status = 'running' AND task.lease_expires_at <= NOW())
            )
          ORDER BY task.priority ASC, task.available_at ASC, task.created_at ASC
          FOR UPDATE OF task SKIP LOCKED
          LIMIT 32
       )
       SELECT id, tenant_id, owner_id, execution_state, tenant_owner_id FROM candidate`,
      [taskTypes]
    );

    let task: LeasedAgentTask | undefined;
    for (const candidate of candidates.rows) {
      const tenantOwnerId = String(candidate.tenant_owner_id || '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tenantOwnerId)) {
        continue;
      }

      // owner_emergency_halt has FORCE ROW LEVEL SECURITY. Set the tenant
      // Owner context before reading it; missing state fails closed.
      await client.query("SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)", [tenantOwnerId, candidate.tenant_id]);
      const halt = await client.query(
        'SELECT halted FROM owner_emergency_halt WHERE owner_id = $1 LIMIT 1',
        [tenantOwnerId]
      );
      if (!halt.rows[0] || halt.rows[0].halted !== false) {
        await client.query(
          `INSERT INTO owner_audit_logs (owner_id, tenant_id, category, action, status, details)
           VALUES ($1, $2, 'security', 'Worker dispatch blocked by Emergency Halt', 'blocked', $3)`,
          [tenantOwnerId, candidate.tenant_id, 'Emergency Halt is active or its durable state is unavailable; task dispatch was skipped.']
        );
        continue;
      }

      // Consume the durable approval atomically before leasing; replay is impossible.
      let approvalConsumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE task_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND approval_id=(SELECT approval_request_id FROM agent_tasks WHERE id=$1 AND tenant_id=$2)
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash = encode(digest(convert_to(
              (SELECT task_type || E'\\n' || original_prompt || E'\\n' || payload::text
                 FROM agent_tasks WHERE id=$1 AND tenant_id=$2), 'UTF8'
            ), 'sha256'), 'hex')
          RETURNING approval_id, payload_hash`,
        [candidate.id, candidate.tenant_id, tenantOwnerId]
      );
      // A consumed approval may resume only this same immutable task. The
      // handler itself must reuse the durable provider task ID and never POST again.
      if (!approvalConsumed.rows[0]) {
        approvalConsumed = await client.query(
          `SELECT approval_id, payload_hash
             FROM action_approval_requests
            WHERE task_id=$1 AND tenant_id=$2 AND owner_id=$3
              AND approval_id=(SELECT approval_request_id FROM agent_tasks WHERE id=$1 AND tenant_id=$2)
              AND status='consumed' AND consumed_at IS NOT NULL AND expires_at>NOW()
              AND payload_hash = encode(digest(convert_to(
                (SELECT task_type || E'\\n' || original_prompt || E'\\n' || payload::text
                   FROM agent_tasks WHERE id=$1 AND tenant_id=$2), 'UTF8'
              ), 'sha256'), 'hex')
            LIMIT 1`,
          [candidate.id, candidate.tenant_id, tenantOwnerId]
        );
      }
      if (!approvalConsumed.rows[0]) continue;
      if (candidate.execution_state?.runwaySubmissionState === 'submitting' && !candidate.execution_state?.runwayTaskId) continue;

      const claimed = await client.query(
        `UPDATE agent_tasks task
            SET status = 'running',
                attempts = task.attempts + 1,
                lease_owner = $1,
                lease_expires_at = NOW() + make_interval(secs => $2),
                started_at = COALESCE(task.started_at, NOW()),
                updated_at = NOW()
          WHERE task.id = $3
            AND task.tenant_id = $4
            AND task.status IN ('queued', 'retry_wait', 'running')
            AND task.available_at <= NOW()
            AND task.attempts < task.max_attempts
          RETURNING task.id, task.tenant_id, task.owner_id, task.task_type,
                    task.original_prompt, task.normalized_task, task.payload, task.execution_state,
                    task.attempts, task.max_attempts, task.lease_owner,
                    task.lease_expires_at`,
        [workerId, leaseSeconds, candidate.id, candidate.tenant_id]
      );
      if (claimed.rows[0]) {
        // Approval consumption, audit record, and task lease share this transaction.
        await client.query(
          `INSERT INTO owner_audit_logs
             (owner_id, tenant_id, category, action, status, details, execution_hash)
           VALUES ($1, $2, 'approval', 'Worker consumed Owner approval', 'success', $3, $4)`,
          [tenantOwnerId, candidate.tenant_id, 'Owner approval remains bound to this immutable task; retries may resume only a checkpointed provider task and cannot create a new approval.', approvalConsumed.rows[0].payload_hash]
        );
        task = { ...claimed.rows[0], tenant_owner_id: tenantOwnerId } as LeasedAgentTask;
        break;
      }
    }
    if (!task) {
      await client.query('COMMIT');
      return null;
    }
    await client.query(
      `INSERT INTO agent_task_events
         (task_id, tenant_id, owner_id, event_type, stage, status, message, details)
       VALUES ($1, $2, $3, 'claimed', 'worker', 'running', $4, $5::jsonb)`,
      [task.id, task.tenant_id, task.owner_id, 'A worker acquired a time-limited task lease.', JSON.stringify({ workerId, attempt: task.attempts })]
    );
    await client.query('COMMIT');
    return task;
  } catch (error) {
    await rollback(client);
    throw error;
  } finally {
    client.release();
  }
}

export async function completeLeasedAgentTask(
  input: { taskId: string; tenantId: string; workerId: string; result: Record<string, unknown> },
  options: { pool?: WorkerPool | null } = {}
): Promise<boolean> {
  const taskId = validateTaskId(input.taskId);
  const tenantId = validateTenantId(input.tenantId);
  const workerId = validateWorkerId(input.workerId);
  if (!input.result || typeof input.result !== 'object' || Array.isArray(input.result) ||
      Buffer.byteLength(JSON.stringify(input.result), 'utf8') > 64 * 1024) {
    throw new Error('Task result must be a JSON object no larger than 64 KB.');
  }
  const pool = requirePool(options.pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE agent_tasks
          SET status = 'completed', result = $4::jsonb, completed_at = NOW(),
              updated_at = NOW(), lease_owner = NULL, lease_expires_at = NULL
        WHERE id = $1 AND tenant_id = $2 AND lease_owner = $3
          AND status = 'running' AND lease_expires_at > NOW()
        RETURNING id, owner_id`,
      [taskId, tenantId, workerId, JSON.stringify(input.result)]
    );
    if (!updated.rows[0]) {
      await client.query('ROLLBACK');
      return false;
    }
    await client.query(
      `INSERT INTO agent_task_events
         (task_id, tenant_id, owner_id, event_type, stage, status, message, details)
       VALUES ($1, $2, $3, 'completed', 'worker', 'completed', $4, $5::jsonb)`,
      [taskId, tenantId, updated.rows[0].owner_id, 'Worker recorded successful task completion.', JSON.stringify({ workerId })]
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await rollback(client);
    throw error;
  } finally {
    client.release();
  }
}

export async function renewAgentTaskLease(
  input: { taskId: string; tenantId: string; workerId: string; leaseSeconds?: number },
  options: { pool?: WorkerPool | null } = {}
): Promise<boolean> {
  const taskId = validateTaskId(input.taskId);
  const tenantId = validateTenantId(input.tenantId);
  const workerId = validateWorkerId(input.workerId);
  const leaseSeconds = Math.min(Math.max(Math.floor(input.leaseSeconds ?? 120), 30), 900);
  const pool = requirePool(options.pool);
  const result = await pool.connect().then(async client => {
    try {
      return await client.query(
        `UPDATE agent_tasks
            SET lease_expires_at = NOW() + make_interval(secs => $4), updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2 AND lease_owner = $3
            AND status = 'running' AND lease_expires_at > NOW()
          RETURNING id`,
        [taskId, tenantId, workerId, leaseSeconds]
      );
    } finally { client.release(); }
  });
  return Boolean(result.rows[0]);
}

export async function failLeasedAgentTask(
  input: { taskId: string; tenantId: string; workerId: string; errorCode?: string; retryDelaySeconds?: number },
  options: { pool?: WorkerPool | null } = {}
): Promise<'retry_wait' | 'failed' | 'lease_lost'> {
  const taskId = validateTaskId(input.taskId);
  const tenantId = validateTenantId(input.tenantId);
  const workerId = validateWorkerId(input.workerId);
  const errorCode = typeof input.errorCode === 'string' && /^[A-Z0-9_:-]{1,64}$/.test(input.errorCode)
    ? input.errorCode : 'WORKER_ERROR';
  const retryDelaySeconds = Math.min(Math.max(Math.floor(input.retryDelaySeconds ?? 30), 1), 3600);
  const pool = requirePool(options.pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(
      `UPDATE agent_tasks
          SET status = CASE WHEN attempts < max_attempts AND $5 <> 'SETUP_REQUIRED'
                AND NOT (execution_state->>'runwaySubmissionState' = 'submitting'
                  AND NULLIF(execution_state->>'runwayTaskId','') IS NULL)
                THEN 'retry_wait' ELSE 'failed' END,
              available_at = CASE WHEN attempts < max_attempts AND $5 <> 'SETUP_REQUIRED'
                AND NOT (execution_state->>'runwaySubmissionState' = 'submitting'
                  AND NULLIF(execution_state->>'runwayTaskId','') IS NULL)
                THEN NOW() + make_interval(secs => $4) ELSE available_at END,
              last_error = CASE WHEN execution_state->>'runwaySubmissionState' = 'submitting'
                  AND NULLIF(execution_state->>'runwayTaskId','') IS NULL
                THEN 'PROVIDER_SUBMISSION_UNCERTAIN' ELSE $5 END,
              completed_at = CASE WHEN attempts < max_attempts AND $5 <> 'SETUP_REQUIRED'
                AND NOT (execution_state->>'runwaySubmissionState' = 'submitting'
                  AND NULLIF(execution_state->>'runwayTaskId','') IS NULL)
                THEN NULL ELSE NOW() END,
              updated_at = NOW(), lease_owner = NULL, lease_expires_at = NULL
        WHERE id = $1 AND tenant_id = $2 AND lease_owner = $3
          AND status = 'running' AND lease_expires_at > NOW()
        RETURNING id, owner_id, status`,
      [taskId, tenantId, workerId, retryDelaySeconds, errorCode]
    );
    if (!updated.rows[0]) {
      await client.query('ROLLBACK');
      return 'lease_lost';
    }
    const status = updated.rows[0].status as 'retry_wait' | 'failed';
    await client.query(
      `INSERT INTO agent_task_events
         (task_id, tenant_id, owner_id, event_type, stage, status, message, details)
       VALUES ($1, $2, $3, 'worker_failed', 'worker', $4, $5, $6::jsonb)`,
      [taskId, tenantId, updated.rows[0].owner_id, status, status === 'retry_wait' ? 'Worker failed; task scheduled for a bounded retry.' : 'Worker failed; retry limit reached.', JSON.stringify({ workerId, errorCode, retryDelaySeconds })]
    );
    await client.query('COMMIT');
    return status;
  } catch (error) {
    await rollback(client);
    throw error;
  } finally {
    client.release();
  }
}

export async function checkpointRunwayTask(
  input: { taskId: string; tenantId: string; workerId: string; state: 'submitting' | 'submitted'; providerTaskId?: string },
  options: { pool?: WorkerPool | null } = {}
): Promise<boolean> {
  const taskId = validateTaskId(input.taskId);
  const tenantId = validateTenantId(input.tenantId);
  const workerId = validateWorkerId(input.workerId);
  if (input.state === 'submitted' &&
      (typeof input.providerTaskId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(input.providerTaskId))) {
    throw new Error('Runway provider task ID is invalid.');
  }
  const patch = input.state === 'submitting'
    ? { runwaySubmissionState: 'submitting' }
    : { runwaySubmissionState: 'submitted', runwayTaskId: input.providerTaskId };
  const pool = requirePool(options.pool);
  const client = await pool.connect();
  try {
    const updated = await client.query(
      `UPDATE agent_tasks
          SET execution_state = execution_state || $4::jsonb, updated_at = NOW()
        WHERE id = $1 AND tenant_id = $2 AND lease_owner = $3
          AND status = 'running' AND lease_expires_at > NOW()
          AND task_type = 'media_generation'
          AND payload->>'source' = 'phase4_active_services'
          AND payload->>'module' = 'marketing_video'
          AND payload->>'provider' = 'runway'
          AND (execution_state->>'runwayTaskId' IS NULL OR execution_state->>'runwayTaskId' = $5)
        RETURNING id`,
      [taskId, tenantId, workerId, JSON.stringify(patch), input.providerTaskId || null]
    );
    return Boolean(updated.rows[0]);
  } finally { client.release(); }
}

export function createAgentWorkerId(prefix = 'master-project-worker'): string {
  return `${prefix}:${randomUUID()}`;
}
