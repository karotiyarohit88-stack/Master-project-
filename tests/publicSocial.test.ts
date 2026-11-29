import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPublicSocialRouter } from '../server/publicSocial.ts';

test('public feed returns only records selected by public visibility and public profile filters', async () => {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const pool = {
    async query(sql: string, values: unknown[] = []) {
      queries.push({ sql, values });
      return { rows: [{
        id: 'post-public-1', body: 'Public AAKSH post', media_url: null,
        username: 'creator_one', display_name: 'Creator One', avatar_url: null,
        likes_count: 4, comments_count: 2, created_at: '2026-11-29T00:00:00.000Z'
      }] };
    }
  };
  const app = express();
  app.use('/api/public/social', createPublicSocialRouter(pool as any));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  try {
    const response = await fetch('http://127.0.0.1:' + address.port + '/api/public/social/feed?limit=1000');
    assert.equal(response.status, 200);
    const data = await response.json() as any;
    assert.equal(data.posts[0].text, 'Public AAKSH post');
    assert.equal(data.posts[0].username, 'creator_one');
    assert.equal(queries[0].values[0], 50);
    assert.match(queries[0].sql, /p\.visibility = 'public'/);
    assert.match(queries[0].sql, /profile\.is_public = TRUE/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('public profile endpoint validates username and returns only public profile data', async () => {
  const queries: string[] = [];
  const pool = {
    async query(sql: string) {
      queries.push(sql);
      if (sql.includes('FROM aaksh_social_profiles')) {
        return { rows: [{ username: 'creator_one', display_name: 'Creator One', bio: 'AI creator', avatar_url: null }] };
      }
      return { rows: [{ id: 'post-public-1', body: 'Public post', media_url: null, likes_count: 1, comments_count: 0 }] };
    }
  };
  const app = express();
  app.use('/api/public/social', createPublicSocialRouter(pool as any));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const base = 'http://127.0.0.1:' + address.port + '/api/public/social';
  try {
    const invalid = await fetch(base + '/profiles/not-valid!');
    assert.equal(invalid.status, 400);
    const response = await fetch(base + '/profiles/creator_one');
    assert.equal(response.status, 200);
    const data = await response.json() as any;
    assert.equal(data.profile.username, 'creator_one');
    assert.equal(data.posts.length, 1);
    assert.match(queries[0], /is_public = TRUE/);
    assert.match(queries[1], /p\.visibility = 'public'/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
