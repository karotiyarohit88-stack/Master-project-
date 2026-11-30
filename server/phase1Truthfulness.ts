export type NotAppliedProposal = {
  proposalId: string;
  status: string;
  validationResult?: string;
  appliedAt?: string;
  testedAt?: string;
  [key: string]: unknown;
};

/**
 * Truthful compatibility result for systems that do not have a real patch
 * executor. It deliberately does not run repository-wide lint and call that
 * proposal validation.
 */
export function markProposalNotApplied<T extends NotAppliedProposal>(proposal: T) {
  proposal.status = 'not_applied';
  proposal.validationResult = 'Not run: no proposal-specific validator or patch executor is configured.';
  delete proposal.appliedAt;
  delete proposal.testedAt;

  return {
    success: false,
    status: 'not_applied' as const,
    applied: false,
    validation: {
      status: 'not_run' as const,
      message: 'No proposal-specific validation was performed.'
    },
    proposal
  };
}

/** Legacy endpoint response; client intent is not proof of human approval. */
export function createNotAppliedApprovalResult(actionId: unknown) {
  return {
    status: 'not_applied' as const,
    approved: false,
    executed: false,
    verified: false,
    actionId: typeof actionId === 'string' && actionId.length <= 128 ? actionId : null,
    message: 'No durable approval or execution gate is configured. No action was approved or executed.'
  };
}
