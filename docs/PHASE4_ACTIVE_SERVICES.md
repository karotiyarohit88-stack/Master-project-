# Phase 4 Active Services — implementation notes

## Scope implemented on the feature branch

- Durable customer Auto-Pilot plan requests are inserted into the existing tenant-scoped agent_tasks queue and automatically receive the Phase 2/3 unified approval record through the database trigger.
- Marketing Video Editor render requests use the same durable queue and the Runway text-to-video API worker. Runway output URLs are temporary; durable media storage is not part of this commit.
- Post Automation supports Facebook Page text posts through Meta Graph API and YouTube video uploads through YouTube Data API resumable uploads.
- Public Share links use 256-bit random bearer tokens, store only SHA-256 token hashes, enforce tenant/Owner RLS, support expiry/revocation, and require a separate unified Owner approval before creation.
- All active external workers re-check Emergency Halt immediately before provider calls and record outcomes in Owner audit logs.

## Encrypted Owner secrets

Add credentials through the existing encrypted Owner Secret Manager. Never commit credentials.

- Gemini: provider gemini, raw API key.
- Runway: provider video (or runway), raw API key.
- Meta Graph: provider meta_graph, JSON value: {"pageId":"...","pageAccessToken":"..."}. The token needs Page content publishing permissions.
- YouTube Data API: provider youtube_data, JSON value: {"accessToken":"..."} or {"refreshToken":"..."}. Refresh-token use also requires server-side GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET.

The Meta and YouTube credentials must be Owner-authorized OAuth credentials for the specific Page/channel. Do not use a user password or a general Google API key for publishing.

## Operational limitations / honest status

- Customer Auto-Pilot currently generates a structured plan with Gemini. It does not automatically send customer messages or modify external accounts; each such action needs its own reviewed executor and approval.
- Runway's returned media URL is temporary. The worker reports that no durable storage copy exists; download/storage integration must be completed before treating the artifact as long-term.
- YouTube uploads are limited to known-size HTTPS video assets from the explicit media-host allowlist and 64 MB maximum in this implementation. Other sources fail closed.
- Instagram publishing, Reels, TikTok, X and LinkedIn are not enabled by this implementation. The UI only offers Facebook Page and YouTube.
- Production migration, Render deployment, OAuth account setup and secret creation are not performed by CI or this branch.

## Required Phase 4 migration

20261201_003_phase4_active_services.sql creates the public-share table/RLS and extends the approval provider/action allowlists. It is a migration file only. Keep RUN_DB_MIGRATIONS=false; do not apply it to Production without separate approval.
