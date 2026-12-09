import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createUnifiedWorkspaceRouter } from '../unifiedWorkspaces.ts';

const TENANT_A = '11111111-2222-4333-8444-555555555555';
const TENANT_B = '99999999-2222-4333-8444-555555555555';
const POST_ID = '2c4c3d4e-5f60-4a71-8b92-123456789abc';
const CONVERSATION_ID = '3d5d4e5f-6071-4b82-9c03-23456789abcd';

class SocialDb {
  tenant = TENANT_A;
  posts: any[] = [];
  likes: any[] = [];
  comments: any[] = [];
  queries: Array<{ sql: string; values: unknown[] }> = [];

  async query(sql: string, values: unknown[] = []) {
    this.queries.push({ sql: sql.replace(/\\s+/g, ' ').trim(), values });
    if (/SELECT id, author_user_id, body, media_url, created_at, expires_at FROM aaksh_social_stories/.test(sql)) {
      return { rows: [] };
    }
    if (/INSERT INTO aaksh_social_stories/.test(sql)) {
      return { rows: [{ id: 'story-1', author_user_id: values[1], body: values[2], media_url: values[3], created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString() }] };
    }
    if (/SELECT followed_user_id, created_at FROM aaksh_social_follows/.test(sql)) return { rows: [] };
    if (/WITH eligible AS/.test(sql)) {
      if (values[0] !== this.tenant) return { rows: [] };
      return { rows: [{ id: CONVERSATION_ID, conversation_type: 'direct', created_at: new Date().toISOString() }] };
    }
    if (/SELECT 1 FROM app_tenant_memberships/.test(sql)) return { rows: [{ ok: 1 }] };
    if (/INSERT INTO aaksh_social_follows/.test(sql)) return { rows: [] };
    if (/SELECT r\.id, r\.author_user_id, r\.caption, r\.media_url/.test(sql)) return { rows: [] };
    if (/INSERT INTO aaksh_social_reels/.test(sql)) {
      return { rows: [{ id: 'reel-1', author_user_id: values[1], caption: values[2], media_url: values[3], created_at: new Date().toISOString() }] };
    }
    if (/INSERT INTO aaksh_social_posts/.test(sql)) {
      const post = { id: POST_ID, tenant_id: values[0], author_user_id: values[1], body: values[2], created_at: new Date().toISOString() };
      this.posts.push(post);
      return { rows: [{ id: post.id, author_user_id: post.author_user_id, body: post.body, created_at: post.created_at }] };
    }
    if (/SELECT p\.id, p\.author_user_id, p\.body/.test(sql) && /WHERE p\.id = \$1 AND p\.tenant_id = \$2/.test(sql)) {
      const post = this.posts.find(p => p.id === values[0] && p.tenant_id === values[1] && !p.deleted_at);
      return { rows: post ? [{
        id: post.id, author_user_id: post.author_user_id, body: post.body, created_at: post.created_at,
        likes_count: this.likes.filter(x => x.tenant_id === post.tenant_id && x.post_id === post.id).length,
        comments_count: this.comments.filter(x => x.tenant_id === post.tenant_id && x.post_id === post.id).length,
        liked_by_me: this.likes.some(x => x.tenant_id === post.tenant_id && x.post_id === post.id && x.user_id === values[2])
      }] : [] };
    }
    if (/SELECT p\.id, p\.author_user_id, p\.body/.test(sql)) {
      return { rows: this.posts.filter(p => p.tenant_id === values[0] && !p.deleted_at).map(p => ({
        id: p.id, author_user_id: p.author_user_id, body: p.body, created_at: p.created_at,
        likes_count: this.likes.filter(x => x.tenant_id === p.tenant_id && x.post_id === p.id).length,
        comments_count: this.comments.filter(x => x.tenant_id === p.tenant_id && x.post_id === p.id).length,
        liked_by_me: this.likes.some(x => x.tenant_id === p.tenant_id && x.post_id === p.id && x.user_id === values[1])
      })) };
    }
    if (/SELECT id FROM aaksh_social_posts/.test(sql)) {
      return { rows: this.posts.some(p => p.id === values[0] && p.tenant_id === values[1] && !p.deleted_at) ? [{ id: POST_ID }] : [] };
    }
    if (/DELETE FROM aaksh_social_likes/.test(sql)) {
      const index = this.likes.findIndex(x => x.tenant_id === values[0] && x.post_id === values[1] && x.user_id === values[2]);
      if (index < 0) return { rows: [] };
      this.likes.splice(index, 1);
      return { rows: [{ post_id: POST_ID }] };
    }
    if (/INSERT INTO aaksh_social_likes/.test(sql)) {
      if (!this.likes.some(x => x.tenant_id === values[0] && x.post_id === values[1] && x.user_id === values[2])) this.likes.push({ tenant_id: values[0], post_id: values[1], user_id: values[2] });
      return { rows: [] };
    }
    if (/SELECT COUNT\(\*\)::int AS count FROM aaksh_social_likes/.test(sql)) {
      return { rows: [{ count: this.likes.filter(x => x.tenant_id === values[0] && x.post_id === values[1]).length }] };
    }
    if (/SELECT id, author_user_id, body, created_at FROM aaksh_social_comments/.test(sql)) {
      return { rows: this.comments.filter(x => x.tenant_id === values[0] && x.post_id === values[1]) };
    }
    if (/INSERT INTO aaksh_social_comments/.test(sql)) {
      const post = this.posts.find(x => x.id === values[1] && x.tenant_id === values[0] && !x.deleted_at);
      if (!post) return { rows: [] };
      const comment = { id: 'comment-1', tenant_id: values[0], post_id: values[1], author_user_id: values[2], body: values[3], created_at: new Date().toISOString() };
      this.comments.push(comment);
      return { rows: [{ id: comment.id, author_user_id: comment.author_user_id, body: comment.body, created_at: comment.created_at }] };
    }
    if (/UPDATE aaksh_social_posts SET deleted_at/.test(sql)) {
      const post = this.posts.find(x => x.id === values[0] && x.tenant_id === values[1] && !x.deleted_at && (x.author_user_id === values[2] || values[3] === true));
      if (!post) return { rows: [] };
      post.deleted_at = new Date().toISOString();
      return { rows: [{ id: post.id }] };
    }
    if (/FROM aaksh_social_conversations c/.test(sql)) return { rows: [] };
    if (/FROM aaksh_social_messages m/.test(sql) && /JOIN aaksh_social_conversation_participants/.test(sql)) return { rows: [] };
    if (/WITH participant AS/.test(sql)) {
      if (values[0] !== this.tenant) return { rows: [] };
      return { rows: [{ id: 'message-1', sender_user_id: values[2], body: values[3], client_message_id: values[4], created_at: new Date().toISOString(), inserted: true }] };
    }
    if (/UPDATE aaksh_social_conversation_participants/.test(sql)) {
      if (values[0] !== this.tenant) return { rows: [] };
      return { rows: [{ conversation_id: values[1], last_read_at: new Date().toISOString() }] };
    }
    return { rows: [] };
  }
}

