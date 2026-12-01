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
