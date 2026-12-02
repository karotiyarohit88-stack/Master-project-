import { createHash } from 'node:crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { getPostgresPool } from '../database.ts';
import { queueOwnerAuditLog } from './ownerAudit.ts';

type DbClient = { query: (sql: string, values?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>; release: () => void };
type DbPool = DbClient & { connect: () => Promise<DbClient> };
type TenantContext = { tenantId: string; ownerId: string; role: 'owner' | 'admin' | 'member' };
type Session = { id: string };

const ACTIONS = new Set(['agent_task','code_proposal','autopilot','video_generation','publishing','external_impact','paid_spending','public_share']);
const KNOWN_PROVIDERS = new Set(['gemini','google','openai','brave','runway','elevenlabs','meta_graph','n8n','youtube','google_sheets','sheets','github','publishing_webhook','internal','none']);
const KNOWN_PAID_TASKS = new Set(['user_request','code_change','research','automation','media_generation','integration','video_generation','publishing','external_impact']);
const MAX_PAYLOAD_BYTES = 64 * 1024;

function context(res: Response) {
  const tenant = res.locals.tenantContext as TenantContext | undefined;
  const session = res.locals.authSession as Session | undefined;
  return tenant && session ? { tenant, session } : null;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
export function approvalPayloadHash(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
function missingTable(error: unknown) {
  const code = (error as { code?: string })?.code;
  return code === '42P01' || code === '42703';
}
function unavailable(res: Response) {
  return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_UNAVAILABLE', message: 'Approval storage is unavailable; execution is blocked.' });
}
async function setTenantRlsContext(client: DbClient, ownerId: string, tenantId: string) {
  await client.query(
    "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
    [ownerId, tenantId]
  );
}
function recordApprovalAudit(req: Request, categoryAction: string, status: 'success'|'warning'|'blocked'|'info', details: string, hash?: string) {
  // The production server always mounts OwnerAudit middleware before this router.
  // Unit tests may mount the gateway alone; in that case there is no request audit context.
  try {
    queueOwnerAuditLog({
      category: 'approval',
      action: categoryAction,
      status,
      details,
      executionHash: hash,
      ip: req.ip
    });
  } catch { /* production audit middleware is mandatory and covered by integration tests */ }
}
function providersFrom(value: unknown, output: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) providersFrom(item, output);
    return output;
  }
  if (!value || typeof value !== 'object') return output;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key.toLowerCase().replace(/[_-]/g, '').includes('provider')) {
      if (typeof child !== 'string') output.push('__invalid__');
      else if (child.trim()) output.push(child.trim().toLowerCase().replace(/[ -]+/g, '_'));
    }
    providersFrom(child, output);
  }
  return output;
}
function containsSensitiveKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsSensitiveKey);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value as Record<string, unknown>).some(([key, child]) =>
    /^(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|secrets|cookie|credential|private[_-]?key)$/i.test(key) ||
    containsSensitiveKey(child)
  );
}
export function classifyApprovalCost(actionType: string, payload: Record<string, any>): 'free'|'paid'|'spending'|null {
  const providers = providersFrom(payload);
  if (providers.some(provider => !KNOWN_PROVIDERS.has(provider))) return null;
  if (actionType === 'public_share') return providers.length === 1 && providers[0] === 'internal' ? 'free' : null;
  if (actionType === 'code_proposal') return providers.some(provider => !['internal','none'].includes(provider)) ? 'paid' : 'free';
  if (actionType === 'agent_task') {
    const taskType = typeof payload.taskType === 'string' ? payload.taskType : '';
    if (taskType === 'read_only') return 'free';
    if (taskType === 'integration' && providers.length === 1 && ['meta_graph','youtube_data'].includes(providers[0])) return 'free';
    if (KNOWN_PAID_TASKS.has(taskType)) return 'paid';
    return null;
  }
  if (actionType === 'paid_spending') {
    const estimate = payload.estimatedCostInr;
    if (!providers.length || providers.some(provider => ['internal','none'].includes(provider)) ||
        typeof estimate !== 'number' || !Number.isFinite(estimate) || estimate <= 0) return null;
    return 'spending';
  }
  if (['autopilot','video_generation','publishing','external_impact'].includes(actionType)) {
    if (!providers.length || providers.some(provider => ['internal','none'].includes(provider))) return null;
    return 'paid';
  }
  return null;
}

