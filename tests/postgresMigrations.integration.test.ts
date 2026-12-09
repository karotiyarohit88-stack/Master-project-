import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createAuthGuards, createAuthRouter, createCsrfMutationGuard, verifyPassword } from '../auth.ts';
import { createAgentTaskRouter } from '../taskQueue.ts';
import { createUnifiedWorkspaceRouter } from '../unifiedWorkspaces.ts';
import { createApprovalGatewayRouter, createApprovalExecutionGuard } from '../server/approvalGateway.ts';
import { importAakshLegacyData } from '../scripts/importAakshLegacyData.ts';
import assert from 'node:assert/strict';
import {
  applyPendingPostgresMigrations,
  ensureCoreAuthSchema,
  closePostgresPool,
  getPostgresMigrationStatus,
  getPostgresPool,
  checkPostgresConnection
} from '../database.ts';

const enabled = process.env.RUN_POSTGRES_INTEGRATION === 'true';
type Row = Record<string, any>;


function readCookie(setCookie: string, name: string): string {
  const match = setCookie.match(new RegExp('(?:^|, )' + name + '=([^;]+)'));
  if (!match) throw new Error('Missing session cookie ' + name);
  return decodeURIComponent(match[1]);
}

async function runLegacyImportE2E(pool: any) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'aaksh-legacy-import-'));
  const userId = randomUUID();
  const taskId = randomUUID();
  const postId = randomUUID();
  const commentId = randomUUID();
  const password = 'LegacyAakshPassword!234';
  const salt = randomBytes(16).toString('hex');
  const digest = scryptSync(password, salt, 64).toString('hex');
  const legacyPasswordHash = 'scrypt' + '$' + salt + '$' + digest;
  const createdAt = new Date().toISOString();
  try {
    await writeFile(path.join(dataDir, 'users.json'), JSON.stringify([{
      id: userId, name: 'Legacy AAKSH User', email: 'legacy-aaksh@example.test',
      emailVerified: true, passwordHash: legacyPasswordHash, createdAt
    }]));
    await writeFile(path.join(dataDir, 'work-tasks.json'), JSON.stringify([{
      id: taskId, ownerId: userId, platform: 'website', category: 'seo',
      title: 'Legacy SEO task', description: 'Imported for review',
      status: 'planned', approvalStatus: 'approved', audit: [], createdAt, updatedAt: createdAt
    }]));
    await writeFile(path.join(dataDir, 'social-posts.json'), JSON.stringify([{
      id: postId, authorId: userId, text: 'Legacy social post', likes: [userId],
      comments: [{ id: commentId, authorId: userId, text: 'Legacy comment', createdAt }],
      createdAt, updatedAt: createdAt
    }]));

    const preview = await importAakshLegacyData({ pool, dataDir, dryRun: true });
    assert.equal(preview.usersImported, 1);
    assert.equal(preview.tasksImported, 1);
    assert.equal(preview.postsImported, 1);
    assert.equal(preview.likesImported, 1);
    assert.equal(preview.commentsImported, 1);
    const absent = await pool.query('SELECT id FROM app_users WHERE id = $1', [userId]);
    assert.equal(absent.rows.length, 0, 'Dry-run must not persist imported identities.');

    const applied = await importAakshLegacyData({ pool, dataDir, dryRun: false });
    assert.equal(applied.dryRun, false);
    assert.equal(applied.usersImported, 1);
    const replay = await importAakshLegacyData({ pool, dataDir, dryRun: false });
    assert.equal(replay.usersImported, 0);
    assert.equal(replay.tasksImported, 0);
    assert.equal(replay.postsImported, 0);

    const user = await pool.query('SELECT id, password_hash FROM app_users WHERE id = $1', [userId]);
    assert.equal(user.rows.length, 1);
    assert.equal(await verifyPassword(password, user.rows[0].password_hash), true);

    const tenant = await pool.query('SELECT id FROM app_tenants WHERE owner_user_id = $1', [userId]);
    assert.equal(tenant.rows.length, 1);
    const task = await pool.query(
      `SELECT status, requires_approval, approved_by, payload
         FROM agent_tasks WHERE tenant_id = $1 AND owner_id = $2`,
      [tenant.rows[0].id, userId]
    );
    assert.equal(task.rows.length, 1);
    assert.equal(task.rows[0].status, 'waiting_approval');
    assert.equal(task.rows[0].requires_approval, true);
    assert.equal(task.rows[0].approved_by, null, 'Legacy approval is not trusted or carried forward.');
    assert.equal(task.rows[0].payload.legacy.approvalStatus, 'approved');

    const post = await pool.query(
      'SELECT id FROM aaksh_social_posts WHERE id = $1 AND tenant_id = $2',
      [postId, tenant.rows[0].id]
    );
    const likes = await pool.query('SELECT post_id FROM aaksh_social_likes WHERE post_id = $1', [postId]);
    const comments = await pool.query('SELECT id FROM aaksh_social_comments WHERE post_id = $1', [postId]);
    assert.equal(post.rows.length, 1);
    assert.equal(likes.rows.length, 1);
    assert.equal(comments.rows.length, 1);
    const sessions = await pool.query('SELECT id FROM app_sessions WHERE user_id = $1', [userId]);
    assert.equal(sessions.rows.length, 0, 'Legacy sessions are intentionally not imported; users must sign in again.');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM agent_tasks WHERE tenant_id = $1', [tenant.rows[0].id]);
      await client.query('DELETE FROM aaksh_social_posts WHERE tenant_id = $1', [tenant.rows[0].id]);
      await client.query('DELETE FROM app_tenant_memberships WHERE user_id = $1', [userId]);
      await client.query('DELETE FROM app_tenants WHERE id = $1', [tenant.rows[0].id]);
      await client.query('DELETE FROM app_users WHERE id = $1', [userId]);
      await client.query('COMMIT');
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { /* preserve cleanup error */ }
      throw error;
    } finally { client.release(); }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function runUnifiedPostgresE2E(pool: any) {
  const sentCodes: string[] = [];
  const adminToken = 'ci-only-owner-bootstrap-token-at-least-32-characters';
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter({
    pool,
    adminToken,
    otpPepper: 'ci-only-otp-pepper-value-at-least-32-characters',
    sendOtp: async (_email, code) => { sentCodes.push(code); }
  }));
  const guards = createAuthGuards({ pool });
  app.use('/api', guards.requireSession, createCsrfMutationGuard(guards.requireCsrf));
  app.use('/api', guards.requireTenantMembership);
  app.use('/api', createApprovalGatewayRouter({ pool }));
  app.use('/api', createApprovalExecutionGuard({ pool }));
  app.use('/api/tasks', guards.requireTenantMembership, createAgentTaskRouter({ pool }));
  const routers = createUnifiedWorkspaceRouter({
    pool,
    dispatchPublishing: async ({ task }) => ({ externalPostId: 'ci-provider-post-' + task.id })
  });
  app.use('/api/aaksh', guards.requireTenantMembership, routers.aaksh);
  app.use('/api/aaksh/social', guards.requireTenantMembership, routers.social);
  app.use('/api/publishing', guards.requireTenantMembership, routers.publishing);

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No E2E test server port');
  const base = 'http://127.0.0.1:' + address.port;
  let userId = '';
  try {
    const bootstrap = await fetch(base + '/api/auth/bootstrap-owner', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-aaksh-admin-token': adminToken },
      body: JSON.stringify({ email: 'master-e2e@example.test', password: 'MasterE2EPassword!234', displayName: 'Master E2E Owner' })
    });
    assert.equal(bootstrap.status, 202);
    const bootstrapBody = await bootstrap.json() as any;
    const ownerCreated = await fetch(base + '/api/auth/verify-otp', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ challengeToken: bootstrapBody.challengeToken, otp: sentCodes.at(-1) })
    });
    assert.equal(ownerCreated.status, 200);

    const login = await fetch(base + '/api/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'master-e2e@example.test', password: 'MasterE2EPassword!234' })
    });
    assert.equal(login.status, 202);
    const loginBody = await login.json() as any;
    const verified = await fetch(base + '/api/auth/verify-otp', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ challengeToken: loginBody.challengeToken, otp: sentCodes.at(-1) })
    });
    assert.equal(verified.status, 200);
    const verifiedBody = await verified.json() as any;
    const setCookie = verified.headers.get('set-cookie') || '';
    const cookies = 'aaksh_session=' + readCookie(setCookie, 'aaksh_session') +
      '; aaksh_csrf=' + readCookie(setCookie, 'aaksh_csrf');
    const headers = { cookie: cookies, origin: base, 'x-csrf-token': verifiedBody.csrfToken, 'content-type': 'application/json' };

    const me = await fetch(base + '/api/auth/me', { headers: { cookie: cookies } });
    assert.equal(me.status, 200);
    userId = (await me.json() as any).user.id;

    const phase3ApprovalResponse = await fetch(base + '/api/approval-requests', {
      method: 'POST', headers,
      body: JSON.stringify({ actionType: 'code_proposal', costClass: 'spending', payload: { summary: 'RLS integration check' } })
    });
    assert.equal(phase3ApprovalResponse.status, 201);
    const phase3Approval = (await phase3ApprovalResponse.json() as any).approval;
    assert.equal(phase3Approval.cost_class, 'free', 'Server policy must ignore client-supplied costClass.');
    const tenantRow = await pool.query('SELECT id FROM app_tenants WHERE owner_user_id = $1', [userId]);
    const rlsClient = await pool.connect();
    const rlsRole = 'phase3_rls_' + randomUUID().replace(/-/g, '');
    try {
      await rlsClient.query('BEGIN');
      await rlsClient.query(`CREATE ROLE ${rlsRole} NOLOGIN`);
      await rlsClient.query(`GRANT SELECT ON action_approval_requests TO ${rlsRole}`);
      await rlsClient.query(`SET LOCAL ROLE ${rlsRole}`);
      const hiddenWithoutContext = await rlsClient.query(
        'SELECT approval_id FROM action_approval_requests WHERE approval_id = $1', [phase3Approval.approval_id]
      );
      assert.equal(hiddenWithoutContext.rows.length, 0, 'FORCE RLS must hide approvals without transaction-local identity.');
      await rlsClient.query("SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
        ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', tenantRow.rows[0].id]);
      const hiddenWrongOwner = await rlsClient.query(
        'SELECT approval_id FROM action_approval_requests WHERE approval_id = $1', [phase3Approval.approval_id]
      );
      assert.equal(hiddenWrongOwner.rows.length, 0, 'FORCE RLS must reject a mismatched Owner identity.');
      await rlsClient.query("SELECT set_config('app.owner_id', $1, true)", [userId]);
      const visibleForOwner = await rlsClient.query(
        'SELECT approval_id FROM action_approval_requests WHERE approval_id = $1', [phase3Approval.approval_id]
      );
      assert.equal(visibleForOwner.rows.length, 1, 'The correct Owner/tenant context can access its own approval.');
      await rlsClient.query('RESET ROLE');
      await rlsClient.query(`DROP OWNED BY ${rlsRole}`);
      await rlsClient.query(`DROP ROLE ${rlsRole}`);
      await rlsClient.query('COMMIT');
    } catch (error) {
      try { await rlsClient.query('ROLLBACK'); } catch {}
      throw error;
    } finally { rlsClient.release(); }

    const aakshTaskResponse = await fetch(base + '/api/aaksh/work/tasks', {
      method: 'POST', headers,
      body: JSON.stringify({ platform: 'website', category: 'seo', title: 'PostgreSQL E2E task', description: 'Must use the Master tenant queue.' })
    });
    assert.equal(aakshTaskResponse.status, 201);
    const aakshTask = (await aakshTaskResponse.json() as any).task;
    assert.equal(aakshTask.status, 'awaiting_approval');

    const masterQueue = await fetch(base + '/api/tasks', { headers: { cookie: cookies } });
    assert.equal(masterQueue.status, 200);
    const masterQueueBody = await masterQueue.json() as any;
    assert.ok(masterQueueBody.tasks.some((task: any) => task.id === aakshTask.id));

    const taskApproval = await fetch(base + '/api/tasks/' + aakshTask.id + '/approve', {
      method: 'POST', headers
    });
    assert.equal(taskApproval.status, 200);
    assert.equal((await taskApproval.json() as any).executionStarted, false);

    const publishingDraftResponse = await fetch(base + '/api/aaksh/publishing/prepare', {
      method: 'POST', headers,
      body: JSON.stringify({ topic: 'Shared publishing E2E', platform: 'youtube' })
    });
    assert.equal(publishingDraftResponse.status, 201);
    const publishingDraft = (await publishingDraftResponse.json() as any).task;
    const publishingApproval = await fetch(base + '/api/publishing/approve', {
      method: 'POST', headers, body: JSON.stringify({ postId: publishingDraft.id })
    });
    assert.equal(publishingApproval.status, 200);
    const publishApprovalRequest = await fetch(base + '/api/approval-requests', {
      method: 'POST', headers,
      body: JSON.stringify({ actionType: 'publishing', costClass: 'paid', payload: { postId: publishingDraft.id, provider: 'youtube' } })
    });
    assert.equal(publishApprovalRequest.status, 201);
    const publishApproval = (await publishApprovalRequest.json() as any).approval;
    const publishDecision = await fetch(base + '/api/approval-requests/' + publishApproval.approval_id + '/approve', {
      method: 'POST', headers
    });
    assert.equal(publishDecision.status, 200);
    const publish = await fetch(base + '/api/publishing/publish', {
      method: 'POST', headers,
      body: JSON.stringify({ postId: publishingDraft.id, payload: { postId: publishingDraft.id, provider: 'youtube' }, approvalId: publishApproval.approval_id })
    });
    assert.equal(publish.status, 200);
    assert.equal((await publish.json() as any).post.status, 'published');

    const socialPost = await fetch(base + '/api/aaksh/social/posts', {
      method: 'POST', headers, body: JSON.stringify({ text: 'Shared PostgreSQL social E2E' })
    });
    assert.equal(socialPost.status, 201);
    const feed = await fetch(base + '/api/aaksh/social/feed', { headers: { cookie: cookies } });
    assert.equal(feed.status, 200);
    assert.ok((await feed.json() as any).posts.some((post: any) => post.text === 'Shared PostgreSQL social E2E'));
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (userId) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('DELETE FROM agent_tasks WHERE tenant_id IN (SELECT id FROM app_tenants WHERE owner_user_id = $1)', [userId]);
        await client.query('DELETE FROM aaksh_social_posts WHERE tenant_id IN (SELECT id FROM app_tenants WHERE owner_user_id = $1)', [userId]);
        await client.query('DELETE FROM app_tenant_memberships WHERE user_id = $1', [userId]);
        await client.query('DELETE FROM app_tenants WHERE owner_user_id = $1', [userId]);
        await client.query('DELETE FROM app_users WHERE id = $1', [userId]);
        await client.query('COMMIT');
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch { /* preserve cleanup error */ }
        throw error;
      } finally { client.release(); }
    }
  }
}


