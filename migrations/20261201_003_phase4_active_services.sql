-- Phase 4: tenant-scoped public share links and provider allowlist extension.
-- This migration is CI/staging-prepared only. It is NOT applied automatically in Production.

BEGIN;

CREATE TABLE IF NOT EXISTS phase4_public_share_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  created_by UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  token_hash CHAR(64) NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  content JSONB NOT NULL CHECK (octet_length(content::text) <= 10000),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > created_at)
);
ALTER TABLE action_approval_requests DROP CONSTRAINT IF EXISTS action_approval_requests_action_type_check;
ALTER TABLE action_approval_requests ADD CONSTRAINT action_approval_requests_action_type_check
  CHECK (action_type IN ('agent_task','code_proposal','autopilot','video_generation','publishing','external_impact','paid_spending','public_share'));

CREATE INDEX IF NOT EXISTS phase4_share_owner_history_idx
  ON phase4_public_share_links (tenant_id,owner_id,created_at DESC);
CREATE INDEX IF NOT EXISTS phase4_share_expiry_idx
  ON phase4_public_share_links (expires_at) WHERE revoked_at IS NULL;

ALTER TABLE phase4_public_share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE phase4_public_share_links FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS phase4_share_owner_tenant_policy ON phase4_public_share_links;
CREATE POLICY phase4_share_owner_tenant_policy ON phase4_public_share_links
  USING (
    owner_id = NULLIF(current_setting('app.owner_id',true),'')::uuid
    AND tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid
  )
  WITH CHECK (
    owner_id = NULLIF(current_setting('app.owner_id',true),'')::uuid
    AND tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid
  );

CREATE OR REPLACE FUNCTION resolve_phase4_public_share(p_token_hash TEXT)
RETURNS TABLE(id UUID,title TEXT,content JSONB,expires_at TIMESTAMPTZ,created_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $phase4$
  SELECT s.id,s.title,s.content,s.expires_at,s.created_at
    FROM public.phase4_public_share_links s
   WHERE s.token_hash = p_token_hash
     AND s.revoked_at IS NULL
     AND s.expires_at > NOW()
   LIMIT 1;
$phase4$;
REVOKE ALL ON FUNCTION resolve_phase4_public_share(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_phase4_public_share(TEXT) TO PUBLIC;

-- Extend the Phase 3 trigger's explicit provider allowlist. Unknown values remain blocked.
CREATE OR REPLACE FUNCTION create_agent_task_approval_request()
RETURNS TRIGGER LANGUAGE plpgsql AS $phase4$
DECLARE
  tenant_owner UUID;
  payload_digest CHAR(64);
  provider_match TEXT[];
  provider_name TEXT;
BEGIN
  IF NEW.task_type NOT IN ('read_only','user_request','code_change','automation','media_generation','integration','research') THEN
    RAISE EXCEPTION 'Unclassified task type cannot enter the approval queue';
  END IF;
  IF NEW.payload::text ~* '"(authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|password|secret|secrets|cookie|credential|private[-_]?key)"[[:space:]]*:' THEN
    RAISE EXCEPTION 'Secret-bearing task payload cannot enter the approval queue';
  END IF;
  IF NEW.payload::text ~* '"[^"]*provider[^"]*"[[:space:]]*:[[:space:]]*[^"]' THEN
    RAISE EXCEPTION 'Provider fields must be explicit strings';
  END IF;
  FOR provider_match IN
    SELECT regexp_matches(NEW.payload::text,
      '"[^"]*provider[^"]*"[[:space:]]*:[[:space:]]*"([^"]+)"', 'g')
  LOOP
    provider_name := lower(provider_match[1]);
    IF provider_name NOT IN
      ('gemini','google','openai','brave','runway','elevenlabs','n8n','youtube','youtube_data','meta_graph','google_sheets','sheets','github','publishing_webhook','internal','none') THEN
      RAISE EXCEPTION 'Unknown provider cannot enter the approval queue';
    END IF;
  END LOOP;
  SELECT owner_user_id INTO tenant_owner FROM app_tenants WHERE id = NEW.tenant_id;
  IF tenant_owner IS NULL THEN
    RAISE EXCEPTION 'Approval request cannot be created without a tenant Owner';
  END IF;
  PERFORM set_config('app.owner_id', tenant_owner::text, true);
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true);
  payload_digest := encode(public.digest(convert_to(
    NEW.task_type || E'\n' || NEW.original_prompt || E'\n' || NEW.payload::text, 'UTF8'
  ), 'sha256'), 'hex');
  INSERT INTO action_approval_requests
    (tenant_id,owner_id,requested_by,task_id,action_type,cost_class,payload,payload_hash)
  VALUES (
    NEW.tenant_id,tenant_owner,NEW.owner_id::uuid,NEW.id,'agent_task',
    CASE WHEN NEW.task_type='read_only' OR (NEW.task_type='integration' AND NEW.payload->>'provider' IN ('meta_graph','youtube_data')) THEN 'free' ELSE 'paid' END,
    jsonb_build_object(
      'taskType',NEW.task_type,
      'module',LEFT(COALESCE(NEW.payload->>'module',''),80),
      'action',LEFT(COALESCE(NEW.payload->>'action',''),80),
      'summary',LEFT(COALESCE(NEW.payload->>'summary',NEW.original_prompt),240),
      'provider',NEW.payload->>'provider',
      'platform',NEW.payload->>'platform',
      'promptHash',encode(public.digest(convert_to(NEW.original_prompt,'UTF8'),'sha256'),'hex')
    ),
    payload_digest
  );
  RETURN NEW;
END;
$phase4$;

COMMIT;