export function createApprovalGatewayRouter(options: { pool?: DbPool | null } = {}) {
  const router = Router();
  const pool = options.pool === undefined ? getPostgresPool() as unknown as DbPool | null : options.pool;

  router.post('/approval-requests', async (req, res) => {
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const actionType = typeof req.body?.actionType === 'string' ? req.body.actionType : '';
    const payload = req.body?.payload;
    if (!ACTIONS.has(actionType) || !payload || typeof payload !== 'object' || Array.isArray(payload) ||
        containsSensitiveKey(payload) || Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
      recordApprovalAudit(req, 'Approval request blocked: invalid input', 'blocked', 'Invalid action type or payload shape.');
      return res.status(400).json({ error: 'Invalid action type or payload.' });
    }
    // Client-supplied costClass is deliberately ignored. The server owns the cost policy.
    const costClass = classifyApprovalCost(actionType, payload);
    if (!costClass) {
      recordApprovalAudit(req, 'Approval request blocked: unclassified provider or cost', 'blocked', 'Unknown provider or action cost classification; request was not stored.', approvalPayloadHash(payload));
      return res.status(403).json({ status: 'blocked', code: 'UNKNOWN_PROVIDER_OR_COST', message: 'Unknown provider or cost category. The request is blocked until the server policy explicitly classifies it.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await setTenantRlsContext(client, ctx.tenant.ownerId, ctx.tenant.tenantId);
      const result = await client.query(
        `INSERT INTO action_approval_requests
          (tenant_id, owner_id, requested_by, action_type, cost_class, payload, payload_hash)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
         RETURNING approval_id, action_type, cost_class, status, expires_at, created_at`,
        [ctx.tenant.tenantId, ctx.tenant.ownerId, ctx.session.id, actionType, costClass, JSON.stringify(payload), approvalPayloadHash(payload)]
      );
      await client.query('COMMIT');
      recordApprovalAudit(req, 'Approval request created', 'info', `Action type: ${actionType}; cost class: ${costClass}; awaiting Owner decision.`, approvalPayloadHash(payload));
      return res.status(201).json({ approval: result.rows[0] });
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ error: 'Approval request could not be saved.' });
    } finally { client.release(); }
  });

  router.get('/approval-requests', async (req, res) => {
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await setTenantRlsContext(client, ctx.tenant.ownerId, ctx.tenant.tenantId);
      const expired = await client.query(
        `UPDATE action_approval_requests SET status='expired', updated_at=NOW()
          WHERE tenant_id=$1 AND owner_id=$2 AND status='pending' AND expires_at <= NOW()
          RETURNING action_type, payload_hash`,
        [ctx.tenant.tenantId, ctx.tenant.ownerId]
      );
      const list = await client.query(
        `SELECT approval_id, requested_by, task_id, action_type, cost_class, status, approved_by,
                approved_at, rejected_by, rejected_at, expires_at, consumed_at, created_at,
                LEFT(COALESCE(payload->>'summary',''), 240) AS summary,
                COALESCE(payload->>'provider', payload->>'providerName', payload->>'modelProvider') AS provider,
                NULLIF(payload->>'estimatedCostInr','') AS estimated_cost_inr
           FROM action_approval_requests WHERE tenant_id=$1 AND owner_id=$2
          ORDER BY created_at DESC LIMIT 100`,
        [ctx.tenant.tenantId, ctx.tenant.ownerId]
      );
      await client.query('COMMIT');
      for (const item of expired.rows) recordApprovalAudit(req, 'Approval request expired', 'warning', `Action type: ${item.action_type}; approval window elapsed.`, item.payload_hash);
      return res.json({ approvals: list.rows, permissions: { canDecide: ctx.tenant.role === 'owner' && ctx.session.id === ctx.tenant.ownerId } });
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ error: 'Approval history is unavailable.' });
    } finally { client.release(); }
  });

  for (const decision of ['approve','reject'] as const) {
    router.post('/approval-requests/:approvalId/' + decision, async (req, res) => {
      const ctx = context(res);
      if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
      if (ctx.tenant.role !== 'owner' || ctx.session.id !== ctx.tenant.ownerId) {
        recordApprovalAudit(req, 'Approval decision blocked: non-Owner', 'blocked', 'Only the authenticated Tenant Owner may approve or reject.');
        return res.status(403).json({ error: 'Only the authenticated Tenant Owner may approve or reject.' });
      }
      if (!pool) return unavailable(res);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await setTenantRlsContext(client, ctx.tenant.ownerId, ctx.tenant.tenantId);
        const status = decision === 'approve' ? 'approved' : 'rejected';
        const result = await client.query(
          `UPDATE action_approval_requests
              SET status=$4, approved_by=CASE WHEN $4='approved' THEN $3::uuid ELSE NULL END,
                  approved_at=CASE WHEN $4='approved' THEN NOW() ELSE NULL END,
                  rejected_by=CASE WHEN $4='rejected' THEN $3::uuid ELSE NULL END,
                  rejected_at=CASE WHEN $4='rejected' THEN NOW() ELSE NULL END, updated_at=NOW()
            WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3 AND status='pending' AND expires_at>NOW()
            RETURNING approval_id, action_type, cost_class, status, approved_at, expires_at, payload_hash`,
          [req.params.approvalId, ctx.tenant.tenantId, ctx.session.id, status]
        );
        if (!result.rows[0]) {
          await client.query('ROLLBACK');
          recordApprovalAudit(req, 'Approval decision blocked: expired or replayed', 'blocked', 'Request was expired, already decided, or outside the active tenant.');
          return res.status(409).json({ status: 'not_applied', error: 'Approval is expired, already decided, or not in this tenant.' });
        }
        if (result.rows[0].action_type === 'agent_task') {
          await client.query(
            `UPDATE agent_tasks task
                SET status=$4,
                    approved_by=CASE WHEN $4='queued' THEN $2::text ELSE NULL END,
                    approved_at=CASE WHEN $4='queued' THEN NOW() ELSE NULL END,
                    completed_at=CASE WHEN $4='rejected' THEN NOW() ELSE NULL END,
                    approval_request_id=$3, updated_at=NOW()
              FROM action_approval_requests approval
             WHERE approval.approval_id=$3 AND task.id=approval.task_id
               AND task.tenant_id=$1 AND task.status='waiting_approval'`,
            [ctx.tenant.tenantId, ctx.session.id, req.params.approvalId, decision === 'approve' ? 'queued' : 'rejected']
          );
        }
        await client.query('COMMIT');
        recordApprovalAudit(req, decision === 'approve' ? 'Approval request approved' : 'Approval request rejected', decision === 'approve' ? 'success' : 'warning', `Action type: ${result.rows[0].action_type}; cost class: ${result.rows[0].cost_class}; execution was not claimed.`, result.rows[0].payload_hash);
        return res.json({ approval: result.rows[0], approved: decision === 'approve', executed: false });
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        if (missingTable(error)) return unavailable(res);
        return res.status(503).json({ error: 'Approval decision could not be recorded.' });
      } finally { client.release(); }
    });
  }
  return router;
}

