import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { getPostgresPool } from '../database.ts';
import { queueOwnerAuditLog } from './ownerAudit.ts';

type DbResult = { rows: any[]; rowCount?: number | null };
type DbClient = { query: (sql: string, values?: unknown[]) => Promise<DbResult>; release: () => void };
type DbPool = DbClient & { connect: () => Promise<DbClient> };
type Identity = { ownerId: string; tenantId: string; userId: string; role: 'owner'|'admin'|'member' };

export function hashPublicShareToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
export function createPublicShareToken(): string {
  return randomBytes(32).toString('base64url');
}
function identity(res: Response): Identity | null {
  const tenant = res.locals.tenantContext as { ownerId?: string; tenantId?: string; role?: Identity['role'] } | undefined;
  const session = res.locals.authSession as { id?: string } | undefined;
  if (!tenant?.ownerId || !tenant.tenantId || !session?.id || !tenant.role) return null;
  return { ownerId: tenant.ownerId, tenantId: tenant.tenantId, userId: session.id, role: tenant.role };
}
function poolOrNull(override?: DbPool | null): DbPool | null {
  return override === undefined ? getPostgresPool() as unknown as DbPool | null : override;
}
async function withTenant<T>(pool: DbPool, ctx: Identity, run: (client: DbClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.owner_id',$1,true), set_config('app.tenant_id',$2,true)", [ctx.ownerId, ctx.tenantId]);
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally { client.release(); }
}
function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !value.includes('\u0000');
}
function validHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch { return false; }
}

async function enqueueTask(client: DbClient, ctx: Identity, input: {
  taskType: 'automation'|'media_generation'|'integration';
  prompt: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
}) {
  const result = await client.query(
    `INSERT INTO agent_tasks
       (tenant_id, owner_id, idempotency_key, task_type, original_prompt, payload,
        status, requires_approval, priority, max_attempts)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,'waiting_approval',TRUE,100,
             CASE WHEN $4 = 'media_generation' AND $6::jsonb->>'module' = 'marketing_video' THEN 3 ELSE 1 END)
     ON CONFLICT (owner_id,idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING id,status,created_at`,
    [ctx.tenantId, ctx.userId, input.idempotencyKey, input.taskType, input.prompt, JSON.stringify(input.payload)]
  );
  if (result.rows[0]) return { ...result.rows[0], replay: false };
  const existing = await client.query(
    'SELECT id,status,created_at FROM agent_tasks WHERE owner_id=$1 AND tenant_id=$2 AND idempotency_key=$3 LIMIT 1',
    [ctx.userId, ctx.tenantId, input.idempotencyKey]
  );
  if (!existing.rows[0]) throw new Error('Idempotency record could not be resolved.');
  return { ...existing.rows[0], replay: true };
}

