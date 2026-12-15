import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNotAppliedApprovalResult,
  markProposalNotApplied
} from '../server/phase1Truthfulness.ts';

test('legacy approval response never claims approval, execution, or verification', () => {
  const result = createNotAppliedApprovalResult('action-123');
  assert.equal(result.status, 'not_applied');
  assert.equal(result.approved, false);
  assert.equal(result.executed, false);
  assert.equal(result.verified, false);
  assert.equal(result.actionId, 'action-123');
  assert.match(result.message, /No action was approved or executed/);
});

test('legacy approval response does not echo malformed or oversized action identifiers', () => {
  assert.equal(createNotAppliedApprovalResult({ id: 'forged' }).actionId, null);
  assert.equal(createNotAppliedApprovalResult('x'.repeat(129)).actionId, null);
});

test('proposal apply compatibility path reports not_applied and clears stale success timestamps', () => {
  const proposal = {
    proposalId: 'proposal-1',
    status: 'applied',
    validationResult: 'Previously reported as passed.',
    appliedAt: '2026-11-30T00:00:00.000Z',
    testedAt: '2026-11-30T00:00:01.000Z'
  };
  const result = markProposalNotApplied(proposal);
  assert.equal(result.success, false);
  assert.equal(result.status, 'not_applied');
  assert.equal(result.applied, false);
  assert.equal(result.validation.status, 'not_run');
  assert.equal(proposal.status, 'not_applied');
  assert.equal(proposal.appliedAt, undefined);
  assert.equal(proposal.testedAt, undefined);
  assert.match(proposal.validationResult || '', /no proposal-specific validator or patch executor/);
});
