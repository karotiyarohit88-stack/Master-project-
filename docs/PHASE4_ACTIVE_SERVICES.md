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


## Phase 4.5 — Voiceover, FFmpeg assembly and Meta media publishing

- Marketing video worker now requires the encrypted Owner secrets `elevenlabs` and `media_storage` in addition to the Runway secret. The ElevenLabs request uses `eleven_flash_v2_5`; FFmpeg muxes the synthesized MP3 narration with the generated video.
- Configure the `media_storage` Owner secret as JSON with a short-lived presigned HTTPS PUT URL and a public HTTPS URL, for example: `{"putUrl":"https://storage.googleapis.com/…signed…","publicUrl":"https://storage.googleapis.com/…/render.mp4","contentType":"video/mp4"}`. Use a narrowly scoped, single-object upload URL. The public URL must be on the existing approved media-host allowlist. Do not store a permanent storage access key in this secret.
- The worker requires an installed FFmpeg binary (or `FFMPEG_PATH` server environment setting). Missing ElevenLabs, FFmpeg or storage setup fails the task; it never returns a completed media result. The final output URL and byte count are stored in the durable agent task result; local temp files are deleted.
- Post Automation now supports Facebook Page image/video media and Instagram Business image/Reels publishing through Meta Graph API. Configure the encrypted `meta_graph` secret as JSON containing `pageId`, `pageAccessToken`, and, for Instagram, `instagramUserId`. The Instagram account must be a Business/Creator account linked to that Page with the required publishing permissions.
- Requests must include a public approved-host `imageUrl` or `videoUrl`; URLs are validated server-side. Instagram container processing is polled and only a confirmed media publication ID is returned as published.
- These are approval-gated queued actions. The existing database trigger creates the Phase 3 approval record; unknown providers remain blocked. Emergency Halt is rechecked before provider calls and before Instagram publication.
- No Dashboard layout/navigation redesign, Production migration, Render deployment, or environment mutation is included. The existing Phase 4 migration remains separately gated; no new Production migration is required for this worker/result implementation.
