// The per-customer data the leaf modules keep outside the platform ledger, and the delete that removes it.
//
// content, publishing (newsletter) and finance each run their own Postgres server and keep, per customer, one
// database named <prefix><slug> (content_, newsletter_, finance_) plus one row in the tenant_catalog table of
// the server's <prefix>control database. The tenant-create one-shot already holds each server's admin login
// (MODULE_PG_ADMIN_<SERVER>_FILE); this module derives both names from that login and the validated slug, and
// deleteTenant (lifecycle.ts) calls the executor it returns: catalog row first, then the database.
//
// Pure over an injected connection, so the identifiers, their quoting and the order are testable without a
// server; postgresLeafConnection is the one live adapter.
import postgres from 'postgres'
import { validateSlug } from '$lib/server/tenant/slug'
import type { LeafShredExecutor, LeafShredPlan } from './lifecycle'

export interface LeafSpec {
  /** The module id of the catalogue (modules/<module>/module.json). */
  module: 'content' | 'publishing' | 'finance'
  /** The module's Postgres server (<serverId>-postgres): names MODULE_PG_ADMIN_<SERVER>_FILE. */
  serverId: 'content' | 'newsletter' | 'finance'
  /** The leaf's database name prefix: <prefix>control, <prefix><slug>. */
  prefix: string
}

export const LEAF_SPECS: readonly LeafSpec[] = [
  { module: 'content', serverId: 'content', prefix: 'content_' },
  { module: 'publishing', serverId: 'newsletter', prefix: 'newsletter_' },
  { module: 'finance', serverId: 'finance', prefix: 'finance_' },
]

/** One statement on one database of a leaf server: `database` null is the maintenance database of the
 *  admin URL (where DROP DATABASE has to run), a name is that database of the same server. */
export interface LeafSqlConnection {
  query(database: string | null, sql: string, params?: readonly unknown[]): Promise<{ rows: readonly Record<string, unknown>[]; count: number }>
  close(): Promise<void>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** A Postgres identifier, quoted. The names are built from a validated slug and a fixed prefix; the doubling is
 *  the second line of defence, never the first. */
function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

/** The delete operations of one leaf server, over `conn`. Every name is validated before a statement is sent. */
export function leafExecutor(spec: LeafSpec, conn: LeafSqlConnection): LeafShredExecutor {
  const controlDb = `${spec.prefix}control`
  const exists = async (database: string): Promise<boolean> => (await conn.query(null, 'SELECT 1 AS one FROM pg_database WHERE datname = $1', [database])).rows.length > 0
  return {
    async deleteCatalogRow(tenantId: string): Promise<number> {
      if (!UUID.test(tenantId)) throw new Error(`${spec.module}: invalid tenant id`)
      // A leaf that never served a customer has no control database, and one that was created but never
      // initialised has no table: both mean there is no row to remove.
      if (!(await exists(controlDb))) return 0
      const table = await conn.query(controlDb, "SELECT to_regclass('tenant_catalog') AS t")
      if (table.rows[0]?.t == null) return 0
      return (await conn.query(controlDb, 'DELETE FROM tenant_catalog WHERE tenant_id = $1::uuid', [tenantId])).count
    },
    async dropDatabase(slug: string): Promise<boolean> {
      const v = validateSlug(slug)
      if (!v.ok) throw new Error(`${spec.module}: invalid slug "${slug}": ${v.reason}`)
      const name = `${spec.prefix}${v.slug}`
      if (name === controlDb) throw new Error(`${spec.module}: refusing to drop the control database`)
      if (!(await exists(name))) return false
      await conn.query(null, `DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`)
      return true
    },
    close: () => conn.close(),
  }
}

export interface LeafPlanInput {
  env: Readonly<Record<string, string | undefined>>
  /** The content of a file, or null when it does not exist. */
  readFile(path: string): string | null
  /** Module ids deployed on this install (the release catalogue without its disabled modules). */
  deployed: ReadonlySet<string>
  /** A connection to the server of an admin URL; called when a plan is opened, never before. */
  connect(adminUrl: string): LeafSqlConnection
}

/** The admin URL of a server, or the reason there is none. */
function adminUrl(variable: string, i: LeafPlanInput): { ok: true; url: string } | { ok: false; detail: string } {
  const path = i.env[variable]
  if (!path || !path.trim()) return { ok: false, detail: `${variable} is not set` }
  const raw = i.readFile(path)
  if (raw === null) return { ok: false, detail: `${variable} names ${path}, which does not exist` }
  const url = raw.trim()
  if (!url) return { ok: false, detail: `${variable} names ${path}, which is empty` }
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { ok: false, detail: `${variable} is not a URL` }
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return { ok: false, detail: `${variable} is not a postgres:// URL` }
  if (/pgbouncer/i.test(u.hostname) || u.port === '6432') return { ok: false, detail: `${variable} points at the pooler (${u.hostname}:${u.port}); it must be the server itself` }
  return { ok: true, url }
}

/** One plan per leaf module, decided from the install alone (no connection is made): a module outside the
 *  release catalogue is not deployed; a deployed module needs the admin credential its server's variable names. */
export function buildLeafPlans(i: LeafPlanInput): LeafShredPlan[] {
  return LEAF_SPECS.map((spec): LeafShredPlan => {
    if (!i.deployed.has(spec.module)) return { module: spec.module, state: 'not-deployed', detail: `the ${spec.module} module is not part of this install` }
    const variable = `MODULE_PG_ADMIN_${spec.serverId.toUpperCase()}_FILE`
    const admin = adminUrl(variable, i)
    if (!admin.ok) return { module: spec.module, state: 'no-credential', detail: admin.detail }
    return { module: spec.module, state: 'ready', open: () => leafExecutor(spec, i.connect(admin.url)) }
  })
}

/** The live connection: one short-lived client per database, all closed by close(). Errors propagate. */
export function postgresLeafConnection(adminUrlValue: string): LeafSqlConnection {
  const clients = new Map<string | null, postgres.Sql>()
  const client = (database: string | null): postgres.Sql => {
    let c = clients.get(database)
    if (!c) {
      const u = new URL(adminUrlValue)
      if (database !== null) u.pathname = `/${database}`
      c = postgres(u.toString(), { max: 1, onnotice: () => {}, connect_timeout: 15, idle_timeout: 5 })
      clients.set(database, c)
    }
    return c
  }
  return {
    async query(database, sql, params = []) {
      const result = await client(database).unsafe(sql, params as postgres.ParameterOrJSON<never>[])
      return { rows: [...result] as Record<string, unknown>[], count: result.count }
    },
    async close() {
      await Promise.all([...clients.values()].map((c) => c.end({ timeout: 5 })))
      clients.clear()
    },
  }
}
