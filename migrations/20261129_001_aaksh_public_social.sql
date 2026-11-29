-- Public AAKSH community fields and cross-tenant interactions.
-- Existing workspace posts remain private by default.
BEGIN;

ALTER TABLE aaksh_social_posts
  ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'workspace'
    CHECK (visibility IN ('workspace', 'public')),
  ADD COLUMN IF NOT EXISTS media_url TEXT;

CREATE TABLE IF NOT EXISTS aaksh_social_profiles (
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  username TEXT NOT NULL CHECK (username ~ '^[a-z0-9_]{3,30}$'),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 80),
  bio TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 500),
  avatar_url TEXT,
  is_public BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, user_id),
  CONSTRAINT aaksh_social_profiles_username_unique UNIQUE (username)
);

CREATE INDEX IF NOT EXISTS aaksh_social_profiles_tenant_idx
  ON aaksh_social_profiles (tenant_id, username);

CREATE TABLE IF NOT EXISTS aaksh_social_public_likes (
  post_id UUID NOT NULL REFERENCES aaksh_social_posts(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS aaksh_social_public_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES aaksh_social_posts(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  author_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS aaksh_social_public_comments_post_idx
  ON aaksh_social_public_comments (post_id, created_at ASC);

COMMENT ON COLUMN aaksh_social_posts.visibility IS
  'workspace posts are visible only inside their tenant; public posts require an explicitly public author profile.';
COMMENT ON TABLE aaksh_social_public_likes IS
  'Cross-tenant interactions are allowed only for posts explicitly marked public.';
COMMENT ON TABLE aaksh_social_public_comments IS
  'Cross-tenant comments are allowed only for posts explicitly marked public.';

COMMIT;
