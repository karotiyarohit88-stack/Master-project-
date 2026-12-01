-- Phase 3: durable approval isolation and shared rate-limit counters.
-- Additive only. This migration is for CI/staging rehearsal; never auto-applied in production.

BEGIN;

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

COMMENT ON TABLE action_approval_requests IS
  'Unified approval requests. FORCE RLS requires transaction-local app.owner_id and app.tenant_id for every access.';
COMMENT ON TABLE security_rate_limit_buckets IS
  'Shared fixed-window rate-limit counters. Keys are SHA-256 digests; raw IPs, session IDs and tokens are never stored.';

COMMIT;
