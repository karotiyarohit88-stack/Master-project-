import { createHash } from 'node:crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { getPostgresPool } from '../database.ts';

type DbClient = { query: (sql: string, values?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>; release: () => void };
type DbPool = DbClient & { connect: () => Promise<DbClient> };
type TenantContext = { tenantId: string; ownerId: string; role: 'owner' | 'admin' | 'member' };
type Session = { id: string };

const ACTIONS = new Set(['agent_task','code_proposal','autopilot','video_generation','publishing','external_impact','paid_spending']);
const COSTS = new Set(['free','paid','spending']);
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

export function createApprovalGatewayRouter(options: { pool?: DbPool | null } = {}) {
  const router = Router();
  const pool = options.pool === undefined ? getPostgresPool() as unknown as DbPool | null : options.pool;

  router.post('/approval-requests', async (req, res) => {
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const actionType = typeof req.body?.actionType === 'string' ? req.body.actionType : '';
    const costClass = typeof req.body?.costClass === 'string' ? req.body.costClass : '';
    const payload = req.body?.payload;
    if (!ACTIONS.has(actionType) || !COSTS.has(costClass) || !payload || typeof payload !== 'object' ||
        Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PAYLOAD_BYTES) {
      return res.status(400).json({ error: 'Invalid action type, cost class, or payload.' });
    }
    if (costClass !== 'free' && actionType !== 'paid_spending' && !['paid','spending'].includes(costClass)) {
      return res.status(400).json({ error: 'Paid and spending actions must be explicitly classified.' });
    }
    try {
      const result = await pool.query(
        `INSERT INTO action_approval_requests
          (tenant_id, owner_id, requested_by, action_type, cost_class, payload, payload_hash)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
         RETURNING approval_id, action_type, cost_class, status, expires_at, created_at`,
        [ctx.tenant.tenantId, ctx.tenant.ownerId, ctx.session.id, actionType, costClass, JSON.stringify(payload), approvalPayloadHash(payload)]
      );
      return res.status(201).json({ approval: result.rows[0] });
    } catch (error) {
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ error: 'Approval request could not be saved.' });
    }
  });

  router.get('/approval-requests', async (req, res) => {
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    try {
      const result = await pool.query(
        `UPDATE action_approval_requests SET status='expired', updated_at=NOW()
          WHERE tenant_id=$1 AND status='pending' AND expires_at <= NOW()`,
        [ctx.tenant.tenantId]
      );
      const list = await pool.query(
        `SELECT approval_id, requested_by, task_id, action_type, cost_class, status, approved_by,
                approved_at, expires_at, consumed_at, created_at
           FROM action_approval_requests WHERE tenant_id=$1
          ORDER BY created_at DESC LIMIT 100`,
        [ctx.tenant.tenantId]
      );
      return res.json({ approvals: list.rows });
    } catch (error) {
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ error: 'Approval history is unavailable.' });
    }
  });

  for (const decision of ['approve','reject'] as const) {
    router.post('/approval-requests/:approvalId/' + decision, async (req, res) => {
      const ctx = context(res);
      if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
      if (ctx.tenant.role !== 'owner' || ctx.session.id !== ctx.tenant.ownerId) {
        return res.status(403).json({ error: 'Only the authenticated Tenant Owner may approve or reject.' });
      }
      if (!pool) return unavailable(res);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const status = decision === 'approve' ? 'approved' : 'rejected';
        const result = await client.query(
          `UPDATE action_approval_requests
              SET status=$4, approved_by=CASE WHEN $4='approved' THEN $3::uuid ELSE NULL END,
                  approved_at=CASE WHEN $4='approved' THEN NOW() ELSE NULL END, updated_at=NOW()
            WHERE approval_id=$1 AND tenant_id=$2 AND status='pending' AND expires_at>NOW()
            RETURNING approval_id, action_type, cost_class, status, approved_at, expires_at`,
          [req.params.approvalId, ctx.tenant.tenantId, ctx.session.id, status]
        );
        if (!result.rows[0]) {
          await client.query('ROLLBACK');
          return res.status(409).json({ status: 'not_applied', error: 'Approval is expired, already decided, or not in this tenant.' });
        }
        if (result.rows[0].action_type === 'agent_task') {
          await client.query(
            `UPDATE agent_tasks task SET status='queued', approved_by=$2, approved_at=NOW(),
                    approval_request_id=$3, updated_at=NOW()
              FROM action_approval_requests approval
             WHERE approval.approval_id=$3 AND task.id=approval.task_id
               AND task.tenant_id=$1 AND task.status='waiting_approval'`,
            [ctx.tenant.tenantId, ctx.session.id, req.params.approvalId]
          );
        }
        await client.query('COMMIT');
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
    return path === '/project/apply-proposal' ||
      path === '/github/commit' ||
      path === '/autopilot/trigger/manual' ||
      path === '/automation/trigger' ||
      path === '/worker-agents/delegate' ||
      path === '/sheets/sync' ||
      path === '/research' ||
      path === '/video/generate-script' ||
      path === '/video/generate-voice' ||
      path === '/video/render' ||
      path === '/publishing/publish' ||
      path === '/publishing/publish-now' ||
      path === '/publishing/auto-post' ||
      path === '/aaksh/publishing/prepare' ||
      path.startsWith('/autopilot/webhook/') ||
      path === '/autopilot/content-pipeline/prepare' ||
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
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/webhook/.*
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/content-pipeline/prepare
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/workflows/[^/]+/run
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/executions/[^/]+/retry
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/aaksh/publishing/prepare
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/webhook/.*
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/content-pipeline/prepare
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/workflows/[^/]+/run
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/executions/[^/]+/retry
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
)
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/webhook/.*
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/content-pipeline/prepare
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/workflows/[^/]+/run
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/autopilot/executions/[^/]+/retry
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/worker-agents/delegate
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/sheets/sync
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/research
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
),
    new RegExp('^/project/apply-proposal$'),
    new RegExp('^/github/commit$'),
    new RegExp('^/autopilot/trigger/manual$'),
    new RegExp('^/automation/trigger$'),
    new RegExp('^/video/(generate-script|generate-voice|render)$'),
    new RegExp('^/publishing/(publish|publish-now|auto-post)$')
  ];
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!routes.some(route => route.test(req.path)) || req.method === 'GET' || req.method === 'HEAD') return next();
    const ctx = context(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return unavailable(res);
    const approvalId = req.header('x-approval-id') || (typeof req.body?.approvalId === 'string' ? req.body.approvalId : '');
    if (!approvalId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
      return res.status(403).json({ status: 'blocked', code: 'APPROVAL_REQUIRED', message: 'A valid single-use Owner approval is required.' });
    }
    const payload = req.body?.payload ?? req.body;
    const hash = approvalPayloadHash(payload);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const consumed = await client.query(
        `UPDATE action_approval_requests
            SET status='consumed', consumed_at=NOW(), updated_at=NOW()
          WHERE approval_id=$1 AND tenant_id=$2 AND owner_id=$3
            AND status='approved' AND expires_at>NOW() AND consumed_at IS NULL
            AND payload_hash=$4
          RETURNING approval_id, action_type, cost_class`,
        [approvalId, ctx.tenant.tenantId, ctx.tenant.ownerId, hash]
      );
      if (!consumed.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_INVALID_OR_REPLAYED', message: 'Approval is missing, expired, mismatched, or already consumed.' });
      }
      const requiredAction = req.path.includes('apply-proposal') ? 'code_proposal'
        : req.path.includes('/github/commit') ? 'external_impact'
        : req.path.includes('autopilot') || req.path.includes('automation') ? 'autopilot'
        : req.path.includes('/video/') ? 'video_generation'
        : req.path.includes('publishing') ? 'publishing' : 'external_impact';
      if (consumed.rows[0].action_type !== requiredAction &&
          !(consumed.rows[0].cost_class !== 'free' && consumed.rows[0].action_type === 'paid_spending')) {
        await client.query('ROLLBACK');
        return res.status(403).json({ status: 'blocked', code: 'APPROVAL_ACTION_MISMATCH' });
      }
      await client.query('COMMIT');
      return next();
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (missingTable(error)) return unavailable(res);
      return res.status(503).json({ status: 'blocked', code: 'APPROVAL_GATEWAY_ERROR' });
    } finally { client.release(); }
  };
}
