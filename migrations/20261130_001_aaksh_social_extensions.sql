-- Tenant-scoped AAKSH social extensions: expiring stories, follows, and reel metadata.
BEGIN;

CREATE TABLE IF NOT EXISTS aaksh_social_follows (
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  follower_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  followed_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, follower_user_id, followed_user_id),
  CONSTRAINT aaksh_social_follows_not_self CHECK (follower_user_id <> followed_user_id)
);
CREATE INDEX IF NOT EXISTS aaksh_social_follows_followed_idx
  ON aaksh_social_follows (tenant_id, followed_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS aaksh_social_stories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  author_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 1000),
  media_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  CONSTRAINT aaksh_social_stories_content_check CHECK (length(trim(body)) > 0 OR media_url IS NOT NULL),
  CONSTRAINT aaksh_social_stories_id_tenant_unique UNIQUE (id, tenant_id)
);
CREATE INDEX IF NOT EXISTS aaksh_social_stories_active_idx
  ON aaksh_social_stories (tenant_id, expires_at DESC)
  WHERE expires_at > NOW();

CREATE TABLE IF NOT EXISTS aaksh_social_reels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  author_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  caption TEXT NOT NULL DEFAULT '' CHECK (length(caption) <= 2000),
  media_url TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  CONSTRAINT aaksh_social_reels_id_tenant_unique UNIQUE (id, tenant_id)
);
CREATE INDEX IF NOT EXISTS aaksh_social_reels_feed_idx
  ON aaksh_social_reels (tenant_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS aaksh_social_reel_likes (
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  reel_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, reel_id, user_id),
  CONSTRAINT aaksh_social_reel_likes_reel_tenant_fk
    FOREIGN KEY (reel_id, tenant_id) REFERENCES aaksh_social_reels(id, tenant_id) ON DELETE CASCADE
);

COMMENT ON TABLE aaksh_social_follows IS 'Tenant-scoped one-way follow graph; never exposes cross-tenant users.';
COMMENT ON TABLE aaksh_social_stories IS 'Tenant-scoped 24-hour story metadata; media is referenced by HTTPS URL.';
COMMENT ON TABLE aaksh_social_reels IS 'Tenant-scoped short-video feed metadata; media is referenced by HTTPS URL.';

COMMIT;
