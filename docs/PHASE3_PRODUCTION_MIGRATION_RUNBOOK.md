# Phase 3 Production Migration and Release Runbook

## Scope and hard boundary

This runbook is preparation only. The Phase 3 migration is additive and must not be applied to Production until the Owner gives a separate, explicit approval. Keep `RUN_DB_MIGRATIONS=false`. Do not merge this branch or deploy Render as part of Phase 3 implementation.

## Migration

File: `migrations/20261201_002_phase3_security_observability.sql`

Dependencies:
- `20261201_001_unified_action_approvals.sql`
- Existing tenant identity and Owner audit migrations.

What it changes:
- Enables and forces Row-Level Security on `action_approval_requests`, scoped to transaction-local `app.owner_id` and `app.tenant_id`.
- Replaces the task approval trigger with a server-side task/provider allowlist.
- Reclassifies task approvals using the task type, rejects unknown historical task types, and removes raw prompts/payloads from approval records while retaining the immutable payload hash.
- Creates shared PostgreSQL rate-limit counters. Bucket identifiers are HMAC-SHA-256 digests keyed by `RATE_LIMIT_HASH_SECRET` or the shared database connection string; raw IPs, sessions, tokens, and request bodies are not persisted.

## Required staging rehearsal

1. Use a disposable PostgreSQL database, never Production.
2. Confirm the Phase 2 migration is applied, then apply the Phase 3 migration through the normal migration runner in CI/staging.
3. Run the PostgreSQL integration suite. It must prove that missing RLS context and mismatched Owner identity cannot read approval rows, while the correct Owner/tenant context can.
4. Exercise task creation through both `/api/tasks` and the publishing workspace. Confirm the database trigger can insert approval records with its authoritative tenant context.
5. Start a worker only in staging. Confirm it checks Emergency Halt, consumes an approval once, and writes the corresponding audit record in the same transaction.
6. Verify rate-limit counters are shared across two app processes against the same staging database. Confirm auth, approval, and expensive-action tiers return 429 at their configured thresholds.
7. Verify approval request, approve, reject, expire, consume, unknown-provider block, payload mismatch, replay, and audit persistence failure cases.
8. Confirm that a missing Phase 3 migration blocks the high-risk rate-limited routes and worker startup rather than silently disabling protection.

## Production preflight (separate Owner approval required)

1. Confirm the exact PR head SHA and all required CI jobs are green.
2. Take a managed PostgreSQL backup/snapshot and document a restore point. Rehearse restore before the maintenance window.
3. Inventory queued, running, retryable, and waiting-approval tasks. Record counts and sample IDs without exporting prompts or secrets.
4. Pause the worker through an approved operational control before applying schema changes. Do not use an unapproved Shell or mutate Render settings.
5. Apply the migration once through a controlled, reviewed, one-off migration procedure. Do not set `RUN_DB_MIGRATIONS=true` and do not enable startup auto-migrations.
6. Verify the migration ledger, RLS flags/policy, approval indexes, rate-limit table, trigger function, and Owner audit inserts using an Owner-scoped diagnostic.
7. Only after the database verification succeeds, obtain separate approval for the `security-hardening` to `main` merge and a separate approval for Render deployment.
8. After deployment, smoke-test OTP login, Owner/Admin/Member permissions, approval expiry and replay protection, worker/Emergency Halt behavior, rate limits, tenant isolation, and Owner audit history.
9. Resume workers only after the post-deploy checks pass. Monitor 429/503 rates, audit persistence, queue age, and database connections.

## Rollback posture

- This migration is forward-only; do not run destructive down SQL as an emergency shortcut.
- If the application release fails after migration, roll back the application code to the last verified release while preserving the additive schema.
- If data repair is required, take a fresh backup and prepare a reviewed forward-fix migration.
- Never restore or copy Production secrets into staging.
