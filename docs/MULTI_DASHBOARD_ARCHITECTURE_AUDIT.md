# Multi-Dashboard Architecture Audit

Base branch: security-hardening
Feature branch: feat/multi-platform-dashboard
Audit baseline: 2026-11-29

## Confirmed current structure

- The React application shell and active-view routing live in src/App.tsx.
- Existing mobile navigation lives in src/components/BottomNavigation.tsx and currently exposes Home, AI Chat, Projects, Auto Pilot, and Settings only.
- src/components/HomeDashboard.tsx combines overview, system status, quick actions, and many capability cards in one long scrollable view. Several labels use 10px text and the system-status cards use compact typography.
- Existing functional centers should be reused rather than duplicated: AutoPilotCenter, VideoGeneratorCenter, VoiceStudioCenter, PublishingCenter, ConnectionsCenter, WorkerAgentsCenter, AnalyticsCenter, GitHubCodeExplorer, DurableTaskQueuePanel, and AAKSHWorkspaceCenter.
- PublishingCenter already has a multi-platform approval queue and the backend publishing workflow. It is not yet a dedicated per-platform Social Media Hub.
- src/components/ConnectionsCenter.tsx reads /api/connections and /api/registry, and its connection tests call /api/connections/test.
- server.ts exposes owner-protected /api/health, /api/connections and /api/system-doctor endpoints. Secrets are resolved in the authenticated owner/tenant request context through the encrypted secret store.

## Verified status-reporting defects / risks

1. /api/connections currently reports several providers as connected/configured based on the presence of a stored secret or endpoint. For Gemini, configured=true and status=connected are not proof that a live model request succeeded.
2. /api/connections stamps lastTested with the current time while constructing the response, even where no provider test has run. This can misrepresent the age of a real verification.
3. /api/registry is a capability catalog, and POST /api/registry/test-connection currently marks multiple capability records as verified without executing a provider-specific check. This must not be used as authoritative live integration health.
4. /api/health currently returns the configured model name and whether a Gemini secret exists. The Home Dashboard should distinguish configured, tested/connected, degraded, and unavailable rather than infer a live model response from key presence.
5. HomeDashboard polls several endpoints together every 8 seconds. The refresh behavior should be consolidated and avoid overlapping requests / noisy repeated work.
6. The existing BottomNavigation uses 10px labels and has no grouped desktop sidebar or category landing views.

## Planned architecture

- Overview & System Health: concise system summary, verified service states, key actions, and no long capability catalog.
- Social Media Hub: platform tabs/cards for YouTube, Instagram, Facebook, X, TikTok, and LinkedIn where supported by the existing adapter/configuration; show connection state, draft/schedule/approval queue and analytics. Never imply direct publishing support where only a generic webhook adapter exists.
- AI Builders Studio: landing view grouping Programming/GitHub Explorer, Android/PWA capability, and Game Studio capability. Existing capability cards are marked as available, configured, or planned based on real implementation evidence.
- Media & Content Studio: landing view grouping image capability, VideoGeneratorCenter, and VoiceStudioCenter.
- Automation & Agents: landing view grouping AutoPilotCenter, n8n, WorkerAgentsCenter, task queue, and Human Approval Gate.
- Desktop navigation: persistent grouped sidebar; mobile: readable bottom navigation plus compact category navigation.
- Preserve existing auth gate, Owner/Tenant boundaries, CSRF protection, approval gate, emergency halt, and server-side encrypted secrets.

## Expected implementation files

### Frontend
- src/App.tsx — add grouped view routing and responsive dashboard shell while preserving all existing views.
- src/types.ts — add typed view IDs and health-status contracts.
- src/components/BottomNavigation.tsx — improve mobile labels, touch targets, and expose primary dashboard groups.
- src/components/HomeDashboard.tsx — reduce to overview and verified health/quick actions.
- src/components/ConnectionsCenter.tsx — show truthful configured-vs-tested state and refresh diagnostics.
- src/components/PublishingCenter.tsx — reuse queue and approval behavior inside the Social Media Hub.
- src/index.css — establish readable mobile typography, spacing, responsive grids, safe-area and desktop shell styles.
- New components: src/components/DashboardSidebar.tsx, src/components/SocialMediaHub.tsx, src/components/StudioLanding.tsx, and src/components/AutomationDashboard.tsx.

### Backend
- server.ts — add a small owner/tenant-scoped dashboard diagnostics endpoint or refine existing read-only health response to expose safe booleans/status timestamps only; do not return credentials or perform costly model calls on every dashboard poll.
- tests — add tests for status semantics, auth/tenant isolation, and no false-positive provider verification.

## Safety and rollout constraints

- Do not change security-hardening or main from this feature branch.
- Do not merge, deploy, edit Render settings, modify production environment variables, or run production migrations as part of this branch work.
- Do not mark a provider Connected solely because a key exists. Actual provider tests remain explicit and auditable.
- Do not implement real social publishing unless the relevant provider API/OAuth/webhook is configured and an authenticated Owner explicitly approves each external-impact action.