export function createPhase4ActiveServicesRouter(options: { pool?: DbPool | null } = {}) {
  const router = Router();
  const pool = poolOrNull(options.pool);
  const createAction = (path: string, taskType: 'automation'|'media_generation'|'integration', provider: string, module: string, action: string) => {
    router.post(path, async (req: Request, res: Response) => {
      const ctx = identity(res);
      if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
      if (!pool) return res.status(503).json({ status: 'blocked', code: 'DATABASE_UNAVAILABLE' });
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim() : '';
      const key = req.header('idempotency-key')?.trim() || randomUUID();
      if (!prompt || prompt.length > 12000 || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
        return res.status(400).json({ error: 'A valid prompt and idempotency key are required.' });
      }
      const actionProvider = module === 'post_automation' && req.body?.platform === 'youtube' ? 'youtube_data' : provider;
      const payload: Record<string, unknown> = {
        source: 'phase4_active_services', module, action, provider: actionProvider,
        summary: (summary || prompt).slice(0, 240),
        ...(module === 'marketing_video' ? {
          voiceoverText: validText(req.body?.voiceoverText, 5000) ? req.body.voiceoverText.trim() : prompt.slice(0, 5000),
          ...(validText(req.body?.voiceId, 64) ? { voiceId: req.body.voiceId.trim() } : {}),
          duration: Math.min(Math.max(Number(req.body?.duration) || 5, 5), 10),
          aspectRatio: ['16:9','9:16','1:1'].includes(req.body?.aspectRatio) ? req.body.aspectRatio : '16:9'
        } : {}),
        ...(module === 'post_automation' ? {
          platform: req.body?.platform,
          ...(validText(req.body?.videoUrl, 2048) && validHttpsUrl(req.body.videoUrl) ? { videoUrl: req.body.videoUrl } : {}),
          ...(validText(req.body?.imageUrl, 2048) && validHttpsUrl(req.body.imageUrl) ? { imageUrl: req.body.imageUrl } : {}),
          ...(validText(req.body?.caption, 5000) ? { caption: req.body.caption.trim() } : {}),
          ...(validText(req.body?.pageId, 128) ? { pageId: req.body.pageId } : {}),
          privacyStatus: ['private','unlisted','public'].includes(req.body?.privacyStatus) ? req.body.privacyStatus : 'private'
        } : {})
      };
      if (module === 'post_automation' && !['facebook_page','instagram','youtube'].includes(String(req.body?.platform))) {
        return res.status(400).json({ error: 'Supported platforms are facebook_page, instagram and youtube.' });
      }
      if (module === 'post_automation' && req.body?.platform === 'instagram' && !validHttpsUrl(req.body?.videoUrl) && !validHttpsUrl(req.body?.imageUrl)) {
        return res.status(409).json({ status: 'setup_required', code: 'MEDIA_ASSET_REQUIRED', message: 'A public HTTPS imageUrl or videoUrl asset is required before this Instagram post can be queued.' });
      }
      if (module === 'post_automation' && req.body?.platform === 'youtube' && !validHttpsUrl(req.body?.videoUrl)) {
        return res.status(400).json({ error: 'YouTube publishing requires a verified HTTPS video asset URL.' });
      }
      try {
        const task = await withTenant(pool, ctx, client => enqueueTask(client, ctx, {
          taskType, prompt, payload, idempotencyKey: key
        }));
        queueOwnerAuditLog({
          category: module === 'marketing_video' ? 'video' : module === 'post_automation' ? 'publishing' : 'autopilot',
          action: 'Phase 4 action queued for Owner approval',
          status: 'info',
          details: `Module: ${module}; provider: ${actionProvider}; task: ${task.id}; replay: ${task.replay}`
        });
        return res.status(task.replay ? 200 : 202).json({
          task: { id: task.id, status: task.status, createdAt: task.created_at },
          approvalRequired: true,
          idempotentReplay: task.replay
        });
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === '42P01' || code === '42703') return res.status(503).json({ status: 'blocked', code: 'PHASE4_SCHEMA_NOT_READY' });
        return res.status(503).json({ error: 'Action could not be durably queued. No external action was executed.' });
      }
    });
  };

  createAction('/customer-autopilot/run', 'automation', 'gemini', 'customer_autopilot', 'create_customer_plan');
  createAction('/customer-autopilot/guide', 'automation', 'gemini', 'customer_autopilot_guide', 'generate_helper_guide');
  createAction('/marketing-video/create', 'media_generation', 'runway', 'marketing_video', 'text_to_video');
  createAction('/post-automation/create', 'integration', 'meta_graph', 'post_automation', 'publish_post');

  router.get('/actions', async (req, res) => {
    const ctx = identity(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return res.status(503).json({ error: 'Action storage is unavailable.' });
    try {
      const rows = await withTenant(pool, ctx, client => client.query(
        `SELECT id,task_type,original_prompt,status,requires_approval,created_at,updated_at,completed_at,
                payload->>'module' AS module, payload->>'provider' AS provider, payload->>'platform' AS platform,
                payload->>'summary' AS summary, payload->>'videoUrl' AS video_url,
                payload->>'privacyStatus' AS privacy_status, result,last_error
           FROM agent_tasks
          WHERE tenant_id=$1 AND owner_id=$2 AND payload->>'source'='phase4_active_services'
          ORDER BY created_at DESC LIMIT 100`,
        [ctx.tenantId, ctx.userId]
      ));
      return res.json({ actions: rows.rows.map(row => ({
        id: row.id, type: row.module, provider: row.provider, platform: row.platform, status: row.status,
        prompt: row.original_prompt || row.summary || undefined, videoUrl: row.video_url || undefined,
        privacyStatus: row.privacy_status || 'private',
        requiresApproval: row.requires_approval, createdAt: row.created_at,
        updatedAt: row.updated_at, completedAt: row.completed_at,
        result: row.status === 'completed' ? row.result : undefined,
        error: row.last_error === 'SETUP_REQUIRED' ? 'setup_required: Configure the required Owner provider secret or media service.' : row.last_error ? 'Action failed. Review Owner audit logs.' : undefined
      })) });
    } catch {
      return res.status(503).json({ error: 'Action history is unavailable.' });
    }
  });

  router.post('/public-share/create', async (req, res) => {
    const ctx = identity(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return res.status(503).json({ error: 'Share storage is unavailable.' });
    const approvedPayload = req.body?.payload;
    if (!approvedPayload || approvedPayload.provider !== 'internal' || typeof approvedPayload !== 'object') return res.status(400).json({ error: 'The approved public-share payload is required.' });
    const title = validText(approvedPayload.title, 160) ? approvedPayload.title.trim() : '';
    const text = validText(approvedPayload.content?.text, 8000) ? approvedPayload.content.text.trim() : '';
    const link = approvedPayload.content?.url === undefined ? undefined : validHttpsUrl(approvedPayload.content.url) ? approvedPayload.content.url : null;
    if (!title || (!text && !link) || link === null) return res.status(400).json({ error: 'Provide an approved title and safe text or HTTPS URL.' });
    const token = createPublicShareToken();
    const tokenHash = hashPublicShareToken(token);
    const expiryHours = Math.min(Math.max(Number(approvedPayload.expiryHours) || 168, 1), 720);
    try {
      const saved = await withTenant(pool, ctx, client => client.query(
        `INSERT INTO phase4_public_share_links
           (tenant_id,owner_id,created_by,token_hash,title,content,expires_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,NOW()+make_interval(hours=>$7))
         RETURNING id,expires_at,created_at`,
        [ctx.tenantId,ctx.ownerId,ctx.userId,tokenHash,title,JSON.stringify({ text, ...(link ? { url: link } : {}) }),expiryHours]
      ));
      queueOwnerAuditLog({ category: 'security', action: 'Public share link created', status: 'success', details: `Share id: ${saved.rows[0].id}; expires: ${saved.rows[0].expires_at}`, executionHash: tokenHash });
      return res.status(201).json({ share: { id: saved.rows[0].id, token, path: '/share/' + token, expiresAt: saved.rows[0].expires_at } });
    } catch {
      return res.status(503).json({ error: 'Share link could not be saved.' });
    }
  });

  router.get('/public-share/list', async (_req, res) => {
    const ctx = identity(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return res.status(503).json({ error: 'Share storage is unavailable.' });
    try {
      const result = await withTenant(pool, ctx, client => client.query(
        `SELECT id,title,expires_at,revoked_at,created_at
           FROM phase4_public_share_links WHERE tenant_id=$1 AND owner_id=$2
          ORDER BY created_at DESC LIMIT 100`, [ctx.tenantId,ctx.ownerId]
      ));
      return res.json({ shares: result.rows });
    } catch { return res.status(503).json({ error: 'Share links are unavailable.' }); }
  });

  router.post('/public-share/:id/revoke', async (req, res) => {
    const ctx = identity(res);
    if (!ctx) return res.status(401).json({ error: 'Authenticated tenant context is required.' });
    if (!pool) return res.status(503).json({ error: 'Share storage is unavailable.' });
    try {
      const result = await withTenant(pool, ctx, client => client.query(
        `UPDATE phase4_public_share_links SET revoked_at=NOW()
          WHERE id=$1 AND tenant_id=$2 AND owner_id=$3 AND revoked_at IS NULL
          RETURNING id`, [req.params.id,ctx.tenantId,ctx.ownerId]
      ));
      if (!result.rows.length) return res.status(404).json({ error: 'Active share link not found.' });
      queueOwnerAuditLog({ category: 'security', action: 'Public share link revoked', status: 'success', details: `Share id: ${req.params.id}` });
      return res.json({ revoked: true, id: req.params.id });
    } catch { return res.status(503).json({ error: 'Share link could not be revoked.' }); }
  });

  return router;
}

export function createPublicShareReadRouter(options: { pool?: DbPool | null } = {}) {
  const router = Router();
  const pool = poolOrNull(options.pool);
  router.get('/:token', async (req, res) => {
    const token = typeof req.params.token === 'string' ? req.params.token : '';
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return res.status(404).json({ error: 'Share link not found.' });
    if (!pool) return res.status(503).json({ error: 'Share service is unavailable.' });
    try {
      const result = await pool.query(
        'SELECT * FROM resolve_phase4_public_share($1)', [hashPublicShareToken(token)]
      );
      if (!result.rows[0]) return res.status(404).json({ error: 'Share link is expired, revoked, or unavailable.' });
      return res.json({ share: result.rows[0] });
    } catch { return res.status(503).json({ error: 'Share service is unavailable.' }); }
  });
  return router;
}
