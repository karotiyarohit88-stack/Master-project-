import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { apiJsonErrorHandler, apiNotFoundHandler, asyncRoute } from '../server/apiJson.ts';

async function withServer(run: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.use(express.json({ limit: '128b' }));
  app.post('/api/chat', asyncRoute(async (req, res) => {
    if (req.body?.fail) throw new Error('sensitive internal exception text');
    return res.json({ status: 'completed', agentResponse: 'ok' });
  }));
  app.use('/api', apiNotFoundHandler);
  app.use(apiJsonErrorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('chat API returns JSON for valid requests', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(baseUrl + '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'hello' })
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') || '', /application\/json/i);
    assert.deepEqual(await response.json(), { status: 'completed', agentResponse: 'ok' });
  });
});

test('malformed JSON receives a stable JSON error response', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(baseUrl + '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"prompt":'
    });
    assert.equal(response.status, 400);
    assert.match(response.headers.get('content-type') || '', /application\/json/i);
    assert.deepEqual(await response.json(), {
      error: 'Request body must contain valid JSON.',
      code: 'INVALID_JSON'
    });
  });
});

test('oversized JSON receives a JSON 413 response', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(baseUrl + '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'x'.repeat(500) })
    });
    assert.equal(response.status, 413);
    assert.match(response.headers.get('content-type') || '', /application\/json/i);
    assert.deepEqual(await response.json(), {
      error: 'Request body is too large.',
      code: 'PAYLOAD_TOO_LARGE'
    });
  });
});

test('async route failures return generic JSON without leaking exception details', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(baseUrl + '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fail: true })
    });
    assert.equal(response.status, 500);
    const body = await response.json();
    assert.deepEqual(body, {
      error: 'The API request could not be completed.',
      code: 'API_INTERNAL_ERROR'
    });
    assert.equal(JSON.stringify(body).includes('sensitive internal'), false);
  });
});

test('unknown API paths return JSON 404 responses', async () => {
  await withServer(async baseUrl => {
    const response = await fetch(baseUrl + '/api/not-a-real-route');
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type') || '', /application\/json/i);
    assert.deepEqual(await response.json(), {
      error: 'API route not found.',
      code: 'API_NOT_FOUND'
    });
  });
});
