-- AAKSH direct messaging: tenant-scoped conversations and messages.
-- Additive only. This file is NOT applied automatically by this change.
-- All API reads/writes must still constrain tenant_id and authenticated participant.
BEGIN;

CREATE TABLE IF NOT EXISTS aaksh_social_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  conversation_type TEXT NOT NULL DEFAULT 'direct'
    CHECK (conversation_type IN ('direct', 'group')),
  title TEXT,
  created_by UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  direct_pair_key TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_message_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  CONSTRAINT aaksh_social_conversations_id_tenant_unique UNIQUE (id, tenant_id),
  CONSTRAINT aaksh_social_conversations_type_key_check CHECK (
    (conversation_type = 'direct' AND direct_pair_key IS NOT NULL AND title IS NULL)
    OR (conversation_type = 'group' AND direct_pair_key IS NULL)
  ),
  CONSTRAINT aaksh_social_conversations_title_check CHECK (
    title IS NULL OR length(trim(title)) BETWEEN 1 AND 120
  )
);

-- The API builds this key from the two authenticated workspace user IDs in sorted order.
CREATE UNIQUE INDEX IF NOT EXISTS aaksh_social_conversations_direct_pair_idx
  ON aaksh_social_conversations (tenant_id, direct_pair_key)
  WHERE conversation_type = 'direct' AND archived_at IS NULL;

CREATE INDEX IF NOT EXISTS aaksh_social_conversations_inbox_idx
  ON aaksh_social_conversations (tenant_id, last_message_at DESC NULLS LAST, updated_at DESC)
  WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS aaksh_social_conversation_participants (
  tenant_id UUID NOT NULL,
  conversation_id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_read_at TIMESTAMPTZ,
  muted_until TIMESTAMPTZ,
  PRIMARY KEY (conversation_id, user_id),
  CONSTRAINT aaksh_social_conversation_participants_conversation_fk
    FOREIGN KEY (conversation_id, tenant_id)
    REFERENCES aaksh_social_conversations (id, tenant_id) ON DELETE CASCADE,
  CONSTRAINT aaksh_social_conversation_participants_tenant_user_fk
    FOREIGN KEY (tenant_id, user_id)
    REFERENCES app_tenant_memberships (tenant_id, user_id) ON DELETE CASCADE,
  CONSTRAINT aaksh_social_conversation_participants_scope_unique
    UNIQUE (conversation_id, tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS aaksh_social_conversation_participants_inbox_idx
  ON aaksh_social_conversation_participants (tenant_id, user_id, conversation_id);

CREATE TABLE IF NOT EXISTS aaksh_social_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  conversation_id UUID NOT NULL,
  sender_user_id UUID NOT NULL,
  client_message_id TEXT,
  body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 5000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  edited_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  CONSTRAINT aaksh_social_messages_id_scope_unique
    UNIQUE (id, tenant_id, conversation_id),
  CONSTRAINT aaksh_social_messages_conversation_fk
    FOREIGN KEY (conversation_id, tenant_id)
    REFERENCES aaksh_social_conversations (id, tenant_id) ON DELETE CASCADE,
  CONSTRAINT aaksh_social_messages_sender_participant_fk
    FOREIGN KEY (conversation_id, tenant_id, sender_user_id)
    REFERENCES aaksh_social_conversation_participants (conversation_id, tenant_id, user_id)
    ON DELETE CASCADE,
  CONSTRAINT aaksh_social_messages_client_id_check
    CHECK (client_message_id IS NULL OR length(client_message_id) BETWEEN 1 AND 128)
);

CREATE UNIQUE INDEX IF NOT EXISTS aaksh_social_messages_idempotency_idx
  ON aaksh_social_messages (tenant_id, conversation_id, sender_user_id, client_message_id)
  WHERE client_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS aaksh_social_messages_history_idx
  ON aaksh_social_messages (tenant_id, conversation_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS aaksh_social_messages_sender_idx
  ON aaksh_social_messages (tenant_id, sender_user_id, created_at DESC);

COMMENT ON TABLE aaksh_social_conversations IS
  'Tenant-scoped direct and group conversations. Direct pair keys are generated server-side from sorted authenticated participant IDs.';
COMMENT ON TABLE aaksh_social_conversation_participants IS
  'Conversation membership is restricted to active tenant membership rows by a composite foreign key.';
COMMENT ON TABLE aaksh_social_messages IS
  'Tenant-scoped messages. Composite foreign keys ensure the sender is a conversation participant and reply/history queries remain scoped.';

COMMIT;
