import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalPayloadHash } from '../server/approvalGateway.ts';

test('approval payload hash is deterministic regardless of object key order', () => {
  assert.equal(approvalPayloadHash({a:1,b:{x:true,y:'z'}}), approvalPayloadHash({b:{y:'z',x:true},a:1}));
});
test('approval payload hash binds changed payload values', () => {
  assert.notEqual(approvalPayloadHash({amount:10}), approvalPayloadHash({amount:11}));
});
