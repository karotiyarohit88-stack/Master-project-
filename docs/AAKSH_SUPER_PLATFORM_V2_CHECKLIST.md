# AAKSH Super Platform V2 — Requirements & Architecture Checklist

Base branch: `security-hardening`
Implementation branch: `feat/aakash-super-platform-v2`
Baseline commit: `1989a3c517ae7dceeb51954d9f438e14c8ec6cf3`

## Non-negotiable release boundaries
- Do not modify `main` or `security-hardening`.
- Do not merge, deploy, change Render settings, or run production migrations in this work.
- Preserve OTP login, tenant isolation, CSRF, HttpOnly sessions, Owner-only encrypted secrets, emergency halt, and the Human Approval Gateway.
- Require explicit approval for payments, subscriptions, paid API usage, public publishing, destructive changes, and production operations.
- Never expose credentials in browser state, logs, task payloads, or source control.
- Never label configured credentials as tested/connected; never label a queued job as executed or published.

## Product requirements
### Chat, Vision and Search
- [ ] `/api/chat` returns JSON for success, validation errors, provider failures, unknown API paths, and malformed JSON bodies.
- [ ] Browser client validates response content type and handles HTML/proxy errors without a JSON parse exception.
- [ ] Vision requests validate image MIME/size and pass image bytes to a supported Gemini multimodal model.
- [ ] Web search uses a real configured server-side provider; search failure is visible and does not masquerade as live results.
- [ ] Replies honor the requested language, including accurate Hindi.

### Navigation and Android UI
- [ ] One responsive navigation shell with hamburger menu, settings, profile/account menu, and clear back navigation.
- [ ] Large, readable mobile typography and touch-friendly controls.
- [ ] Chat composer has separate, non-overlapping attachment, text, microphone/voice, language and Send controls.
- [ ] Invite-member UI is closed by default and opens only after an explicit action.
- [ ] Profile and account switching are backed by real authenticated account APIs; do not fabricate account switching.

### Aakash Social Community
- [ ] Home opens the Social Community experience.
- [ ] Search, profile, posts, image/video attachments, likes, comments, share and copy-link.
- [ ] Explicit visibility controls distinguish private workspace posts from intentionally public posts.
- [ ] Public feed/profile endpoints must not leak private tenant data.
- [ ] Persisted data, authorization, moderation, validation and audit coverage are required.

### Dedicated workspaces
- [ ] Social Community.
- [ ] AutoPilot & multi-social scheduling, manual/autopilot controls and run history.
- [ ] AI Agent Chat with tenant memory, planning, RAG and allow-listed tools.
- [ ] Live video-call interface; actual media transport/provider integration must be separately verified.
- [ ] Generator Studio for images, posters, photo editing, video and voice.
- [ ] Marketing analytics and App/Website/Code Builders.
- [ ] Reuse existing Publishing, Worker Agents, Approval Gateway, Analytics, Video, Voice, Connections, GitHub and task-queue modules.

### Automation and provider truthfulness
- [ ] Persistent scheduler/worker, bounded retries, idempotency, leases and observable execution.
- [ ] Per-platform adapters and independent connection state for YouTube, Instagram, Facebook, X and LinkedIn.
- [ ] No native integration claim for a platform without a real adapter and credentials.
- [ ] All external posts remain draft/approval-gated until an authorized Owner/Admin explicitly approves.
- [ ] Paid model/media/search APIs remain approval-gated according to the user's standing policy.

### Data, security and verification
- [ ] Tenant-scoped schemas and queries; migrations remain opt-in and are not run against production here.
- [ ] Public sharing is explicit and isolated from private tenant data.
- [ ] Consistent API error contracts, request validation, CSRF and authorization.
- [ ] Unit/integration tests for public/private visibility, tenant boundaries, provider errors and chat parsing.
- [ ] TypeScript, build and full test suite plus CI evidence before proposing release.
- [ ] Final report uses VERIFIED WORKING, PARTIALLY WORKING, NOT CONNECTED, NOT TESTED, or FAILED.

## Current repository baseline observations
- `src/App.tsx` currently defaults to `home`, uses `HomeDashboard`, and parses `/api/chat` with bare `response.json()`.
- `src/components/ChatInput.tsx` currently puts language in a separate scrolling toolbar and mic/voice/send controls in one horizontal composer row.
- `src/components/Header.tsx` has horizontal module tabs and a chat-history drawer trigger, not a full dashboard/profile menu.
- `src/components/AAKSHWorkspaceCenter.tsx` already provides tenant-scoped work tasks, social text posts, likes, comments and publishing-draft entry points.
- `unifiedWorkspaces.ts` persists the current social feed in tenant-scoped PostgreSQL tables. It is not yet a global public social network; public visibility must be implemented explicitly.
- `server.ts` has an authenticated `/api/chat` route, multimodal image-part construction, Google Custom Search integration, tenant conversation memory and provider fallback. It can currently return a fabricated structured response after both model calls fail; this must be removed.
- `server.ts` has no final JSON API 404/error middleware before the SPA fallback, so unmatched API paths or middleware errors can be surfaced as HTML.
- Existing scheduler and publishing modules must be checked for actual worker execution before any UI says automation is running.

## Implementation sequence
1. Lock the branch baseline and document requirements.
2. Fix API JSON contracts and frontend response parsing; remove fabricated AI-success fallback.
3. Rebuild mobile chat composer and dashboard navigation shell.
4. Make Social Community the Home entry point while preserving current tenant-only workspace feed.
5. Design and implement explicit public profiles/posts with schema, tenant-safe authorization and tests.
6. Integrate dedicated dashboard sections with existing modules.
7. Add truthful scheduler/provider states and platform adapter readiness.
8. Run lint, build, tests and CI; report untested external provider/Render behavior separately.

## Acceptance rule
A feature is complete only when its UI action calls a real authenticated API, data persists in the correct scope, failure is visible, security tests cover the boundary, and execution is supported by test/runtime evidence. A visually complete card is not proof of a working backend capability.