async function runMessagingSecurityPostgresE2E(client: any, tenantAId: string, tenantBId: string, userAId: string, userBId: string) {
  const activeRecipient = await client.query(`INSERT INTO app_users (email,password_hash,display_name,role,status,email_verified_at) VALUES ($1,$2,'Active recipient','member','active',NOW()) RETURNING id`, ['msg-active-'+randomUUID()+'@example.test','z'.repeat(64)]);
  const inactiveUser = await client.query(`INSERT INTO app_users (email,password_hash,display_name,role,status,email_verified_at) VALUES ($1,$2,'Inactive participant','member','active',NOW()) RETURNING id`, ['msg-inactive-'+randomUUID()+'@example.test','w'.repeat(64)]);
  await client.query(`INSERT INTO app_tenant_memberships (tenant_id,user_id,membership_role,status) VALUES ($1,$2,'member','active'),($1,$3,'member','active')`, [tenantAId,activeRecipient.rows[0].id,inactiveUser.rows[0].id]);
  const app=express(); app.use(express.json());
  app.use((req,res,next)=>{ const tenantId=req.header('x-test-tenant')||tenantAId; const userId=req.header('x-test-user')||userAId; res.locals.authSession={id:userId,role:'member'}; res.locals.tenantContext={tenantId,ownerId:tenantId===tenantAId?userAId:userBId,role:'member'}; next(); });
  const routers=createUnifiedWorkspaceRouter({pool:{query:(sql:string,values?:unknown[])=>client.query(sql,values)} as any});
  app.use('/api/aaksh/social',routers.social);
  const server=app.listen(0,'127.0.0.1'); await new Promise<void>(resolve=>server.once('listening',resolve));
  const address=server.address(); if(!address||typeof address==='string') throw new Error('No messaging PostgreSQL test port');
  const base='http://127.0.0.1:'+address.port; const headers={'content-type':'application/json','x-test-tenant':tenantAId,'x-test-user':userAId};
  try {
    const created=await fetch(base+'/api/aaksh/social/messages/conversations',{method:'POST',headers,body:JSON.stringify({recipientUserId:activeRecipient.rows[0].id})});
    assert.equal(created.status,201); const conversationId=(await created.json() as any).conversation.id;
    const send=()=>fetch(base+'/api/aaksh/social/messages/conversations/'+conversationId+'/messages',{method:'POST',headers:{...headers,'idempotency-key':'pg-real-msg-001'},body:JSON.stringify({text:'Original message body'})});
    assert.equal((await send()).status,201); const replay=await send(); assert.equal(replay.status,200); assert.equal((await replay.json() as any).idempotentReplay,true);
    const conflict=await fetch(base+'/api/aaksh/social/messages/conversations/'+conversationId+'/messages',{method:'POST',headers:{...headers,'idempotency-key':'pg-real-msg-001'},body:JSON.stringify({text:'Different body'})}); assert.equal(conflict.status,409);
    await client.query(`INSERT INTO aaksh_social_conversation_participants (tenant_id,conversation_id,user_id) VALUES ($1,$2,$3)`,[tenantAId,conversationId,inactiveUser.rows[0].id]);
    await client.query(`UPDATE app_tenant_memberships SET status='revoked' WHERE tenant_id=$1 AND user_id=$2`,[tenantAId,inactiveUser.rows[0].id]);
    const inactive={...headers,'x-test-user':inactiveUser.rows[0].id};
    for(const [path,method,body] of [['/messages','GET',undefined],['/messages','POST',{text:'blocked'}],['/read','POST',undefined]] as const) {
      const response=await fetch(base+'/api/aaksh/social/messages/conversations/'+conversationId+path,{method,headers:inactive,...(body?{body:JSON.stringify(body)}:{})});
      if (method === 'GET') {
        assert.equal(response.status,200,'Inactive member history should be empty without revealing conversation data.');
        assert.deepEqual((await response.json() as any).messages,[]);
      } else {
        assert.equal(response.status,404,'Inactive member mutation must be denied: '+method+' '+path);
      }
    }
    const tenantB={...headers,'x-test-tenant':tenantBId,'x-test-user':userBId};
    const foreign=await fetch(base+'/api/aaksh/social/messages/conversations/'+conversationId+'/messages',{headers:tenantB});
    assert.equal(foreign.status,200); assert.deepEqual((await foreign.json() as any).messages,[]);
    const foreignSend=await fetch(base+'/api/aaksh/social/messages/conversations/'+conversationId+'/messages',{method:'POST',headers:tenantB,body:JSON.stringify({text:'cross tenant'})}); assert.equal(foreignSend.status,404);
    const foreignRead=await fetch(base+'/api/aaksh/social/messages/conversations/'+conversationId+'/read',{method:'POST',headers:tenantB}); assert.equal(foreignRead.status,404);
  } finally { await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve())); }
}

