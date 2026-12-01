-- Phase 3: durable approval isolation and shared rate-limit counters.
-- Forward-only: updates approval metadata and adds security objects; it does not delete tasks.
-- CI/staging rehearsal only; never auto-applied in Production.

BEGIN;

CREATE INDEX IF NOT EXISTS action_approval_owner_history_idx
  ON action_approval_requests (owner_id, tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS security_rate_limit_buckets (
  bucket_hash CHAR(64) PRIMARY KEY CHECK (bucket_hash ~ '^[0-9a-f]{64}$'),
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 1),
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS security_rate_limit_expiry_idx
  ON security_rate_limit_buckets (expires_at);

-- Reclassify durable task approvals from a server-owned task-type allowlist.
-- Unknown historical task types are rejected rather than silently treated as free.
CREATE OR REPLACE FUNCTION create_agent_task_approval_request()
RETURNS TRIGGER LANGUAGE plpgsql AS $phase3$
DECLARE tenant_owner UUID;
DECLARE payload_digest CHAR(64);
DECLARE provider_match TEXT[];
DECLARE provider_name TEXT;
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
      ('gemini','google','openai','brave','runway','elevenlabs','n8n','youtube','google_sheets','sheets','github','publishing_webhook','internal','none') THEN
      RAISE EXCEPTION 'Unknown provider cannot enter the approval queue';
    END IF;
  END LOOP;
  SELECT owner_user_id INTO tenant_owner FROM app_tenants WHERE id = NEW.tenant_id;
  IF tenant_owner IS NULL THEN
    RAISE EXCEPTION 'Approval request cannot be created without a tenant Owner';
  END IF;
  -- Resolve RLS context from authoritative database relationships, never from request data.
  PERFORM set_config('app.owner_id', tenant_owner::text, true);
  PERFORM set_config('app.tenant_id', NEW.tenant_id::text, true);
  payload_digest := encode(public.digest(convert_to(
    NEW.task_type || E'\n' || NEW.original_prompt || E'\n' || NEW.payload::text, 'UTF8'
  ), 'sha256'), 'hex');
  INSERT INTO action_approval_requests
    (tenant_id, owner_id, requested_by, task_id, action_type, cost_class, payload, payload_hash)
  VALUES (
    NEW.tenant_id, tenant_owner, NEW.owner_id::uuid, NEW.id, 'agent_task',
    CASE WHEN NEW.task_type = 'read_only' THEN 'free' ELSE 'paid' END,
    jsonb_build_object('taskType', NEW.task_type, 'promptHash', encode(public.digest(convert_to(NEW.original_prompt, 'UTF8'), 'sha256'), 'hex')),
    payload_digest
  );
  RETURN NEW;
END;
$phase3$;

UPDATE action_approval_requests approval
   SET cost_class = CASE WHEN task.task_type = 'read_only' THEN 'free' ELSE 'paid' END,
       status = CASE WHEN task.task_type IN ('read_only','user_request','code_change','automation','media_generation','integration','research')
                     THEN approval.status ELSE 'rejected' END,
       rejected_at = CASE WHEN task.task_type IN ('read_only','user_request','code_change','automation','media_generation','integration','research')
                          THEN approval.rejected_at ELSE COALESCE(approval.rejected_at, NOW()) END,
       payload = jsonb_build_object('taskType', task.task_type,
         'promptHash', encode(public.digest(convert_to(task.original_prompt, 'UTF8'), 'sha256'), 'hex')),
       updated_at = NOW()
  FROM agent_tasks task
 WHERE approval.task_id = task.id
   AND approval.action_type = 'agent_task';

ALTER TABLE action_approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE action_approval_requests FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS action_approval_requests_owner_tenant_isolation ON action_approval_requests;
CREATE POLICY action_approval_requests_owner_tenant_isolation
  ON action_approval_requests
  USING (
    owner_id = NULLIF(current_setting('app.owner_id', true), '')::uuid
    AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  )
  WITH CHECK (
    owner_id = NULLIF(current_setting('app.owner_id', true), '')::uuid
    AND tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

COMMENT ON TABLE action_approval_requests IS
  'Unified approval requests. FORCE RLS requires transaction-local app.owner_id and app.tenant_id for every access.';
COMMENT ON TABLE security_rate_limit_buckets IS
  'Shared fixed-window rate-limit counters. Keys are SHA-256 digests; raw IPs, session IDs and tokens are never stored.';

COMMIT;