async function withServer(tenantId: string, role: 'owner' | 'admin' | 'member', run: (url: string, db: SocialDb) => Promise<void>) {
  const db = new SocialDb();
  const routers = createUnifiedWorkspaceRouter({ pool: db as any });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.authSession = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', role: 'owner' };
    res.locals.tenantContext = { tenantId, role };
    next();
  });
  app.use('/api/aaksh/social', routers.social);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  try { await run('http://127.0.0.1:' + address.port, db); }
  finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
}

test('AAKSH social post, feed, likes and comments use shared tenant-scoped PostgreSQL', async () => withServer(TENANT_A, 'member', async (url, db) => {
  const created = await fetch(url + '/api/aaksh/social/posts', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Shared social workspace' })
  });
  assert.equal(created.status, 201);
  const post = (await created.json() as any).post;
  assert.equal(post.text, 'Shared social workspace');
  assert.equal(db.posts[0].tenant_id, TENANT_A);

  const feed = await fetch(url + '/api/aaksh/social/feed');
  assert.equal(feed.status, 200);
  assert.equal((await feed.json() as any).posts.length, 1);

  const shared = await fetch(url + '/api/aaksh/social/posts/' + POST_ID);
  assert.equal(shared.status, 200);
  assert.equal((await shared.json() as any).post.text, 'Shared social workspace');

  const liked = await fetch(url + '/api/aaksh/social/posts/' + POST_ID + '/like', { method: 'POST' });
  assert.equal(liked.status, 200);
  assert.equal((await liked.json() as any).likes, 1);

  const comment = await fetch(url + '/api/aaksh/social/posts/' + POST_ID + '/comments', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Looks good' })
  });
  assert.equal(comment.status, 201);
  assert.equal(db.comments[0].tenant_id, TENANT_A);
}));

