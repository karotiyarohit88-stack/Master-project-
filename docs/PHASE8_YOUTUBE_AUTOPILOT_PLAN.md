# Phase 8 — Dedicated YouTube Cartoon Clone Autopilot

## Scope
Build a dedicated, Owner-controlled YouTube cartoon-clone workflow without changing the existing Facebook-style dashboard shell, production settings, or database schema.

## Required UX
1. Trigger setup
   - Fixed-time schedule with an explicit timezone (default to the authenticated browser's timezone; display the resolved zone).
   - Manual run remains available.
   - Show next-run time only when the server has persisted and confirmed the schedule.
2. Content preparation
   - Fetch trending-topic candidates through an existing configured search provider.
   - If no provider is configured or a provider response cannot be verified, show `setup_required` / `not_applied`; never invent trend data.
   - Generate an English script preview and allow edits before staging.
3. Cartoon clone setup
   - Select only an Owner-configured avatar/voice profile.
   - Show provider readiness separately from actual generation.
   - Paid voice/video generation requires the existing approval gateway and a confirmed Owner approval.
   - Missing credentials, avatar consent/rights, or provider capability must remain `setup_required`.
4. Approval and publication
   - Default destination is Private / Approval Queue.
   - Never publish publicly as a side effect of schedule creation, content generation, or media rendering.
   - Public YouTube publishing is a separate, explicit Owner-approved action with single-use approval, expiry, payload binding, and audit record.
5. Autopilot kill-switch
   - Default OFF.
   - Turning OFF must stop future dispatch and prevent queued work from crossing into external execution.
   - Emergency Halt remains an independent, fail-closed global guard; a UI toggle cannot bypass it.

## Security invariants
- Tenant Owner alone can enable/disable automation, configure credentials, approve/reject, and authorize external publishing.
- Admin/Member roles may request but cannot decide.
- Reuse the existing Approval Gateway, CSRF/session guards, tenant scoping, Free/Paid policy, audit logging, and Emergency Halt.
- No global environment-key fallback, no plaintext secrets in browser storage/logs, no provider success inferred from HTTP 2xx alone.
- Every missing integration, missing permission, missing consent, or uncertain provider outcome is reported truthfully as `setup_required`, `not_applied`, or an explicit pending state.
- Preserve existing dashboard layout/colors/navigation outside the dedicated YouTube Autopilot surface.

## Implementation sequence (no production migrations)
1. Read-only integration audit: existing scheduler, content pipeline, publishing drafts, Owner approval flow, YouTube provider support, and current schema.
2. Add a dedicated mobile-first dashboard and tests for trigger, preview, clone readiness, queue-only default, OFF state, and role visibility.
3. Add tenant-scoped server endpoints using existing tables and guards only. Do not add or apply SQL migrations in this phase.
4. Add provider adapters only for credentials and APIs already supported by the repository; otherwise return truthful setup-required states.
5. Add end-to-end tests proving that schedule/preview/render never publish publicly and that OFF/Emergency Halt/approval failures block dispatch.
6. Run typecheck, unit tests, production build, PostgreSQL tenant-isolation CI, and mobile E2E. Open a PR to `security-hardening`; do not merge it.

## Explicitly out of scope
- No change to `main`.
- No Render settings, environment variables, deploys, or restarts.
- Keep `RUN_DB_MIGRATIONS=false`; no production database writes or schema migrations.
- No paid API calls, subscriptions, or public posts without separate explicit approval.
