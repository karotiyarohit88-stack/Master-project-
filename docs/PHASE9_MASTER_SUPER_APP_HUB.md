# Phase 9 — Master Super-App Hub

## Baseline
- Base branch: `security-hardening`
- Phase 8 merge: PR #21, merge commit `ce4440e7eb9022ba621a125d1face19b37f504ac`
- Feature branch: `feat/phase9-master-super-app-hub`
- No changes to `main`, production DB, Render configuration, deployment settings, or paid APIs.
- Keep `RUN_DB_MIGRATIONS=false`; this phase must not add or apply production migrations.

## UX architecture
1. Preserve AuthGate, Login, First Owner, Invitation, the single AAKSH logo, and royal-blue floating language/AI Guide controls.
2. Keep the SocialDashboard as the authenticated Home route. Prioritize existing media/social entry points and use real API results only.
3. Profile is the nine-workspace hub:
   - YouTube Cartoon Clone Autopilot (existing Phase 8)
   - AI Video Generator (existing video workspace)
   - AI Video Game Generator (setup-required until adapter exists)
   - AI Video Call & Chat (existing camera-assisted conversation)
   - Live News (setup-required until verified provider exists)
   - Marketing & Business Growth (existing safe autopilot/publishing workspaces; external actions approval-gated)
   - All-in-One AI Generator Studio (setup-required until generator exists)
   - Link & Profile Sharing (existing social sharing; dedicated public profile adapter setup-required)
   - AI Old Command Center (existing classic command workspace)
4. Three-dot menu contains Approval Gateway (request access for tenant roles; Owner-only decisions), Emergency Halt, Activity Logs, Team Invitations, and Account Settings. Owner-only controls remain Owner-only.
5. Video Upload and Live Share are visible setup-required entry points, not simulated actions. Every new workspace includes Back/Home navigation and explicit provider readiness + approval explanation.
6. The global royal-blue Universal Voice Guide remains mounted on every authenticated page, scans actual visible controls, and includes voice navigation names for the nine dashboards.

## Truthfulness and security
- Missing keys, providers, permissions, assets, or verified adapters => `setup_required` / `not_applied`.
- Configured does not mean connectivity verified; HTTP success alone is not execution proof.
- No fake jobs, generated media, live news, calls, publishing, or invitation success.
- Reuse existing tenant/session/CSRF guards, Approval Gateway, Free/Paid checks, audit logging, RLS and Emergency Halt.
- No client-only control may replace a server-side guard.

## Validation
- Unit tests cover nine hub routes, role boundaries, menu navigation, global AI Guide mounting, and truthful setup-required states.
- CI remains authoritative for typecheck, unit tests, build, PostgreSQL tenant-isolation CI and mobile E2E.