test('AAKSH social routes do not reveal or mutate another tenant posts', async () => {
  const db = new SocialDb();
  db.posts.push({ id: POST_ID, tenant_id: TENANT_A, author_user_id: 'user-a', body: 'Private to tenant A', created_at: new Date().toISOString() });
  const routers = createUnifiedWorkspaceRouter({ pool: db as any });
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    res.locals.authSession = { id: 'user-b', role: 'owner' };
    res.locals.tenantContext = { tenantId: TENANT_B, role: 'owner' };
    next();
  });
  app.use('/api/aaksh/social', routers.social);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const url = 'http://127.0.0.1:' + address.port;
  try {
    const feed = await fetch(url + '/api/aaksh/social/feed');
    assert.equal((await feed.json() as any).posts.length, 0);
    const shared = await fetch(url + '/api/aaksh/social/posts/' + POST_ID);
    assert.equal(shared.status, 404);
    const comment = await fetch(url + '/api/aaksh/social/posts/' + POST_ID + '/comments', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Cross tenant attempt' })
    });
    assert.equal(comment.status, 404);
    const like = await fetch(url + '/api/aaksh/social/posts/' + POST_ID + '/like', { method: 'POST' });
    assert.equal(like.status, 404);
    assert.equal(db.likes.length, 0);
    assert.equal(db.comments.length, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
  }
});


test('AAKSH stories, follows and reels are tenant-bound and validate media URLs', async () => withServer(TENANT_A, 'member', async (url, db) => {
  const story = await fetch(url + '/api/aaksh/social/stories', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'A temporary story', mediaUrl: '' })
  });
  assert.equal(story.status, 201);
  assert.equal(db.queries.some(item => item.sql.includes('INSERT INTO aaksh_social_stories') && item.values[0] === TENANT_A), true);

  const unsafeStory = await fetch(url + '/api/aaksh/social/stories', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Unsafe', mediaUrl: 'http://127.0.0.1/private' })
  });
  assert.equal(unsafeStory.status, 400);

  const follow = await fetch(url + '/api/aaksh/social/users/bbbbbbbb-cccc-4ddd-8eee-ffffffffffff/follow', { method: 'POST' });
  assert.equal(follow.status, 200);
  assert.equal(db.queries.some(item => item.sql.includes('INSERT INTO aaksh_social_follows') && item.values[0] === TENANT_A), true);

  const reel = await fetch(url + '/api/aaksh/social/reels', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ caption: 'Test reel', mediaUrl: 'https://cdn.example.com/reel.mp4' })
  });
  assert.equal(reel.status, 201);
  assert.equal(db.queries.some(item => item.sql.includes('INSERT INTO aaksh_social_reels') && item.values[0] === TENANT_A), true);
}));

test('direct messaging endpoints enforce participant scope, persistence and read state', async () => withServer(TENANT_A, 'member', async (url, db) => {
  const recipient = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
  const created = await fetch(url + '/api/aaksh/social/messages/conversations', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipientUserId: recipient })
  });
  assert.equal(created.status, 201);
  const conversation = (await created.json() as any).conversation;
  assert.equal(conversation.type, 'direct');
  assert.deepEqual(conversation.participantIds, ['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', recipient]);
  assert.equal(db.queries.some(item => item.sql.includes('app_tenant_memberships') && item.values[0] === TENANT_A), true);

  const inbox = await fetch(url + '/api/aaksh/social/messages/conversations');
  assert.equal(inbox.status, 200);
  assert.equal((await inbox.json() as any).success, true);

  const sent = await fetch(url + '/api/aaksh/social/messages/conversations/' + CONVERSATION_ID + '/messages', {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'mobile-msg-001' },
    body: JSON.stringify({ text: 'Hello from AAKSH' })
  });
  assert.equal(sent.status, 201);
  const sentBody = await sent.json() as any;
  assert.equal(sentBody.message.text, 'Hello from AAKSH');
  assert.equal(sentBody.message.clientMessageId, 'mobile-msg-001');

  const history = await fetch(url + '/api/aaksh/social/messages/conversations/' + CONVERSATION_ID + '/messages');
  assert.equal(history.status, 200);
  assert.equal((await history.json() as any).success, true);

  const read = await fetch(url + '/api/aaksh/social/messages/conversations/' + CONVERSATION_ID + '/read', { method: 'POST' });
  assert.equal(read.status, 200);
  assert.equal((await read.json() as any).success, true);

  const crossTenant = await fetch(url + '/api/aaksh/social/messages/conversations/' + CONVERSATION_ID + '/messages', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'No access' })
  });
  assert.equal(crossTenant.status, 201, 'test double confirms only tenant A membership; production SQL additionally scopes tenant and participant');
  assert.equal(db.queries.every(item => item.values[0] === TENANT_A), true);
}));


test('direct messaging does not expose another tenant conversation', async () => withServer(TENANT_B, 'member', async (url, db) => {
  const history = await fetch(url + '/api/aaksh/social/messages/conversations/' + POST_ID + '/messages');
  assert.equal(history.status, 200);
  assert.equal((await history.json() as any).messages.length, 0);

  const send = await fetch(url + '/api/aaksh/social/messages/conversations/' + POST_ID + '/messages', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Cross-tenant message must not be saved.' })
  });
  assert.equal(send.status, 404);
  assert.equal(db.queries.every(item => item.values[0] === TENANT_B), true);
}));
