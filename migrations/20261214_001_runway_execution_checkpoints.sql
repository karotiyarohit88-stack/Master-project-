-- Durable provider execution checkpoints for resumable media tasks.
-- Prepared on the feature branch only; never applied automatically.

BEGIN;

ALTER TABLE agent_tasks
  ADD COLUMN IF NOT EXISTS execution_state JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN agent_tasks.execution_state IS
  'Worker-owned execution checkpoints. Kept separate from the Owner-approved immutable payload hash.';

CREATE INDEX IF NOT EXISTS agent_tasks_runway_resume_idx
  ON agent_tasks (tenant_id, updated_at DESC)
  WHERE task_type = 'media_generation'
    AND execution_state ? 'runwayTaskId';

COMMIT;
