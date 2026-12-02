import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicShareToken, hashPublicShareToken } from '../server/phase4ActiveServices.ts';
import { classifyApprovalCost } from '../server/approvalGateway.ts';

test('public share tokens are high-entropy URL-safe bearer tokens', () => {
  const token = createPublicShareToken();
  assert.match(token, /^[A-Za-z0-9_-]{40,64}$/);
  assert.equal(token.length, 43);
});

test('public share token hashes are deterministic SHA-256 digests and do not reveal the token', () => {
  const token = createPublicShareToken();
  const first = hashPublicShareToken(token);
  const second = hashPublicShareToken(token);
  assert.equal(first, second);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.notEqual(first, token);
});

test('public share approval is classified as free only for the internal provider', () => {
  assert.equal(classifyApprovalCost('public_share', { provider: 'internal' }), 'free');
  assert.equal(classifyApprovalCost('public_share', { provider: 'unknown_provider' }), null);
});

import { synthesizeAndAssembleVoiceover } from '../server/mediaPipeline.ts';

test('Phase 4.5 media assembly fails closed when ElevenLabs is not configured', async () => {
  await assert.rejects(
    synthesizeAndAssembleVoiceover({ videoUrl:'https://storage.googleapis.com/test/video.mp4', text:'hello', storageSecret:'{}', signal:new AbortController().signal }),
    /setup_required: Add the ElevenLabs API credential/
  );
});

test('Phase 4.5 media assembly requires a presigned durable storage target', async () => {
  await assert.rejects(
    synthesizeAndAssembleVoiceover({ videoUrl:'https://storage.googleapis.com/test/video.mp4', text:'hello', elevenLabsKey:'test-key', storageSecret:'{}', signal:new AbortController().signal }),
    /setup_required: Configure media_storage/
  );
});

test('Phase 4.5 media assembly rejects media URLs outside the approved host allowlist', async () => {
  await assert.rejects(
    synthesizeAndAssembleVoiceover({ videoUrl:'https://example.com/video.mp4', text:'hello', elevenLabsKey:'test-key', storageSecret:JSON.stringify({putUrl:'https://storage.googleapis.com/bucket/upload?signature=x',publicUrl:'https://storage.googleapis.com/bucket/video.mp4'}), signal:new AbortController().signal }),
    /approved HTTPS media-host allowlist/
  );
});

test('Meta Graph media provider is explicitly classified and unknown providers remain blocked', () => {
  assert.equal(classifyApprovalCost('agent_task', { taskType:'integration', provider:'meta_graph' }), 'paid');
  assert.equal(classifyApprovalCost('agent_task', { taskType:'integration', provider:'unknown_social_provider' }), null);
});
