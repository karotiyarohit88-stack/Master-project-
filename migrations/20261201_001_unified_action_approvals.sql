BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS action_approval_requests (
  approval_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  requested_by UUID NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  task_id UUID UNIQUE REFERENCES agent_tasks(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL CHECK (action_type IN ('agent_task','code_proposal','autopilot','video_generation','publishing','external_impact','paid_spending')),
  cost_class TEXT NOT NULL DEFAULT 'free' CHECK (cost_class IN ('free','paid','spending')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_hash CHAR(64) NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired','consumed')),
  approved_by UUID REFERENCES app_users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  rejected_by UUID REFERENCES app_users(id) ON DELETE RESTRICT,
  rejected_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (expires_at > created_at),
  CHECK ((status <> 'approved') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS action_approval_tenant_pending_idx
  ON action_approval_requests (tenant_id, created_at DESC)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS action_approval_expiry_idx
  ON action_approval_requests (expires_at)
  WHERE status = 'pending';

-- Automatically bind every durable agent task to a pending, immutable approval request.
CREATE OR REPLACE FUNCTION create_agent_task_approval_request()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE tenant_owner UUID;
DECLARE payload_digest CHAR(64);
BEGIN
  SELECT owner_user_id INTO tenant_owner FROM app_tenants WHERE id = NEW.tenant_id;
  IF tenant_owner IS NULL THEN
    RAISE EXCEPTION 'Approval request cannot be created without a tenant Owner';
  END IF;
  payload_digest := encode(public.digest(convert_to(
    NEW.task_type || E'\n' || NEW.original_prompt || E'\n' || NEW.payload::text, 'UTF8'
  ), 'sha256'), 'hex');
  INSERT INTO action_approval_requests
    (tenant_id, owner_id, requested_by, task_id, action_type, cost_class, payload, payload_hash)
  VALUES (
    NEW.tenant_id, tenant_owner, NEW.owner_id::uuid, NEW.id, 'agent_task',
    CASE WHEN NEW.task_type IN ('automation','media_generation','integration','research','video_generation','publishing','external_impact') THEN 'paid' ELSE 'free' END,
    jsonb_build_object('taskType', NEW.task_type, 'prompt', NEW.original_prompt, 'payload', NEW.payload),
    payload_digest
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS agent_tasks_require_unified_approval ON agent_tasks;
CREATE TRIGGER agent_tasks_require_unified_approval
AFTER INSERT ON agent_tasks
FOR EACH ROW WHEN (NEW.requires_approval = TRUE)
EXECUTE FUNCTION create_agent_task_approval_request();

-- Existing queued/retryable work must be re-approved by the Tenant Owner.
UPDATE agent_tasks
   SET status='waiting_approval', approved_by=NULL, approved_at=NULL, updated_at=NOW()
 WHERE requires_approval=TRUE AND status IN ('queued','retry_wait');

INSERT INTO action_approval_requests
  (tenant_id, owner_id, requested_by, task_id, action_type, cost_class, payload, payload_hash)
SELECT task.tenant_id, tenant.owner_user_id, task.owner_id::uuid, task.id, 'agent_task',
       CASE WHEN task.task_type IN ('automation','media_generation','integration','research','video_generation','publishing','external_impact') THEN 'paid' ELSE 'free' END,
       jsonb_build_object('taskType', task.task_type, 'prompt', task.original_prompt, 'payload', task.payload),
       encode(public.digest(convert_to(
         task.task_type || E'\\n' || task.original_prompt || E'\\n' || task.payload::text, 'UTF8'
       ), 'sha256'), 'hex')
  FROM agent_tasks task
  JOIN app_tenants tenant ON tenant.id=task.tenant_id
 WHERE task.requires_approval=TRUE
   AND task.status='waiting_approval'
   AND NOT EXISTS (SELECT 1 FROM action_approval_requests approval WHERE approval.task_id=task.id);

ALTER TABLE agent_tasks
  ADD COLUMN IF NOT EXISTS approval_request_id UUID
  REFERENCES action_approval_requests(approval_id) ON DELETE RESTRICT;

UPDATE agent_tasks task
   SET approval_request_id = approval.approval_id
  FROM action_approval_requests approval
 WHERE approval.task_id = task.id
   AND task.approval_request_id IS NULL;

COMMIT;
