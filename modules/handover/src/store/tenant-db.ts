// modules/handover/src/store/tenant-db.ts
//
// The handover leaf's per-(tenant, handover) store (D13): a
// request's database is t_<tenant uuid as 32 hex>__handover, opened ONLY through
// @gremion/tenant-store (openTenantDb) behind ONE schema gate. Keyed on the
// tenant id alone — never the slug — so no header can move a request to
// another tenant's database.
//
// Fail closed:
//   gate ok                           -> the tenant's pool
//   gate behind | diverged            -> 503 schema_not_current (Retry-After): the
//                                        leaf never migrates (B21); the environment does (README.md)
//   gate unavailable -> classify:     SELECT 1 on the tenant pool
//     SQLSTATE 3D000 (no database)    -> 404 tenant_not_provisioned (never cached: the
//     SQLSTATE 42501 at connect       -> 404 tenant_not_provisioned  gate caches no failed check; no
//       (module switched off: the        database is created, no shared database is fallen back to)
//       Karenz blocked CONNECT)
//     anything else                   -> 503 tenant_unavailable (Retry-After)
//
// The gate and the store are injected (built once, in src/app.ts); this file
// resolves no path and opens no connection of its own.
import type { SchemaGate, TenantStore } from '@gremion/tenant-store'
import type { Sql } from './index.js'

export const MODULE_ID = 'handover'

/** A tenant-level refusal: the route answers it instead of running. */
export interface Refusal {
  readonly status: 404 | 503
  readonly code: 'tenant_not_provisioned' | 'schema_not_current' | 'tenant_unavailable'
  /** Seconds, for a 503. */
  readonly retryAfter?: number
}

export const NOT_PROVISIONED: Refusal = Object.freeze({ status: 404, code: 'tenant_not_provisioned' })

/** Retry-After for a 503 (the schema gate's default). */
export const RETRY_AFTER_SECONDS = 30

/** The tenant's database cannot be used right now (not a missing database). */
export function unavailable(retryAfter = RETRY_AFTER_SECONDS): Refusal {
  return { status: 503, code: 'tenant_unavailable', retryAfter }
}

/**
 * Errors that mean "the connection went away under the query", not "the query
 * was wrong": the server terminated the backend (57P01 admin shutdown — what
 * DROP DATABASE ... WITH (FORCE) does to a disabled tenant's pool —, 57P02
 * crash shutdown, 57P03 cannot connect now) or postgres-js lost the socket.
 * The route re-classifies the tenant (404 when its database is gone, else 503).
 */
export const CONNECTION_LOST: ReadonlySet<string> = new Set([
  '57P01',
  '57P02',
  '57P03',
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECTION_DESTROYED',
  'CONNECT_TIMEOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
])

/**
 * The SQLSTATEs of a tenant database that cannot be connected to because the module is off: it is gone
 * (3D000, dropped) or blocked (42501, the module Karenz revoked CONNECT from the app role). Only meaningful
 * for a failure of the CONNECTION (or of `SELECT 1`), never for a query that needs a table privilege.
 */
export function isTenantDatabaseOff(err: unknown): boolean {
  const code = sqlState(err)
  return code === '3D000' || code === '42501'
}

/**
 * Classifying a refused connect as "not provisioned" (404) hides it from 5xx alerting. A dropped database
 * (3D000) is an ordinary switched-off module; a refused CONNECT (42501) is the Karenz block, but it is also
 * what a stray revoke on an ENABLED module looks like, so that one is logged with the tenant.
 */
export function warnIfConnectRefused(err: unknown, tenantId: string): void {
  if (sqlState(err) === '42501') {
    console.warn('[handover:api] the tenant database refused the connection (42501): answering tenant_not_provisioned', tenantId)
  }
}

export function isRefusal(value: unknown): value is Refusal {
  return typeof value === 'object' && value !== null && 'status' in value && 'code' in value
}

/** The SQLSTATE of a postgres-js error, if any. */
export function sqlState(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

export interface HandoverTenantDb {
  /** The tenant's pool, or why the request is refused. */
  resolve(tenantId: string): Promise<Sql | Refusal>
  /** Why the tenant's database cannot be used right now: 404 when it does not exist, else 503. */
  classify(tenantId: string): Promise<Refusal>
}

export function createHandoverTenantDb({
  store,
  gate,
  retryAfterSeconds = RETRY_AFTER_SECONDS,
}: {
  store: TenantStore
  gate: SchemaGate
  retryAfterSeconds?: number
}): HandoverTenantDb {
  async function classify(tenantId: string): Promise<Refusal> {
    try {
      const sql = await store.openTenantDb(tenantId, MODULE_ID)
      await sql`SELECT 1`
      return unavailable(retryAfterSeconds)
    } catch (err) {
      warnIfConnectRefused(err, tenantId)
      return isTenantDatabaseOff(err) ? NOT_PROVISIONED : unavailable(retryAfterSeconds)
    }
  }

  return {
    classify,
    async resolve(tenantId) {
      const verdict = await gate.check(tenantId)
      if (verdict.ok) return store.openTenantDb(tenantId, MODULE_ID)
      if (verdict.reason === 'unavailable') return classify(tenantId)
      return { status: 503, code: 'schema_not_current', retryAfter: verdict.retryAfterSeconds }
    },
  }
}