export function createApprovalExecutionGuard(options: { pool?: DbPool | null; routes?: RegExp[] } = {}) {
  const pool = options.pool === undefined ? getPostgresPool() as unknown as DbPool | null : options.pool;
  const isProtectedPath = (path: string) => {
    if (options.routes) return options.routes.some(route => route.test(path));
    return path === '/phase4/public-share/create' ||
      path === '/project/apply-proposal' ||
      path === '/github/commit' ||
      path === '/autopilot/trigger/manual' ||
      path === '/automation/trigger' ||
      path === '/worker-agents/delegate' ||
      path === '/sheets/sync' ||
      path === '/research' ||
      path === '/accounting/payout-requests' ||
      path === '/autopilot/safety' ||
      path === '/autopilot/config' ||
      /^\/accounting\/payout-requests\/[^/]+\/approve$/.test(path) ||
      path === '/video/generate-script' ||
      path === '/video/generate-voice' ||
      path === '/video/render' ||
      path === '/publishing/publish' ||
      path === '/publishing/publish-now' ||
      path === '/publishing/auto-post' ||
      path.startsWith('/autopilot/webhook/') ||
      path === '/autopilot/content-pipeline/prepare' ||
      path === '/autopilot/workflows' ||
      path === '/autopilot/queue' ||
      /^\/autopilot\/queue\/[^/]+\/resume$/.test(path) ||
      /^\/autopilot\/workflows\/[^/]+\/toggle$/.test(path) ||
      /^\/autopilot\/executions\/[^/]+\/(approve|retry)$/.test(path) ||
      /^\/autopilot\/workflows\/[^/]+\/run$/.test(path) ||
      /^\/autopilot\/executions\/[^/]+\/retry$/.test(path) ||
      /^\/tasks\/[^/]+\/execute$/.test(path);
  };
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!isProtectedPath(req.path) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      recordApprovalAudit(req, 'Protected action blocked: approval missing', 'blocked', 'A valid single-use Owner approval was not supplied.');
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const requiredAction = req.path.includes('public-share') ? 'public_share'
      : req.path.includes('apply-proposal') ? 'code_proposal'
      : req.path.includes('/research') || req.path.includes('accounting') ? 'paid_spending'
      : req.path.includes('/github/commit') ? 'external_impact'
      : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
      : req.path.includes('/video/') ? 'video_generation'
      : req.path.includes('publishing') ? 'publishing' : 'external_impact';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await setTenantRlsContext(client, ctx.tenant.ownerId, ctx.tenant.tenantId);
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class, payload_hash`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        recordApprovalAudit(req, 'Protected action blocked: invalid or replayed approval', 'blocked', 'Approval was missing, expired, mismatched, or already consumed.', hash);
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        recordApprovalAudit(req, 'Protected action blocked: action mismatch', 'blocked', 'Approval action type did not match the protected endpoint.', hash);
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      recordApprovalAudit(req, 'Protected action approval consumed', 'success', `Action type: ${consumed.rows[0].action_type}; cost class: ${consumed.rows[0].cost_class}; downstream executor response will determine outcome.`, hash);
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
