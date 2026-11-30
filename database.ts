import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(moduleDir, 'migrations');
const MIGRATION_LOCK_KEY = 'master-project-ai-agent:migrations:v1';

let pool: Pool | null = null;

function getDatabaseUrl(): string {
  return (process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
}

export function getPostgresPool(): Pool | null {
  const connectionString = getDatabaseUrl();
  if (!connectionString) return null;

  if (!pool) {
    const max = Number.parseInt(process.env.PG_POOL_MAX || '10', 10);
    const connectionTimeoutMillis = Number.parseInt(
      process.env.PG_CONNECTION_TIMEOUT_MS || '5000',
      10
    );

    pool = new Pool({
      connectionString,
      max: Number.isFinite(max) ? Math.min(Math.max(max, 1), 30) : 10,
      connectionTimeoutMillis: Number.isFinite(connectionTimeoutMillis)
        ? Math.min(Math.max(connectionTimeoutMillis, 1000), 30000)
        : 5000,
      idleTimeoutMillis: 30000,
      application_name: 'master-project-ai-agent',
    });

    pool.on('error', (error: Error) => {
      // Do not log connection strings, credentials, or raw driver configuration.
      console.error('Unexpected PostgreSQL pool error:', error.message);
    });
  }

  return pool;
}

export async function checkPostgresConnection(connectionStringOverride?: string): Promise<{
  configured: boolean;
  connected: boolean;
  database?: string;
  serverVersion?: string;
  latencyMs?: number;
  error?: string;
}> {
  const configuredUrl = connectionStringOverride?.trim() || getDatabaseUrl();
  if (!configuredUrl) {
    return { configured: false, connected: false, error: 'DATABASE_URL is not configured.' };
  }

  const usesTemporaryPool = Boolean(connectionStringOverride?.trim() && connectionStringOverride.trim() !== getDatabaseUrl());
  const databasePool = usesTemporaryPool
    ? new Pool({ connectionString: configuredUrl, connectionTimeoutMillis: 5000, max: 1 })
    : getPostgresPool();
  if (!databasePool) {
    return { configured: false, connected: false, error: 'DATABASE_URL is not configured.' };
  }

  const startedAt = Date.now();
  try {
    const result = await databasePool.query<{
      database_name: string;
      server_version: string;
    }>(
      'SELECT current_database() AS database_name, current_setting(\'server_version\') AS server_version'
    );
    return {
      configured: true,
      connected: true,
      database: result.rows[0]?.database_name,
      serverVersion: result.rows[0]?.server_version,
      latencyMs: Date.now() - startedAt,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown PostgreSQL connection error';
    return {
      configured: true,
      connected: false,
      latencyMs: Date.now() - startedAt,
      error: message.slice(0, 240),
    };
  } finally {
    if (usesTemporaryPool) await databasePool.end();
  }
}

/**
 * Idempotently creates the authentication and workspace foundation required
 * by First Owner, OTP, sessions, and invitations. This is a narrow additive
 * bootstrap, not the full application migration runner.
 */
let coreAuthSchemaPromise: Promise<void> | null = null;

export async function ensureCoreAuthSchema(): Promise<void> {
  if (coreAuthSchemaPromise) return coreAuthSchemaPromise;
  const databasePool = getPostgresPool();
  if (!databasePool) throw new Error('DATABASE_URL is not configured.');

  coreAuthSchemaPromise = (async () => {
    await databasePool.query(`
      CREATE TABLE IF NOT EXISTS app_users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
        status TEXT NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended')),
        email_verified_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_login_at TIMESTAMPTZ,
        CONSTRAINT app_users_email_nonempty CHECK (length(trim(email)) > 3),
        CONSTRAINT app_users_password_hash_nonempty CHECK (length(password_hash) >= 32)
      )
    `);
    await databasePool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS app_users_email_normalized_idx
        ON app_users (lower(trim(email)))
    `);
    await databasePool.query(`
      CREATE TABLE IF NOT EXISTS app_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        session_token_hash CHAR(64) NOT NULL UNIQUE,
        csrf_token_hash CHAR(64) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        user_agent TEXT,
        ip_fingerprint CHAR(64),
        CONSTRAINT app_sessions_expiry_after_creation CHECK (expires_at > created_at)
      )
    `);
    await databasePool.query(`
      CREATE INDEX IF NOT EXISTS app_sessions_user_active_idx
        ON app_sessions (user_id, expires_at DESC) WHERE revoked_at IS NULL
    `);
    await databasePool.query(`
      CREATE INDEX IF NOT EXISTS app_sessions_expiry_cleanup_idx
        ON app_sessions (expires_at) WHERE revoked_at IS NULL
    `);
    await databasePool.query(`
      CREATE TABLE IF NOT EXISTS app_tenants (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        display_name TEXT NOT NULL,
        owner_user_id UUID NOT NULL UNIQUE REFERENCES app_users(id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT app_tenants_display_name_nonempty CHECK (length(trim(display_name)) > 0)
      )
    `);
    await databasePool.query(`
      CREATE TABLE IF NOT EXISTS app_tenant_memberships (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id UUID NOT NULL REFERENCES app_tenants(id) ON DELETE RESTRICT,
        user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        membership_role TEXT NOT NULL DEFAULT 'member' CHECK (membership_role IN ('owner', 'admin', 'member')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (tenant_id, user_id)
      )
    `);
    await databasePool.query(`
      CREATE INDEX IF NOT EXISTS app_tenant_memberships_user_active_idx
        ON app_tenant_memberships (user_id, tenant_id) WHERE status = 'active'
    `);
    await databasePool.query(`
      CREATE TABLE IF NOT EXISTS app_invitations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
        invite_token_hash CHAR(64) NOT NULL UNIQUE,
        created_by UUID REFERENCES app_users(id) ON DELETE SET NULL,
        tenant_id UUID REFERENCES app_tenants(id) ON DELETE RESTRICT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        accepted_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ,
        CONSTRAINT app_invitations_expiry_after_creation CHECK (expires_at > created_at)
      )
    `);
    await databasePool.query(`
      ALTER TABLE app_invitations ADD COLUMN IF NOT EXISTS tenant_id UUID
        REFERENCES app_tenants(id) ON DELETE RESTRICT
    `);
    await databasePool.query(`
      CREATE INDEX IF NOT EXISTS app_invitations_email_pending_idx
        ON app_invitations (lower(trim(email)), expires_at DESC)
        WHERE accepted_at IS NULL AND revoked_at IS NULL
    `);
    await databasePool.query(`
      CREATE INDEX IF NOT EXISTS app_invitations_expiry_cleanup_idx
        ON app_invitations (expires_at)
        WHERE accepted_at IS NULL AND revoked_at IS NULL
    `);
    await databasePool.query(`
      CREATE INDEX IF NOT EXISTS app_invitations_tenant_pending_idx
        ON app_invitations (tenant_id, expires_at DESC)
        WHERE accepted_at IS NULL AND revoked_at IS NULL
    `);
    await databasePool.query(`
      CREATE TABLE IF NOT EXISTS app_email_otp_challenges (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        challenge_token_hash CHAR(64) NOT NULL UNIQUE,
        email TEXT NOT NULL,
        purpose TEXT NOT NULL CHECK (purpose IN ('login', 'bootstrap_owner', 'invitation')),
        otp_hash CHAR(64) NOT NULL,
        pending_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
        user_id UUID REFERENCES app_users(id) ON DELETE CASCADE,
        invitation_id UUID REFERENCES app_invitations(id) ON DELETE CASCADE,
        attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 5),
        max_attempts SMALLINT NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 5),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        resend_after TIMESTAMPTZ NOT NULL,
        verified_at TIMESTAMPTZ,
        consumed_at TIMESTAMPTZ,
        invalidated_at TIMESTAMPTZ,
        CONSTRAINT app_email_otp_expiry_after_creation CHECK (expires_at > created_at),
        CONSTRAINT app_email_otp_resend_after_creation CHECK (resend_after >= created_at)
      )
    `);
    await databasePool.query(`
      CREATE INDEX IF NOT EXISTS app_email_otp_email_pending_idx
        ON app_email_otp_challenges (lower(trim(email)), purpose, created_at DESC)
        WHERE consumed_at IS NULL AND invalidated_at IS NULL
    `);
    await databasePool.query(`
      CREATE INDEX IF NOT EXISTS app_email_otp_expiry_idx
        ON app_email_otp_challenges (expires_at)
        WHERE consumed_at IS NULL AND invalidated_at IS NULL
    `);
    // Restore an initial workspace for any legacy Owner lacking one.
    await databasePool.query(`
      INSERT INTO app_tenants (display_name, owner_user_id)
      SELECT COALESCE(NULLIF(trim(u.display_name), ''), u.email) || ' Workspace', u.id
        FROM app_users u
       WHERE u.role = 'owner'
         AND NOT EXISTS (SELECT 1 FROM app_tenants t WHERE t.owner_user_id = u.id)
      ON CONFLICT (owner_user_id) DO NOTHING
    `);
    await databasePool.query(`
      INSERT INTO app_tenant_memberships (tenant_id, user_id, membership_role)
      SELECT t.id, t.owner_user_id, 'owner'
        FROM app_tenants t
      ON CONFLICT (tenant_id, user_id) DO NOTHING
    `);
  })().catch((error) => {
    coreAuthSchemaPromise = null;
    throw error;
  });
  return coreAuthSchemaPromise;
}

/** Backward-compatible name retained for existing OTP callers. */
export const ensureOtpChallengeSchema = ensureCoreAuthSchema;

export async function getPostgresMigrationStatus(): Promise<{
  migrationTableExists: boolean;
  appliedMigrations: string[];
}> {
  const databasePool = getPostgresPool();
  if (!databasePool) return { migrationTableExists: false, appliedMigrations: [] };

  try {
    const result = await databasePool.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version ASC'
    );
    return { migrationTableExists: true, appliedMigrations: result.rows.map((row) => row.version) };
  } catch (error) {
    if ((error as { code?: string })?.code === '42P01') {
      return { migrationTableExists: false, appliedMigrations: [] };
    }
    throw error;
  }
}

async function runMigration(client: PoolClient, version: string, sql: string, checksum: string) {
  await client.query('BEGIN');
  try {
    // Existing migration files include their own transaction wrappers. Strip only
    // those wrappers so the migration record and DDL commit atomically together.
    const body = sql
      .replace(/\bBEGIN\s*;/i, '')
      .replace(/COMMIT\s*;?\s*$/i, '');

    await client.query(body);
    await client.query(
      'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
      [version, checksum]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

/**
 * Apply exactly one explicitly approved migration. This deliberately does not
 * sweep or auto-apply every pending SQL file during application startup.
 */
export async function applyApprovedSocialExtensionsMigration(): Promise<{
  applied: string[];
  alreadyApplied: string[];
}> {
  const version = '20261130_001_aaksh_social_extensions.sql';
  const databasePool = getPostgresPool();
  if (!databasePool) throw new Error('DATABASE_URL is not configured.');

  const client = await databasePool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, version), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const existing = await client.query<{ checksum: string }>(
      'SELECT checksum FROM schema_migrations WHERE version = $1',
      [version]
    );

    if (existing.rowCount) {
      if (existing.rows[0].checksum.trim() !== checksum) {
        throw new Error(`Applied migration ${version} has changed. Refusing to continue.`);
      }
      return { applied: [], alreadyApplied: [version] };
    }

    await runMigration(client, version, sql, checksum);
    return { applied: [version], alreadyApplied: [] };
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATION_LOCK_KEY]);
    } finally {
      client.release();
    }
  }
}


/**
 * Apply exactly the approved core Social Feed migration. This is intentionally
 * separate from the general migration sweep and leaves prior migrations immutable.
 */
export async function applyApprovedSocialCoreMigration(): Promise<{
  applied: string[];
  alreadyApplied: string[];
}> {
  const version = '20261130_002_aaksh_social_core.sql';
  const databasePool = getPostgresPool();
  if (!databasePool) throw new Error('DATABASE_URL is not configured.');

  const client = await databasePool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, version), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const existing = await client.query<{ checksum: string }>(
      'SELECT checksum FROM schema_migrations WHERE version = $1',
      [version]
    );

    if (existing.rowCount) {
      if (existing.rows[0].checksum.trim() !== checksum) {
        throw new Error(`Applied migration ${version} has changed. Refusing to continue.`);
      }
      return { applied: [], alreadyApplied: [version] };
    }

    await runMigration(client, version, sql, checksum);
    return { applied: [version], alreadyApplied: [] };
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATION_LOCK_KEY]);
    } finally {
      client.release();
    }
  }
}

export async function applyPendingPostgresMigrations(): Promise<{
  applied: string[];
  alreadyApplied: string[];
}> {
  if (process.env.RUN_DB_MIGRATIONS !== 'true') {
    throw new Error('Database migrations are disabled. Set RUN_DB_MIGRATIONS=true for an explicitly approved migration run.');
  }

  const databasePool = getPostgresPool();
  if (!databasePool) throw new Error('DATABASE_URL is not configured.');

  const client = await databasePool.connect();
  const applied: string[] = [];
  const alreadyApplied: string[] = [];

  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const files = (await fs.readdir(MIGRATIONS_DIR))
      .filter((file) => /^\d{8}_\d{3}_.+\.sql$/.test(file))
      .sort();

    for (const file of files) {
      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await client.query<{ checksum: string }>(
        'SELECT checksum FROM schema_migrations WHERE version = $1',
        [file]
      );

      if (existing.rowCount) {
        if (existing.rows[0].checksum.trim() !== checksum) {
          throw new Error(`Applied migration ${file} has changed. Create a new forward-only migration instead of editing it.`);
        }
        alreadyApplied.push(file);
        continue;
      }

      await runMigration(client, file, sql, checksum);
      applied.push(file);
    }

    return { applied, alreadyApplied };
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATION_LOCK_KEY]);
    } finally {
      client.release();
    }
  }
}

export async function closePostgresPool(): Promise<void> {
  if (!pool) return;
  const activePool = pool;
  pool = null;
  await activePool.end();
}