test('PostgreSQL migrations apply cleanly and tenant/task records remain isolated', { skip: !enabled }, async () => {
  assert.equal(process.env.RUN_DB_MIGRATIONS, 'true', 'Integration job must explicitly enable migrations for its disposable database.');
  const connection = await checkPostgresConnection();
  assert.equal(connection.connected, true, connection.error || 'PostgreSQL connection failed.');

  const migrationResult = await applyPendingPostgresMigrations();
  await ensureCoreAuthSchema();
  const coreTables = await getPostgresPool()!.query(`
    SELECT table_name FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = ANY($1::text[])
  `, [['app_users', 'app_sessions', 'app_invitations', 'app_tenants', 'app_tenant_memberships', 'app_email_otp_challenges']]);
  assert.deepEqual(
    coreTables.rows.map((row: Row) => row.table_name).sort(),
    ['app_email_otp_challenges', 'app_invitations', 'app_sessions', 'app_tenant_memberships', 'app_tenants', 'app_users'].sort(),
    'Core authentication and workspace tables must exist after the idempotent startup schema bootstrap.'
  );
  const status = await getPostgresMigrationStatus();
  const required = [
    '20261114_001_agent_task_queue.sql',
    '20261114_002_application_auth.sql',
    '20261116_003_email_otp_challenges.sql',
    '20261117_001_app_secrets.sql',
    '20261118_001_tenant_identity.sql',
    '20261118_002_invitation_tenant_scope.sql',
    '20261118_003_agent_task_tenant_scope.sql',
    '20261118_004_agent_task_rejection.sql',
    '20261118_005_aaksh_social_tenant_scope.sql',
    '20261119_001_owner_audit_logs.sql',
    '20261119_002_owner_operational_records.sql',
    '20261119_003_autopilot_record_types.sql',
    '20261119_004_owner_emergency_halt.sql',
    '20261119_005_owner_tenant_secrets.sql',
    '20261119_006_tenant_knowledge_documents.sql',
    '20261125_001_agent_schedules.sql',
    '20261209_001_aaksh_social_messages.sql'
  ];
  assert.equal(status.migrationTableExists, true);
  for (const migration of required) assert.ok(status.appliedMigrations.includes(migration), 'Missing migration ' + migration);
  assert.ok(migrationResult.applied.length + migrationResult.alreadyApplied.length >= required.length);

  const pool = getPostgresPool();
  assert.ok(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const userA = await client.query(
      `INSERT INTO app_users (email, password_hash, display_name, role, status, email_verified_at)
       VALUES ($1, $2, 'Tenant A Owner', 'owner', 'active', NOW()) RETURNING id`,
      ['tenant-a-' + randomUUID() + '@example.test', 'x'.repeat(64)]
    );
    const userB = await client.query(
      `INSERT INTO app_users (email, password_hash, display_name, role, status, email_verified_at)
       VALUES ($1, $2, 'Tenant B Owner', 'owner', 'active', NOW()) RETURNING id`,
      ['tenant-b-' + randomUUID() + '@example.test', 'y'.repeat(64)]
    );
    const tenantA = await client.query(
      `INSERT INTO app_tenants (display_name, owner_user_id) VALUES ('Tenant A', $1) RETURNING id`,
      [userA.rows[0].id]
    );
    const tenantB = await client.query(
      `INSERT INTO app_tenants (display_name, owner_user_id) VALUES ('Tenant B', $1) RETURNING id`,
      [userB.rows[0].id]
    );

    const auditSecurity = await client.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'owner_audit_logs'`
    );
    assert.equal(auditSecurity.rows.length, 1);
    assert.equal(auditSecurity.rows[0].relrowsecurity, true);
    assert.equal(auditSecurity.rows[0].relforcerowsecurity, true);

    const auditForeignKey = await client.query(
      `SELECT pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = 'public.owner_audit_logs'::regclass
          AND contype = 'f'`
    );
    assert.ok(auditForeignKey.rows.some((row: Row) => row.definition.includes('(tenant_id, owner_id)')));

    await client.query(
      "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
      [userA.rows[0].id, tenantA.rows[0].id]
    );
    await client.query(
      `INSERT INTO owner_audit_logs (owner_id, tenant_id, category, action, status, details)
       VALUES ($1, $2, 'security', 'Tenant A audit event', 'info', 'Tenant A only')`,
      [userA.rows[0].id, tenantA.rows[0].id]
    );
    await client.query(
      "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
      [userB.rows[0].id, tenantB.rows[0].id]
    );
    await client.query(
      `INSERT INTO owner_audit_logs (owner_id, tenant_id, category, action, status, details)
       VALUES ($1, $2, 'security', 'Tenant B audit event', 'info', 'Tenant B only')`,
      [userB.rows[0].id, tenantB.rows[0].id]
    );

    await client.query(
      "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
      [userA.rows[0].id, tenantA.rows[0].id]
    );
    const auditA = await client.query(
      'SELECT action FROM owner_audit_logs WHERE owner_id = $1 AND tenant_id = $2',
      [userA.rows[0].id, tenantA.rows[0].id]
    );
    await client.query(
      "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
      [userB.rows[0].id, tenantB.rows[0].id]
    );
    const auditB = await client.query(
      'SELECT action FROM owner_audit_logs WHERE owner_id = $1 AND tenant_id = $2',
      [userB.rows[0].id, tenantB.rows[0].id]
    );
    assert.deepEqual(auditA.rows.map((row: Row) => row.action), ['Tenant A audit event']);
    assert.deepEqual(auditB.rows.map((row: Row) => row.action), ['Tenant B audit event']);

    const operationalSecurity = await client.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'owner_operational_records'`
    );
    assert.equal(operationalSecurity.rows.length, 1);
    assert.equal(operationalSecurity.rows[0].relrowsecurity, true);
    assert.equal(operationalSecurity.rows[0].relforcerowsecurity, true);

    await client.query(
      "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
      [userA.rows[0].id, tenantA.rows[0].id]
    );
    await client.query(
      `INSERT INTO owner_operational_records (owner_id, tenant_id, record_type, record_id, payload)
       VALUES ($1, $2, 'video_job', 'video-a', '{"id":"video-a","status":"queued"}'::jsonb)`,
      [userA.rows[0].id, tenantA.rows[0].id]
    );
    await client.query(
      "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
      [userB.rows[0].id, tenantB.rows[0].id]
    );
    await client.query(
      `INSERT INTO owner_operational_records (owner_id, tenant_id, record_type, record_id, payload)
       VALUES ($1, $2, 'video_job', 'video-b', '{"id":"video-b","status":"queued"}'::jsonb)`,
      [userB.rows[0].id, tenantB.rows[0].id]
    );
    await client.query(
      "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
      [userA.rows[0].id, tenantA.rows[0].id]
    );
    const recordsA = await client.query(
      'SELECT record_id FROM owner_operational_records WHERE owner_id = $1 AND tenant_id = $2 AND record_type = $3',
      [userA.rows[0].id, tenantA.rows[0].id, 'video_job']
    );
    await client.query(
      "SELECT set_config('app.owner_id', $1, true), set_config('app.tenant_id', $2, true)",
      [userB.rows[0].id, tenantB.rows[0].id]
    );
    const recordsB = await client.query(
      'SELECT record_id FROM owner_operational_records WHERE owner_id = $1 AND tenant_id = $2 AND record_type = $3',
      [userB.rows[0].id, tenantB.rows[0].id, 'video_job']
    );
    assert.deepEqual(recordsA.rows.map((row: Row) => row.record_id), ['video-a']);
    assert.deepEqual(recordsB.rows.map((row: Row) => row.record_id), ['video-b']);

    const haltSecurity = await client.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'owner_emergency_halt'`
    );
    assert.equal(haltSecurity.rows.length, 1);
    assert.equal(haltSecurity.rows[0].relrowsecurity, true);
    assert.equal(haltSecurity.rows[0].relforcerowsecurity, true);

    // Owner bootstrap trigger creates durable independent halt rows for each Owner.
    await client.query(
      "SELECT set_config('app.owner_id', $1, true)",
      [userA.rows[0].id]
    );
    const haltRowsA = await client.query('SELECT owner_id, halted FROM owner_emergency_halt WHERE owner_id = $1', [userA.rows[0].id]);
    assert.equal(haltRowsA.rows.length, 1);
    assert.equal(haltRowsA.rows[0].owner_id, userA.rows[0].id);
    assert.equal(haltRowsA.rows[0].halted, false);
    await client.query(
      'UPDATE owner_emergency_halt SET halted = TRUE, reason = $2 WHERE owner_id = $1',
      [userA.rows[0].id, 'Tenant A incident']
    );
    await client.query(
      "SELECT set_config('app.owner_id', $1, true)",
      [userB.rows[0].id]
    );
    const haltRowsB = await client.query('SELECT owner_id, halted FROM owner_emergency_halt WHERE owner_id = $1', [userB.rows[0].id]);
    assert.equal(haltRowsB.rows.length, 1);
    assert.equal(haltRowsB.rows[0].owner_id, userB.rows[0].id);
    assert.equal(haltRowsB.rows[0].halted, false);
    await client.query(
      "SELECT set_config('app.owner_id', $1, true)",
      [userA.rows[0].id]
    );
    const haltAAfterUpdate = await client.query(
      'SELECT halted, reason FROM owner_emergency_halt WHERE owner_id = $1',
      [userA.rows[0].id]
    );
    assert.equal(haltAAfterUpdate.rows[0].halted, true);
    assert.equal(haltAAfterUpdate.rows[0].reason, 'Tenant A incident');

    const secretSecurity = await client.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'app_secrets'`
    );
    assert.equal(secretSecurity.rows.length, 1);
    assert.equal(secretSecurity.rows[0].relrowsecurity, true);
    assert.equal(secretSecurity.rows[0].relforcerowsecurity, true);
    await client.query(
      `INSERT INTO app_secrets
        (id, owner_id, tenant_id, name, provider, masked_preview, ciphertext, nonce, auth_tag)
       VALUES
        ($1, $2, $3, 'Tenant A Search Key', 'search', 'abc...xyz', 'cipher-a', 'nonce-a', 'tag-a'),
        ($4, $5, $6, 'Tenant B Search Key', 'search', 'def...uvw', 'cipher-b', 'nonce-b', 'tag-b')`,
      [randomUUID(), userA.rows[0].id, tenantA.rows[0].id, randomUUID(), userB.rows[0].id, tenantB.rows[0].id]
    );
    const secretRowsA = await client.query(
      'SELECT name FROM app_secrets WHERE owner_id = $1 AND tenant_id = $2 AND revoked_at IS NULL',
      [userA.rows[0].id, tenantA.rows[0].id]
    );
    const secretRowsB = await client.query(
      'SELECT name FROM app_secrets WHERE owner_id = $1 AND tenant_id = $2 AND revoked_at IS NULL',
      [userB.rows[0].id, tenantB.rows[0].id]
    );
    assert.deepEqual(secretRowsA.rows.map((row: Row) => row.name), ['Tenant A Search Key']);
    assert.deepEqual(secretRowsB.rows.map((row: Row) => row.name), ['Tenant B Search Key']);

    const knowledgeSecurity = await client.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'tenant_knowledge_documents'`
    );
    assert.equal(knowledgeSecurity.rows.length, 1);
    assert.equal(knowledgeSecurity.rows[0].relrowsecurity, true);
    assert.equal(knowledgeSecurity.rows[0].relforcerowsecurity, true);
    await client.query(
      `INSERT INTO tenant_knowledge_documents (owner_id, tenant_id, title, source, content)
       VALUES
        ($1, $2, 'Tenant A RAG document', 'owner_upload', 'Tenant A private vectorless knowledge corpus'),
        ($3, $4, 'Tenant B RAG document', 'owner_upload', 'Tenant B confidential billing corpus')`,
      [userA.rows[0].id, tenantA.rows[0].id, userB.rows[0].id, tenantB.rows[0].id]
    );
    const ragA = await client.query(
      `SELECT title FROM tenant_knowledge_documents
        WHERE owner_id = $1 AND tenant_id = $2
          AND search_vector @@ plainto_tsquery('simple', $3)`,
      [userA.rows[0].id, tenantA.rows[0].id, 'private knowledge']
    );
    const ragB = await client.query(
      'SELECT title FROM tenant_knowledge_documents WHERE owner_id = $1 AND tenant_id = $2',
      [userB.rows[0].id, tenantB.rows[0].id]
    );
    assert.deepEqual(ragA.rows.map((row: Row) => row.title), ['Tenant A RAG document']);
    assert.deepEqual(ragB.rows.map((row: Row) => row.title), ['Tenant B RAG document']);

    const scheduleSecurity = await client.query(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'agent_schedules'`
    );
    assert.equal(scheduleSecurity.rows.length, 1);
    assert.equal(scheduleSecurity.rows[0].relrowsecurity, true);
    assert.equal(scheduleSecurity.rows[0].relforcerowsecurity, true);
    await client.query(
      `INSERT INTO agent_schedules
        (tenant_id,owner_id,title,original_prompt,recurrence_type,timezone,daily_time,next_run_at)
       VALUES
        ($1,$2,'Tenant A morning schedule','Read project status','daily','Asia/Kolkata','09:00',NOW()+interval '1 day'),
        ($3,$4,'Tenant B schedule','Read project status','interval','Asia/Kolkata',NULL,NOW()+interval '6 hours')`,
      [tenantA.rows[0].id,userA.rows[0].id,tenantB.rows[0].id,userB.rows[0].id]
    );
    await client.query("SELECT set_config('app.owner_id',$1,true),set_config('app.tenant_id',$2,true)", [userA.rows[0].id,tenantA.rows[0].id]);
    const schedulesA = await client.query('SELECT title FROM agent_schedules WHERE tenant_id=$1 AND owner_id=$2', [tenantA.rows[0].id,userA.rows[0].id]);
    await client.query("SELECT set_config('app.owner_id',$1,true),set_config('app.tenant_id',$2,true)", [userB.rows[0].id,tenantB.rows[0].id]);
    const schedulesB = await client.query('SELECT title FROM agent_schedules WHERE tenant_id=$1 AND owner_id=$2', [tenantB.rows[0].id,userB.rows[0].id]);
    assert.deepEqual(schedulesA.rows.map((row: Row) => row.title), ['Tenant A morning schedule']);
    assert.deepEqual(schedulesB.rows.map((row: Row) => row.title), ['Tenant B schedule']);

    // Verify AutoPilot and Accounting record types are durable and tenant-isolated.
    await client.query(
      `INSERT INTO owner_operational_records (owner_id, tenant_id, record_type, record_id, payload)
       VALUES
       ($1, $2, 'autopilot_workflow', 'workflow-a', '{"id":"workflow-a","name":"Tenant A workflow"}'::jsonb),
       ($1, $2, 'workflow_execution', 'execution-a', '{"id":"execution-a","status":"waiting_approval"}'::jsonb),
       ($1, $2, 'verified_earning', 'earning-a', '{"id":"earning-a","status":"verified","taxableAmount":1000}'::jsonb),
       ($1, $2, 'payout_request', 'payout-a', '{"id":"payout-a","status":"pending_owner_approval"}'::jsonb),
       ($3, $4, 'autopilot_workflow', 'workflow-b', '{"id":"workflow-b","name":"Tenant B workflow"}'::jsonb),
       ($3, $4, 'workflow_execution', 'execution-b', '{"id":"execution-b","status":"waiting_approval"}'::jsonb),
       ($3, $4, 'verified_earning', 'earning-b', '{"id":"earning-b","status":"verified","taxableAmount":2000}'::jsonb),
       ($3, $4, 'payout_request', 'payout-b', '{"id":"payout-b","status":"pending_owner_approval"}'::jsonb)`,
      [userA.rows[0].id, tenantA.rows[0].id, userB.rows[0].id, tenantB.rows[0].id]
    );
    for (const recordType of ['autopilot_workflow', 'workflow_execution', 'verified_earning', 'payout_request']) {
      const aRows = await client.query(
        'SELECT record_id FROM owner_operational_records WHERE owner_id = $1 AND tenant_id = $2 AND record_type = $3 ORDER BY record_id',
        [userA.rows[0].id, tenantA.rows[0].id, recordType]
      );
      const bRows = await client.query(
        'SELECT record_id FROM owner_operational_records WHERE owner_id = $1 AND tenant_id = $2 AND record_type = $3 ORDER BY record_id',
        [userB.rows[0].id, tenantB.rows[0].id, recordType]
      );
      assert.deepEqual(aRows.rows.map((row: Row) => row.record_id), [recordType === 'autopilot_workflow' ? 'workflow-a' : recordType === 'workflow_execution' ? 'execution-a' : recordType === 'verified_earning' ? 'earning-a' : 'payout-a']);
      assert.deepEqual(bRows.rows.map((row: Row) => row.record_id), [recordType === 'autopilot_workflow' ? 'workflow-b' : recordType === 'workflow_execution' ? 'execution-b' : recordType === 'verified_earning' ? 'earning-b' : 'payout-b']);
    }
    await client.query(
      `INSERT INTO app_tenant_memberships (tenant_id, user_id, membership_role)
       VALUES ($1, $2, 'owner'), ($3, $4, 'owner')`,
      [tenantA.rows[0].id, userA.rows[0].id, tenantB.rows[0].id, userB.rows[0].id]
    );

    await runMessagingSecurityPostgresE2E(client, tenantA.rows[0].id, tenantB.rows[0].id, userA.rows[0].id, userB.rows[0].id);

    const taskA = await client.query(
      `INSERT INTO agent_tasks (tenant_id, owner_id, task_type, original_prompt, payload, status, requires_approval)
       VALUES ($1, $2, 'integration', 'AAKSH tenant A', '{"source":"aaksh"}'::jsonb, 'waiting_approval', TRUE)
       RETURNING id`,
      [tenantA.rows[0].id, userA.rows[0].id]
    );
    await client.query(
      `INSERT INTO agent_task_events (task_id, tenant_id, owner_id, event_type, stage, status, message)
       VALUES ($1, $2, $3, 'created', 'intake', 'waiting_approval', 'Test event')`,
      [taskA.rows[0].id, tenantA.rows[0].id, userA.rows[0].id]
    );
    const visibleToA = await client.query(
      'SELECT id FROM agent_tasks WHERE tenant_id = $1',
      [tenantA.rows[0].id]
    );
    const visibleToB = await client.query(
      'SELECT id FROM agent_tasks WHERE tenant_id = $1',
      [tenantB.rows[0].id]
    );
    assert.equal(visibleToA.rows.length, 1);
    assert.equal(visibleToB.rows.length, 0);

    const post = await client.query(
      `INSERT INTO aaksh_social_posts (tenant_id, author_user_id, body)
       VALUES ($1, $2, 'Tenant A social post') RETURNING id`,
      [tenantA.rows[0].id, userA.rows[0].id]
    );
    await client.query(
      `INSERT INTO aaksh_social_likes (tenant_id, post_id, user_id)
       VALUES ($1, $2, $3)`,
      [tenantA.rows[0].id, post.rows[0].id, userA.rows[0].id]
    );
    await client.query(
      `INSERT INTO aaksh_social_comments (tenant_id, post_id, author_user_id, body)
       VALUES ($1, $2, $3, 'Tenant A comment')`,
      [tenantA.rows[0].id, post.rows[0].id, userA.rows[0].id]
    );
    const socialVisibleToA = await client.query(
      'SELECT id FROM aaksh_social_posts WHERE tenant_id = $1',
      [tenantA.rows[0].id]
    );
    const socialVisibleToB = await client.query(
      'SELECT id FROM aaksh_social_posts WHERE tenant_id = $1',
      [tenantB.rows[0].id]
    );
    assert.equal(socialVisibleToA.rows.length, 1);
    assert.equal(socialVisibleToB.rows.length, 0);

    const rejected = await client.query(
      `INSERT INTO agent_tasks (tenant_id, owner_id, task_type, original_prompt, status, requires_approval)
       VALUES ($1, $2, 'integration', 'Rejected state schema test', 'rejected', TRUE) RETURNING status`,
      [tenantA.rows[0].id, userA.rows[0].id]
    );
    assert.equal(rejected.rows[0].status, 'rejected');
    await client.query('ROLLBACK');
    await runLegacyImportE2E(pool);
    await runUnifiedPostgresE2E(pool);
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { /* preserve test failure */ }
    throw error;
  } finally {
    client.release();
    await closePostgresPool();
  }
});
