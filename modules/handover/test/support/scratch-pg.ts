// modules/handover/test/support/scratch-pg.ts
//
// The handover suites' ONE place that opens a direct connection to the scratch
// Postgres server (HANDOVER_TEST_PG_URL, fail-closed through pg-test-guard.ts). A
// destructive scratch-server proof, not a tenant connection: it CREATEs, migrates
// and DROPs handover_test_* databases and the module's two roles. The leaf itself
// is never given these connections: it opens its tenant databases through
// @gremion/tenant-store (buildApp). Allow-listed in
// packages/tenant-store/scripts/tenant-db-access.allow.json.
//
// provisionLikeLifecycle models the real enable order (packages/tenant-store
// src/lifecycle/enable.ts): roles m_handover (NOLOGIN owner) and m_handover_app,
// a database OWNED by m_handover, the migrations run as the owner (startup role),
// THEN the blanket DML grant to the app role. The grant comes AFTER the migrations
// and re-grants UPDATE and DELETE on every table: the snapshot guard has to hold
// in exactly that state.
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import { runMigrations, tenantModuleDbName } from '@gremion/tenant-store'
import { ensureModuleRoles } from '@gremion/tenant-store/lifecycle'
import { assertScratchTenantDb, assertSafeTestEnv, requireEphemeralTestPgUrl, TEST_DB_PREFIX } from './pg-test-guard.ts'

export type ScratchSql = postgres.Sql<{}>

/** The handover module's migrations (manifest.json + *.sql), from the source tree. */
export const HANDOVER_MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url))

export const OWNER_ROLE = 'm_handover'
export const APP_ROLE = 'm_handover_app'
/** The scratch server is throwaway and trust-authenticated; this only feeds the SCRAM verifier. */
const APP_PASSWORD = 'scratch-only-not-a-secret'

/** The scratch server's url (maintenance database), guarded. */
export function scratchServerUrl(): string {
  const url = requireEphemeralTestPgUrl()
  assertSafeTestEnv(url, TEST_DB_PREFIX)
  return url
}

/**
 * The platform database the lifecycle insists on (migratePlatform refuses any other name). It only ever exists on the
 * throwaway scratch server this guard admits, and only the lifecycle suite creates it.
 */
export const PLATFORM_DB = 'gremion_platform'

function assertScratchName(db: string): void {
  if (db === PLATFORM_DB) return
  if (db.startsWith(TEST_DB_PREFIX) && /^[a-z0-9_]{1,63}$/.test(db)) return
  assertScratchTenantDb(db)
}

/** A url for `db` on the scratch server, optionally as another user. */
export function scratchDbUrl(db: string, user?: string): string {
  assertScratchName(db)
  const u = new URL(scratchServerUrl())
  u.pathname = `/${db}`
  if (user !== undefined) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(user)) throw new Error(`[scratch-pg] refusing user ${JSON.stringify(user)}`)
    u.username = user
    u.password = ''
  }
  return u.toString()
}

/** The scratch server's url (maintenance database) as a LOGIN role, e.g. the module's app role. */
export function scratchServerUrlAs(user: string, password: string): string {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(user)) throw new Error(`[scratch-pg] refusing user ${JSON.stringify(user)}`)
  const u = new URL(scratchServerUrl())
  u.username = user
  u.password = encodeURIComponent(password)
  return u.toString()
}

/** t_<hex32>__handover of a fixture tenant (refuses any other tenant). */
export function tenantHandoverDb(tenantId: string): string {
  const name = tenantModuleDbName(tenantId, 'handover')
  assertScratchTenantDb(name)
  return name
}

/** The server superuser on the maintenance database. */
export function connectAdmin(): ScratchSql {
  return postgres(scratchServerUrl(), { max: 2, prepare: false, onnotice: () => {} })
}

/** One scratch database, as the superuser or (user) as that login role. */
export function connectScratchDb(db: string, opts: { max?: number; user?: string; role?: string } = {}): ScratchSql {
  if (opts.role !== undefined && !/^[a-z][a-z0-9_]{0,62}$/.test(opts.role)) throw new Error(`[scratch-pg] refusing role ${JSON.stringify(opts.role)}`)
  return postgres(scratchDbUrl(db, opts.user), {
    max: opts.max ?? 2,
    prepare: false,
    onnotice: () => {},
    ...(opts.role ? { connection: { options: `-c role=${opts.role}` } } : {}),
  })
}

export async function dropScratchDb(admin: ScratchSql, db: string): Promise<void> {
  assertScratchName(db)
  await admin.unsafe(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`)
}

/** Drops and re-creates `db` empty (owned by `owner` when given). */
export async function createEmptyDb(admin: ScratchSql, db: string, owner?: string): Promise<void> {
  await dropScratchDb(admin, db)
  await admin.unsafe(`CREATE DATABASE "${db}"${owner ? ` OWNER "${owner}"` : ''}`)
}

/** Migrates `db` with the ONE runner (the tenant store's runMigrations), as the connection's own role. */
export async function migrate(sql: ScratchSql, releaseRef = 'dist-v0.0.1'): Promise<string[]> {
  const r = await runMigrations({ sql, dir: HANDOVER_MIGRATIONS_DIR, releaseRef, log: () => {} })
  return r.applied
}

/**
 * The lifecycle's blanket grant (grantAppPrivileges in packages/tenant-store/src/lifecycle/enable.ts, which
 * the package does not export): DML on every table of the public schema, and by default on what the owner
 * creates next, the ledger read-only. Kept in step by hand; the statements are the same.
 */
export async function grantLikeLifecycle(owned: ScratchSql): Promise<void> {
  await owned.unsafe(`GRANT USAGE ON SCHEMA public TO "${APP_ROLE}"`)
  await owned.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${APP_ROLE}"`)
  await owned.unsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${APP_ROLE}"`)
  await owned.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE "${OWNER_ROLE}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${APP_ROLE}"`)
  await owned.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE "${OWNER_ROLE}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${APP_ROLE}"`)
  await owned.unsafe(`REVOKE ALL ON TABLE public.schema_migrations FROM "${APP_ROLE}"`)
  await owned.unsafe(`GRANT SELECT ON TABLE public.schema_migrations TO "${APP_ROLE}"`)
}

/**
 * A database in the state the lifecycle leaves it: roles, a database owned by m_handover, the migrations
 * applied by m_handover (startup role), then the blanket grant to m_handover_app.
 */
export async function provisionLikeLifecycle(admin: ScratchSql, db: string): Promise<string[]> {
  await ensureModuleRoles(admin as never, 'handover', APP_PASSWORD)
  await createEmptyDb(admin, db, OWNER_ROLE)
  await admin.unsafe(`GRANT CONNECT ON DATABASE "${db}" TO "${APP_ROLE}"`)
  const owned = connectScratchDb(db, { max: 2, role: OWNER_ROLE })
  try {
    const [who] = await owned<{ usr: string }[]>`SELECT current_user AS usr`
    if (who?.usr !== OWNER_ROLE) throw new Error(`[scratch-pg] the migration pool runs as ${who?.usr}, not ${OWNER_ROLE}`)
    const applied = await migrate(owned)
    await grantLikeLifecycle(owned)
    return applied
  } finally {
    await owned.end({ timeout: 5 })
  }
}
