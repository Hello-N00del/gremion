// packages/provisioning/src/pg.ts — the gremion_platform adapters this
// package owns: the modules port over TASK-021's enableModule and
// bootstrapPlatform (Q15, `gremion-tenant init`). The gate's adapter is
// module-gate.ts's pgGate (TASK-044).
import type { Sql } from '@gremion/db'
import {
  assertPlatform,
  disableModule,
  enableModule,
  ensurePlatformDatabase,
  finalizeDueKarenz,
  lookupModuleVersion,
  migratePlatform,
  scramSha256Verifier,
  type EnableGate,
  type LifecycleDeps,
  type LifecycleModule,
} from '@gremion/tenant-store/lifecycle'
import { loadCatalogueRows, provisionalNote, type CatalogueModule, type CatalogueRowsResult } from './catalogue-rows.ts'
import { ProvisioningError } from './errors.ts'
import { exportHold } from './export-hold.ts'
import type { ActorKind, CustomerRef, ModulesPort } from './ports.ts'

/**
 * The modules port over @gremion/tenant-store's enableModule. `lifecycle`
 * carries everything but the gate (platform, servers, secrets, exporter,
 * exportDir, and -- TASK-075 -- the releaseRef every module-database ledger
 * row records, required here so a caller cannot omit it and meet enable's
 * runtime refusal instead); the gate (TASK-044's createEnableGate, through
 * GatePort.enableGate) is passed per call.
 */
export function pgModules(opts: {
  platform: Sql
  catalogue: readonly LifecycleModule[]
  lifecycle: Omit<LifecycleDeps, 'enableGate' | 'platform' | 'releaseRef'> & { releaseRef: string }
}): ModulesPort {
  const byId = new Map(opts.catalogue.map((m) => [m.id, m]))
  return {
    catalogueIds: () => [...byId.keys()].sort(),
    async unloaded(ids) {
      const missing: string[] = []
      for (const id of ids) {
        const module = byId.get(id)
        // an id outside the catalogue is MODULE_UNKNOWN's (assertEnableList), not this check's
        if (!module) continue
        if (!(await lookupModuleVersion(opts.platform, id, module.moduleJson.runtime.version))) missing.push(id)
      }
      return missing
    },
    async enable(c: CustomerRef, moduleId: string, gate: EnableGate, operatorId: string, actorKind?: ActorKind) {
      const module = byId.get(moduleId)
      if (!module) throw new ProvisioningError('MODULE_UNKNOWN', `module ${moduleId} is not in the catalogue`)
      const r = await enableModule(c.id, module, { kind: actorKind ?? 'operator', id: operatorId }, { ...opts.lifecycle, platform: opts.platform, enableGate: gate })
      return { noop: r.noop, database: r.database }
    },
    async disable(c: CustomerRef, moduleId: string, operatorId: string, actorKind?: ActorKind) {
      const module = byId.get(moduleId)
      if (!module) throw new ProvisioningError('MODULE_UNKNOWN', `module ${moduleId} is not in the catalogue`)
      const r = await disableModule(c.id, module, { kind: actorKind ?? 'operator', id: operatorId }, { ...opts.lifecycle, platform: opts.platform, enableGate: undefined as never })
      return { noop: r.noop, dropped: r.dropped, blocked: r.blocked, finalAt: r.karenz?.finalAt ?? null, database: r.database, export: r.export }
    },
    async finalizeDue(o: { finalDeletion: boolean; deadlineMs: number }) {
      const dumpRetire = opts.lifecycle.dumpRetire
      return finalizeDueKarenz({
        platform: opts.platform,
        server: opts.lifecycle.server,
        catalogue: opts.catalogue,
        exportDir: opts.lifecycle.exportDir,
        ...(opts.lifecycle.exportStorage ? { exportStorage: opts.lifecycle.exportStorage } : {}),
        finalDeletion: o.finalDeletion,
        deadlineMs: o.deadlineMs,
        exportHold,
        // CD stage 1 (U6g): a live pre-migration dump of a database the job drops goes with it (any release's)
        ...(dumpRetire ? { afterDrop: (_tenantId: string, _moduleKey: string, dbName: string) => Promise.resolve(dumpRetire.afterDrop(dbName)) } : {}),
        ...(opts.lifecycle.log ? { log: opts.lifecycle.log } : {}),
      })
    },
    enabled: (c: CustomerRef) => enabledModuleKeys(opts.platform, c.id),
    databaseService: (id: string) => byId.get(id)?.moduleJson.runtime.database?.postgresService ?? null,
    async assertServerAnswers(service: string) {
      // One bounded SELECT 1 as the server's admin: the create flow asks before it writes anything, so a
      // down server is a refusal with nothing to clean up. The message names the compose service (a
      // catalogue constant) and the error CODE, never the driver's text, which carries the address.
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const ask = Promise.resolve(opts.lifecycle.server(service).admin`SELECT 1`)
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error('timeout'), { code: `no answer within ${SERVER_ANSWER_MS / 1000} seconds` })), SERVER_ANSWER_MS)
        })
        ask.catch(() => {}) // a late failure after the timeout wins the race is not an unhandled rejection
        await Promise.race([ask, late])
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code
        const why = typeof code === 'string' && /^[A-Za-z0-9_ ]{1,60}$/.test(code) ? code : 'unreachable'
        throw new ProvisioningError('PRECONDITION', `the database server ${service} does not answer (${why}); the module cannot be set up, nothing was written`, { cause: err })
      } finally {
        if (timer) clearTimeout(timer)
      }
    },
  }
}

/** How long the create flow waits for a module database server's answer before it refuses the create. */
const SERVER_ANSWER_MS = 5000

/**
 * The customer's CURRENT module set, as the registry holds it: module keys with an `enabled`
 * plt.module_enablement row. The one reader (pgModules.enabled and `reconcile`, which re-ensures the
 * customer's NATS account from it -- never from a guessed list, since nats-auth ensure is declarative).
 */
export async function enabledModuleKeys(platform: Sql, customerId: string): Promise<string[]> {
  const rows = await platform<{ module_key: string }[]>`
    SELECT m.module_key FROM plt.module_enablement e JOIN plt.module m USING (module_id)
     WHERE e.customer_id = ${customerId} AND e.state = 'enabled' ORDER BY 1`
  return rows.map((r) => r.module_key)
}

export interface BootstrapDeps {
  /** The kernel server's POSTGRES_USER on its maintenance database. */
  kernelAdmin: Sql
  /** Opens gremion_platform AS its owner (a direct pool of >= 2). */
  openPlatform(): Sql
  /** Opens a database as the server admin (a pool of 1): the access record's ownership transfer (ensureAccessOwner). */
  openAdminOn(database: string): Sql
  owner: string
  ownerPassword: string
  catalogue: readonly CatalogueModule[]
  /**
   * TASK-075: the release this init ships (the deployed IMAGE_TAG), written
   * as release_ref into every gremion_platform ledger row it applies.
   */
  releaseRef: string
  /** The ops realm (Q5); omitted for a database-only bootstrap. `updated`: an existing one was changed. */
  opsRealm?: { ensure(): Promise<{ created: boolean; updated?: boolean }> }
  log?: (line: string) => void
}

export interface BootstrapResult {
  platformCreated: boolean
  applied: string[]
  catalogue: CatalogueRowsResult
  opsRealm: { created: boolean; updated?: boolean } | null
}

export interface PanelReaderDeps {
  /** A superuser (the state server's POSTGRES_USER) on any database. */
  kernelAdmin: Sql
  /** The same superuser on the named database (closed by the caller's `end`). */
  openAdminOn(database: string): Sql
  role: string
  password: string
  /** The control registry's database (CONTROL_DB_NAME, `control`). */
  controlDatabase: string
}

/**
 * What the control panel reads (apps/control-panel customers.ts, requests.ts),
 * and nothing else. The request queue is read through its status VIEW (no
 * evidence_token); plt.module + plt.module_enablement feed the module
 * checkboxes and the per-customer module list (TASK-043d).
 */
export const PANEL_READS = {
  control: ['public.tenant', 'public.tenant_domain'],
  platform: [
    'plt.provisioning_step',
    'plt.provisioning_request_status',
    'plt.provisioning_request_event',
    'plt.executor_heartbeat',
    'plt.module',
    'plt.module_enablement',
  ],
} as const

/** The panel's ONE write (TASK-043d D2): no table privilege, this function only. */
export const PANEL_EXECUTES = ['plt.submit_provisioning_request(text, text, jsonb, uuid, uuid, text, timestamptz, timestamptz, text, text, text)'] as const

/**
 * TRD-092: the access record's writer (0013). Panel and executor each get
 * EXECUTE on it (the function derives the origin from the marker role); the
 * executor alone on the purge; the council-admin read function goes to the
 * UI's own role (ensureAccessReader). No role holds a table privilege in oac.
 */
export const PANEL_OAC_EXECUTES = ['oac.record_access(text, text, text, text, text, uuid)'] as const
export const EXECUTOR_OAC_EXECUTES = ['oac.record_access(text, text, text, text, text, uuid)', 'oac.purge_access_records(interval)'] as const
export const READER_OAC_EXECUTES = ['oac.list_access_records(text, integer, timestamptz)'] as const
/** The council-admin read role (gremion-ui): LOGIN, EXECUTE on the read function only. */
export const ACCESS_READER_ROLE = 'gremion_ui_oac'

/** The host-side executor's functions (TASK-043d D3); no table privilege at all. */
export const EXECUTOR_EXECUTES = [
  'plt.claim_provisioning_request(text, integer)',
  'plt.requeue_own_requests(text)',
  'plt.renew_provisioning_lease(uuid, text, integer)',
  'plt.record_provisioning_event(uuid, text, text, text, text)',
  'plt.mark_provisioning_request_verified(uuid, text)',
  'plt.finish_provisioning_request(uuid, text, text, text)',
  'plt.executor_beat(text, text)',
  'plt.submit_provisioning_request(text, text, jsonb, uuid, uuid, text, timestamptz, timestamptz, text, text, text)',
] as const

/** NOLOGIN marker roles: membership says which origin a request has (no privilege of their own). */
export const PANEL_REQUESTER_MARKER = 'plt_panel_requester'
export const EXECUTOR_MARKER = 'plt_executor'
/** The executor's LOGIN role: no password, reachable only over the state server's local socket. */
export const EXECUTOR_ROLE = 'gremion_executor'

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/

/**
 * The role statements carry a SCRAM-SHA-256 verifier computed here, so no
 * statement or bind parameter holds the password itself (statement logs,
 * pg_stat_statements).
 */
function verifierOf(password: string, setting: string): string {
  try {
    return scramSha256Verifier(password)
  } catch (e) {
    throw new ProvisioningError('INVALID_INPUT', `${setting} must be 16-256 printable ASCII characters without spaces`, { cause: e })
  }
}

async function execFmt(sql: Sql, template: string, args: readonly string[]): Promise<void> {
  const ph = args.map((_, i) => `, $${i + 2}::text`).join('')
  const [row] = await sql.unsafe<{ q: string }[]>(`SELECT format($1::text${ph}) AS q`, [template, ...args])
  await sql.unsafe(row!.q)
}

async function assertReadsOnly(sql: Sql, role: string, tables: readonly string[]): Promise<void> {
  for (const t of tables) {
    const [r] = await sql<{ sel: boolean; write: boolean }[]>`
      SELECT has_table_privilege(${role}, ${t}, 'SELECT') AS sel,
             has_table_privilege(${role}, ${t}, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS write`
    if (!r?.sel || r.write) throw new ProvisioningError('POSTCONDITION', `panel role ${role} on ${t}: select=${r?.sel} write=${r?.write} (want select only)`)
  }
}

/** Every relation of `schema` the role may touch beyond `reads` (SELECT) is a POSTCONDITION failure. */
async function assertNoOtherRelation(sql: Sql, role: string, schema: string, reads: readonly string[]): Promise<void> {
  const rows = await sql<{ rel: string; sel: boolean; write: boolean }[]>`
    SELECT format('%I.%I', n.nspname, c.relname) AS rel,
           has_table_privilege(${role}, c.oid, 'SELECT') AS sel,
           has_table_privilege(${role}, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS write
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ${schema} AND c.relkind IN ('r', 'v', 'm', 'p', 'f')`
  const allowed = new Set(reads)
  const extra = rows.filter((r) => r.write || (r.sel && !allowed.has(r.rel))).map((r) => `${r.rel}${r.write ? ' (write)' : ''}`)
  if (extra.length) throw new ProvisioningError('POSTCONDITION', `role ${role} holds privileges beyond its read set on ${extra.join(', ')}`)
}

/** The role may EXECUTE exactly `want` among the callable (non-trigger) functions of plt. */
async function assertExecutesExactly(sql: Sql, role: string, want: readonly string[]): Promise<void> {
  const rows = await sql<{ sig: string; x: boolean }[]>`
    SELECT p.oid::regprocedure::text AS sig, has_function_privilege(${role}, p.oid, 'EXECUTE') AS x
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'plt' AND p.prorettype <> 'trigger'::regtype`
  const wanted = await sql<{ sig: string | null }[]>`SELECT to_regprocedure(s)::text AS sig FROM unnest(${[...want]}::text[]) AS s`
  const missingFn = want.filter((_, i) => wanted[i]?.sig == null)
  if (missingFn.length) throw new ProvisioningError('PRECONDITION', `function(s) ${missingFn.join(', ')} are absent in gremion_platform; run migratePlatform (bootstrapPlatform) first`)
  const need = new Set(wanted.map((w) => w.sig!))
  const have = new Set(rows.filter((r) => r.x).map((r) => r.sig))
  const lacking = [...need].filter((s) => !have.has(s))
  const extra = [...have].filter((s) => !need.has(s))
  if (lacking.length || extra.length) {
    throw new ProvisioningError('POSTCONDITION', `role ${role} EXECUTE set differs: lacking [${lacking.join(', ')}], extra [${extra.join(', ')}]`)
  }
}

/** A NOLOGIN marker role (created when absent) and `member`'s membership in it, with no inherit and no SET. */
async function ensureMarker(admin: Sql, marker: string, member: string): Promise<void> {
  const exists = (await admin`SELECT 1 FROM pg_roles WHERE rolname = ${marker}`).length > 0
  if (!exists) await execFmt(admin, 'CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS', [marker])
  await execFmt(admin, 'GRANT %I TO %I WITH INHERIT FALSE, SET FALSE', [marker, member])
}

async function memberOf(admin: Sql, member: string): Promise<string[]> {
  const rows = await admin<{ r: string }[]>`
    SELECT r.rolname AS r FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles u ON u.oid = m.member
     WHERE u.rolname = ${member} ORDER BY 1`
  return rows.map((x) => x.r)
}

/**
 * Init checks a role before it changes it: an existing role is taken as the
 * caller's own only when it is no superuser, owns nothing in any database, has
 * no members and is a member of exactly `memberships`. False: still to be made.
 */
async function ownRoleExists(admin: Sql, role: string, memberships: readonly string[], what: string, check: string): Promise<boolean> {
  // pg_shdepend is a shared catalogue: one count covers every database
  const [held] = await admin<{ su: boolean; owned: number; members: number }[]>`
    SELECT r.rolsuper AS su,
           (SELECT count(*)::int FROM pg_catalog.pg_shdepend s
             WHERE s.refclassid = 'pg_catalog.pg_authid'::regclass AND s.refobjid = r.oid AND s.deptype = 'o') AS owned,
           (SELECT count(*)::int FROM pg_catalog.pg_auth_members m WHERE m.roleid = r.oid) AS members
      FROM pg_catalog.pg_roles r WHERE r.rolname = ${role}`
  if (!held) return false
  const markers = [...new Set(await memberOf(admin, role))]
  const problems: string[] = []
  if (held.su) problems.push('it is a superuser')
  if (held.owned > 0) problems.push(`it owns ${held.owned} object(s)`)
  if (held.members > 0) problems.push(`it has ${held.members} member(s)`)
  if (markers.length !== memberships.length || !memberships.every((m) => markers.includes(m))) {
    problems.push(`it is a member of [${markers.join(', ')}], want [${memberships.join(', ')}]`)
  }
  if (problems.length) {
    throw new ProvisioningError('PRECONDITION', `${what} ${role} already exists and is not one init made: ${problems.join('; ')}. Nothing was changed; ${check} (docs/ops/pooled-stack-layout.md)`)
  }
  return true
}

/** The access-record reader and the council requester carry fixed names, so another setting holds the wrong one. */
const FIXED_NAME =
  'its name is fixed: check that no other database role setting (PLATFORM_DB_USER, GREMION_DB_USER, CONTROL_DB_USER, KEYCLOAK_DB_USER, PANEL_DB_USER, KERNEL_API_DB_USER, UI_ENABLEMENT_DB_USER) names it'

async function assertLoginOnly(admin: Sql, role: string, what: string): Promise<void> {
  const [r] = await admin<{ bad: boolean }[]>`
    SELECT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolinherit OR NOT rolcanlogin) AS bad FROM pg_roles WHERE rolname = ${role}`
  if (!r || r.bad) throw new ProvisioningError('POSTCONDITION', `${what} ${role} carries an attribute beyond LOGIN NOINHERIT`)
}

/**
 * The control panel's database role (review C MEDIUM #70; TASK-043d D3):
 * LOGIN NOINHERIT, no superuser/createdb/createrole/bypassrls, CONNECT on the
 * control registry and gremion_platform, SELECT on exactly PANEL_READS,
 * EXECUTE on exactly plt.submit_provisioning_request, and membership (no
 * inherit, no SET) in the marker role plt_panel_requester that makes its
 * requests origin=panel. It writes no table. Idempotent; a rerun re-sets the
 * password (the env file is the source) and re-asserts every grant.
 */
export async function ensurePanelRequester(d: PanelReaderDeps): Promise<{ created: boolean }> {
  if (!IDENT.test(d.role)) throw new ProvisioningError('INVALID_INPUT', `panel role ${JSON.stringify(d.role)} is not a plain identifier`)
  if (!IDENT.test(d.controlDatabase)) throw new ProvisioningError('INVALID_INPUT', `control database ${JSON.stringify(d.controlDatabase)} is not a plain identifier`)
  if (d.password.length < 16) throw new ProvisioningError('INVALID_INPUT', 'the panel role password is shorter than 16 characters')
  if (d.role === EXECUTOR_ROLE || d.role === PANEL_REQUESTER_MARKER || d.role === EXECUTOR_MARKER) {
    throw new ProvisioningError('INVALID_INPUT', `the panel role may not be named ${d.role}`)
  }
  const verifier = verifierOf(d.password, 'PANEL_DB_PASSWORD')
  // Every relation the role reads must exist BEFORE anything is created (review
  // r4 LOW): `init` runs after the migrate one-shot has migrated the control
  // registry; on an unmigrated stack it says so instead of a bare 42P01.
  for (const [db, tables, by] of [
    [d.controlDatabase, PANEL_READS.control, 'the migrate one-shot (control registry migrations)'],
    ['gremion_platform', PANEL_READS.platform, 'migratePlatform (bootstrapPlatform)'],
  ] as const) {
    const sql = d.openAdminOn(db)
    try {
      for (const t of tables) {
        const [r] = await sql<{ present: boolean }[]>`SELECT to_regclass(${t}) IS NOT NULL AS present`
        if (!r?.present) {
          throw new ProvisioningError('PRECONDITION', `panel role: relation ${t} is absent in database ${db}; run ${by} before gremion-tenant init (docs/ops/pooled-stack-layout.md)`)
        }
      }
    } finally {
      await sql.end({ timeout: 5 })
    }
  }
  const exists = await ownRoleExists(d.kernelAdmin, d.role, [PANEL_REQUESTER_MARKER], 'panel role', 'check PANEL_DB_USER')
  const attrs = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L'
  // one transaction: a role left without its marker would be refused by every later run
  await d.kernelAdmin.begin(async (tx) => {
    const admin = tx as unknown as Sql
    await execFmt(admin, `${exists ? 'ALTER' : 'CREATE'} ROLE %I ${attrs}`, [d.role, verifier])
    await ensureMarker(admin, PANEL_REQUESTER_MARKER, d.role)
  })
  for (const db of [d.controlDatabase, 'gremion_platform']) await execFmt(d.kernelAdmin, 'GRANT CONNECT ON DATABASE %I TO %I', [db, d.role])
  for (const [db, schema, tables] of [
    [d.controlDatabase, 'public', PANEL_READS.control],
    ['gremion_platform', 'plt', PANEL_READS.platform],
  ] as const) {
    const sql = d.openAdminOn(db)
    try {
      await execFmt(sql, 'GRANT USAGE ON SCHEMA %I TO %I', [schema, d.role])
      for (const t of tables) {
        const [s, name] = t.split('.') as [string, string]
        await execFmt(sql, 'GRANT SELECT ON TABLE %I.%I TO %I', [s, name, d.role])
      }
      await assertReadsOnly(sql, d.role, tables)
      if (schema === 'plt') {
        for (const f of PANEL_EXECUTES) await sql.unsafe(`GRANT EXECUTE ON FUNCTION ${f} TO ${await quoteIdent(sql, d.role)}`)
        await assertNoOtherRelation(sql, d.role, 'plt', tables)
        await assertExecutesExactly(sql, d.role, PANEL_EXECUTES)
        await grantOac(sql, d.role, PANEL_OAC_EXECUTES)
      }
    } finally {
      await sql.end({ timeout: 5 })
    }
  }
  await assertLoginOnly(d.kernelAdmin, d.role, 'panel role')
  const markers = await memberOf(d.kernelAdmin, d.role)
  if (markers.includes(EXECUTOR_MARKER)) throw new ProvisioningError('POSTCONDITION', `panel role ${d.role} is a member of ${EXECUTOR_MARKER}`)
  if (!markers.includes(PANEL_REQUESTER_MARKER)) throw new ProvisioningError('POSTCONDITION', `panel role ${d.role} is not a member of ${PANEL_REQUESTER_MARKER}`)
  return { created: !exists }
}

/**
 * USAGE on schema oac and EXECUTE on exactly `want` among oac's callable
 * functions, no table privilege in oac (TRD-092: the record is append-only and
 * reachable through its functions alone).
 */
async function grantOac(sql: Sql, role: string, want: readonly string[]): Promise<void> {
  for (const f of want) {
    const [r] = await sql<{ present: boolean }[]>`SELECT to_regprocedure(${f}) IS NOT NULL AS present`
    if (!r?.present) throw new ProvisioningError('PRECONDITION', `function ${f} is absent in gremion_platform; run migratePlatform (bootstrapPlatform, migration 0013) first`)
  }
  await execFmt(sql, 'GRANT USAGE ON SCHEMA %I TO %I', ['oac', role])
  const q = await quoteIdent(sql, role)
  for (const f of want) await sql.unsafe(`GRANT EXECUTE ON FUNCTION ${f} TO ${q}`)
  const rows = await sql<{ sig: string; x: boolean }[]>`
    SELECT p.oid::regprocedure::text AS sig, has_function_privilege(${role}, p.oid, 'EXECUTE') AS x
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'oac' AND p.prorettype <> 'trigger'::regtype`
  const wanted = await sql<{ sig: string }[]>`SELECT to_regprocedure(s)::text AS sig FROM unnest(${[...want]}::text[]) AS s`
  const need = new Set(wanted.map((w) => w.sig))
  const extra = rows.filter((x) => x.x && !need.has(x.sig)).map((x) => x.sig)
  const lacking = [...need].filter((sig) => !rows.some((x) => x.x && x.sig === sig))
  if (extra.length || lacking.length) {
    throw new ProvisioningError('POSTCONDITION', `role ${role} oac EXECUTE set differs: lacking [${lacking.join(', ')}], extra [${extra.join(', ')}]`)
  }
  await assertNoOtherRelation(sql, role, 'oac', [])
}

/** TRD-092 MED-1: the NOLOGIN role that owns schema oac, its table and its functions. */
export const ACCESS_OWNER_ROLE = 'oac_owner'

export interface AccessOwnerDeps {
  kernelAdmin: Sql
  openAdminOn(database: string): Sql
}

/**
 * Makes oac_owner (NOLOGIN, no members, nobody logs in as it) the owner of schema
 * oac, oac.access_record and every oac function (migration 0013 created them as
 * the platform owner, which has no CREATEROLE). After this the platform owner
 * cannot DISABLE TRIGGER, INSERT, DELETE or DROP in oac. oac_owner holds NO
 * privilege outside schema oac: its SECURITY DEFINER functions call only
 * pg_catalog and oac's own functions (oac.member_of), never one another role
 * owns and could redefine to run as oac_owner (r33f CRITICAL). Idempotent; run
 * by bootstrapPlatform after every migratePlatform. A superuser still bypasses
 * it, and the database owner can drop the whole database (both documented in 0013).
 */
export async function ensureAccessOwner(d: AccessOwnerDeps): Promise<{ created: boolean }> {
  const role = ACCESS_OWNER_ROLE
  const exists = (await d.kernelAdmin`SELECT 1 FROM pg_roles WHERE rolname = ${role}`).length > 0
  const attrs = 'NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS'
  await execFmt(d.kernelAdmin, `${exists ? 'ALTER' : 'CREATE'} ROLE %I ${attrs}`, [role])
  const sql = d.openAdminOn('gremion_platform')
  try {
    const [pre] = await sql<{ ok: boolean }[]>`SELECT to_regclass('oac.access_record') IS NOT NULL AS ok`
    if (!pre?.ok) throw new ProvisioningError('PRECONDITION', 'oac.access_record is absent in gremion_platform; run migratePlatform (bootstrapPlatform, migration 0013) first')
    await execFmt(sql, 'ALTER SCHEMA %I OWNER TO %I', ['oac', role])
    await execFmt(sql, 'ALTER TABLE %I.%I OWNER TO %I', ['oac', 'access_record', role])
    const fns = await sql<{ sig: string }[]>`SELECT p.oid::regprocedure::text AS sig FROM pg_proc p WHERE p.pronamespace = 'oac'::regnamespace`
    const q = await quoteIdent(sql, role)
    for (const f of fns) await sql.unsafe(`ALTER FUNCTION ${f.sig} OWNER TO ${q}`)
    // An earlier build granted oac_owner the plt marker lookup; take it back.
    const [plt] = await sql<{ ok: boolean }[]>`SELECT to_regnamespace('plt') IS NOT NULL AS ok`
    if (plt?.ok) {
      await execFmt(sql, 'REVOKE ALL ON SCHEMA %I FROM %I', ['plt', role])
      await execFmt(sql, 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM %I', ['plt', role])
    }
    const outside = await sql<{ what: string }[]>`
      WITH o AS (SELECT ${role}::regrole::oid AS id, 'oac'::regnamespace::oid AS nsp)
      SELECT 'schema ' || n.nspname AS what FROM pg_namespace n, o, aclexplode(n.nspacl) a WHERE a.grantee = o.id AND n.oid <> o.nsp
      UNION ALL SELECT 'relation ' || c.oid::regclass::text FROM pg_class c, o, aclexplode(c.relacl) a WHERE a.grantee = o.id AND c.relnamespace <> o.nsp
      UNION ALL SELECT 'function ' || p.oid::regprocedure::text FROM pg_proc p, o, aclexplode(p.proacl) a WHERE a.grantee = o.id AND p.pronamespace <> o.nsp
      UNION ALL SELECT 'database ' || d.datname FROM pg_database d, o, aclexplode(d.datacl) a WHERE a.grantee = o.id
      UNION ALL SELECT 'owned relation ' || c.oid::regclass::text FROM pg_class c, o WHERE c.relowner = o.id AND c.relnamespace NOT IN (o.nsp, 'pg_toast'::regnamespace)
      UNION ALL SELECT 'owned function ' || p.oid::regprocedure::text FROM pg_proc p, o WHERE p.proowner = o.id AND p.pronamespace <> o.nsp
      UNION ALL SELECT 'member of ' || pg_get_userbyid(m.roleid) FROM pg_auth_members m, o WHERE m.member = o.id
      UNION ALL SELECT 'oac function calling plt: ' || p.oid::regprocedure::text FROM pg_proc p, o WHERE p.pronamespace = o.nsp AND p.prosrc ~ ${String.raw`\mplt\.`}`
    if (outside.length) throw new ProvisioningError('POSTCONDITION', `${role} reaches outside schema oac: ${outside.map((x) => x.what).join(', ')}`)
    const bad = await sql<{ what: string; owner: string }[]>`
      SELECT 'schema oac' AS what, pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'oac' AND nspowner <> ${role}::regrole
      UNION ALL SELECT 'table oac.access_record', pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'oac.access_record'::regclass AND relowner <> ${role}::regrole
      UNION ALL SELECT 'function ' || p.oid::regprocedure::text, pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.pronamespace = 'oac'::regnamespace AND p.proowner <> ${role}::regrole`
    if (bad.length) throw new ProvisioningError('POSTCONDITION', `oac is not owned by ${role}: ${bad.map((b) => `${b.what} (${b.owner})`).join(', ')}`)
    const [login] = await d.kernelAdmin<{ canlogin: boolean; members: number }[]>`
      SELECT r.rolcanlogin AS canlogin, (SELECT count(*)::int FROM pg_auth_members m WHERE m.roleid = r.oid) AS members FROM pg_roles r WHERE r.rolname = ${role}`
    if (!login || login.canlogin || login.members > 0) throw new ProvisioningError('POSTCONDITION', `${role} must be NOLOGIN with no members`)
    return { created: !exists }
  } finally {
    await sql.end({ timeout: 5 })
  }
}

export interface AccessReaderDeps {
  kernelAdmin: Sql
  openAdminOn(database: string): Sql
  /** Default gremion_ui_oac. */
  role?: string
  password: string
}

/**
 * The council-admin view's database role (TRD-092, PRD-OPS-006): what gremion-ui
 * connects with (PLATFORM_ACCESS_DATABASE_URL). LOGIN NOINHERIT, CONNECT on
 * gremion_platform, USAGE on schema oac, EXECUTE on exactly
 * oac.list_access_records, no table privilege anywhere and no marker role, so it
 * can neither write a record nor reach the request queue. Idempotent.
 */
export async function ensureAccessReader(d: AccessReaderDeps): Promise<{ created: boolean }> {
  const role = d.role ?? ACCESS_READER_ROLE
  if (!IDENT.test(role)) throw new ProvisioningError('INVALID_INPUT', `access reader role ${JSON.stringify(role)} is not a plain identifier`)
  if (role === EXECUTOR_ROLE || role === PANEL_REQUESTER_MARKER || role === EXECUTOR_MARKER) throw new ProvisioningError('INVALID_INPUT', `the access reader role may not be named ${role}`)
  if (d.password.length < 16) throw new ProvisioningError('INVALID_INPUT', 'the access reader password is shorter than 16 characters')
  const verifier = verifierOf(d.password, 'UI_OAC_DB_PASSWORD')
  const sql = d.openAdminOn('gremion_platform')
  try {
    const exists = await ownRoleExists(d.kernelAdmin, role, [], 'access reader role', FIXED_NAME)
    const attrs = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L'
    await execFmt(d.kernelAdmin, `${exists ? 'ALTER' : 'CREATE'} ROLE %I ${attrs}`, [role, verifier])
    await execFmt(d.kernelAdmin, 'GRANT CONNECT ON DATABASE %I TO %I', ['gremion_platform', role])
    await grantOac(sql, role, READER_OAC_EXECUTES)
    await assertNoOtherRelation(sql, role, 'plt', [])
    await assertLoginOnly(d.kernelAdmin, role, 'access reader role')
    if ((await memberOf(d.kernelAdmin, role)).length > 0) throw new ProvisioningError('POSTCONDITION', `access reader role ${role} is a member of a marker role`)
    return { created: !exists }
  } finally {
    await sql.end({ timeout: 5 })
  }
}

/**
 * Module self-service (0014): the one table-less door a council's gremion-ui has
 * into the request queue. Membership in this NOLOGIN marker makes a request
 * origin=council (plt.submit_council_module_request checks it).
 */
export const COUNCIL_REQUESTER_MARKER = 'plt_council_requester'
/** gremion-ui's own LOGIN role for it (PLATFORM_MODULES_DATABASE_URL). */
export const COUNCIL_REQUESTER_ROLE = 'gremion_ui_modules'
/**
 * The three functions of migration 0014 and the two of 0016 (the Karenz list and
 * report); the role may EXECUTE exactly these among plt's.
 */
export const COUNCIL_EXECUTES = [
  'plt.submit_council_module_request(text, text, jsonb, uuid, uuid, text, timestamptz, text)',
  'plt.council_module_requests(text, integer)',
  'plt.council_module_state(uuid)',
  'plt.council_karenz_list(uuid, integer)',
  'plt.council_karenz_report(uuid, uuid, text, text, text, text)',
] as const

export interface CouncilRequesterDeps {
  kernelAdmin: Sql
  openAdminOn(database: string): Sql
  /** Default gremion_ui_modules. */
  role?: string
  password: string
}

/**
 * The council module-switch role (module self-service, phase 1): what gremion-ui
 * connects with to switch a module. LOGIN NOINHERIT, CONNECT on gremion_platform,
 * USAGE on schema plt, EXECUTE on exactly COUNCIL_EXECUTES, no table privilege
 * anywhere, and membership (no inherit, no SET) in plt_council_requester only, so
 * it can neither read the request queue nor claim, finish or approve a request.
 * Idempotent; a rerun re-sets the password and re-asserts every grant.
 */
export async function ensureCouncilRequester(d: CouncilRequesterDeps): Promise<{ created: boolean }> {
  const role = d.role ?? COUNCIL_REQUESTER_ROLE
  if (!IDENT.test(role)) throw new ProvisioningError('INVALID_INPUT', `council requester role ${JSON.stringify(role)} is not a plain identifier`)
  if (role === EXECUTOR_ROLE || role === PANEL_REQUESTER_MARKER || role === EXECUTOR_MARKER || role === COUNCIL_REQUESTER_MARKER) {
    throw new ProvisioningError('INVALID_INPUT', `the council requester role may not be named ${role}`)
  }
  if (d.password.length < 16) throw new ProvisioningError('INVALID_INPUT', 'the council requester password is shorter than 16 characters')
  const verifier = verifierOf(d.password, 'UI_MODULES_DB_PASSWORD')
  const sql = d.openAdminOn('gremion_platform')
  try {
    // Every function must exist BEFORE anything is created, so an unmigrated stack
    // says so instead of leaving a role without grants.
    for (const f of COUNCIL_EXECUTES) {
      const [r] = await sql<{ present: boolean }[]>`SELECT to_regprocedure(${f}) IS NOT NULL AS present`
      if (!r?.present) throw new ProvisioningError('PRECONDITION', `council requester role: function ${f} is absent in gremion_platform; run migratePlatform (bootstrapPlatform, migration 0014) before it`)
    }
    const exists = await ownRoleExists(d.kernelAdmin, role, [COUNCIL_REQUESTER_MARKER], 'council requester role', FIXED_NAME)
    const attrs = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L'
    await d.kernelAdmin.begin(async (tx) => {
      const admin = tx as unknown as Sql
      await execFmt(admin, `${exists ? 'ALTER' : 'CREATE'} ROLE %I ${attrs}`, [role, verifier])
      await ensureMarker(admin, COUNCIL_REQUESTER_MARKER, role)
    })
    await execFmt(d.kernelAdmin, 'GRANT CONNECT ON DATABASE %I TO %I', ['gremion_platform', role])
    await execFmt(sql, 'GRANT USAGE ON SCHEMA %I TO %I', ['plt', role])
    const q = await quoteIdent(sql, role)
    for (const f of COUNCIL_EXECUTES) await sql.unsafe(`GRANT EXECUTE ON FUNCTION ${f} TO ${q}`)
    await assertNoOtherRelation(sql, role, 'plt', [])
    await assertNoOtherRelation(sql, role, 'oac', [])
    await assertNoOtherRelation(sql, role, 'ops', [])
    await assertExecutesExactly(sql, role, COUNCIL_EXECUTES)
    await assertLoginOnly(d.kernelAdmin, role, 'council requester role')
    const markers = await memberOf(d.kernelAdmin, role)
    if (markers.length !== 1 || markers[0] !== COUNCIL_REQUESTER_MARKER) {
      throw new ProvisioningError('POSTCONDITION', `council requester role ${role} memberships [${markers.join(', ')}], want ${COUNCIL_REQUESTER_MARKER} only`)
    }
    return { created: !exists }
  } finally {
    await sql.end({ timeout: 5 })
  }
}

async function quoteIdent(sql: Sql, ident: string): Promise<string> {
  const [r] = await sql<{ q: string }[]>`SELECT quote_ident(${ident}) AS q`
  return r!.q
}

export interface ExecutorRoleDeps {
  /** A superuser (the state server's POSTGRES_USER) on any database. */
  kernelAdmin: Sql
  /** The same superuser on the named database (closed by the caller's `end`). */
  openAdminOn(database: string): Sql
  /** Default gremion_executor. */
  role?: string
}

/**
 * The host-side executor's role (TASK-043d D3): LOGIN NOINHERIT WITHOUT a
 * password -- a password-less role authenticates only where pg_hba trusts the
 * local socket, i.e. through `docker exec` into the state server (the
 * host-privileged path) and never over the network -- CONNECT on
 * gremion_platform, EXECUTE on exactly EXECUTOR_EXECUTES, no table privilege,
 * and membership (no inherit, no SET) in plt_executor (origin=host for a
 * break-glass request). Idempotent; a rerun re-asserts everything.
 */
export async function ensureExecutorRole(d: ExecutorRoleDeps): Promise<{ created: boolean }> {
  const role = d.role ?? EXECUTOR_ROLE
  if (!IDENT.test(role)) throw new ProvisioningError('INVALID_INPUT', `executor role ${JSON.stringify(role)} is not a plain identifier`)
  if (role === PANEL_REQUESTER_MARKER || role === EXECUTOR_MARKER) throw new ProvisioningError('INVALID_INPUT', `the executor role may not be named ${role}`)
  const sql = d.openAdminOn('gremion_platform')
  try {
    for (const f of EXECUTOR_EXECUTES) {
      const [r] = await sql<{ present: boolean }[]>`SELECT to_regprocedure(${f}) IS NOT NULL AS present`
      if (!r?.present) throw new ProvisioningError('PRECONDITION', `executor role: function ${f} is absent in gremion_platform; run migratePlatform (bootstrapPlatform) before it`)
    }
    const exists = (await d.kernelAdmin`SELECT 1 FROM pg_roles WHERE rolname = ${role}`).length > 0
    const attrs = 'LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD NULL'
    await execFmt(d.kernelAdmin, `${exists ? 'ALTER' : 'CREATE'} ROLE %I ${attrs}`, [role])
    await ensureMarker(d.kernelAdmin, EXECUTOR_MARKER, role)
    await execFmt(d.kernelAdmin, 'GRANT CONNECT ON DATABASE %I TO %I', ['gremion_platform', role])
    await execFmt(sql, 'GRANT USAGE ON SCHEMA %I TO %I', ['plt', role])
    const q = await quoteIdent(sql, role)
    for (const f of EXECUTOR_EXECUTES) await sql.unsafe(`GRANT EXECUTE ON FUNCTION ${f} TO ${q}`)
    await assertNoOtherRelation(sql, role, 'plt', [])
    await assertExecutesExactly(sql, role, EXECUTOR_EXECUTES)
    await grantOac(sql, role, EXECUTOR_OAC_EXECUTES)
    await assertLoginOnly(d.kernelAdmin, role, 'executor role')
    const [pw] = await d.kernelAdmin<{ has: boolean }[]>`SELECT rolpassword IS NOT NULL AS has FROM pg_authid WHERE rolname = ${role}`
    if (!pw || pw.has) throw new ProvisioningError('POSTCONDITION', `executor role ${role} has a password; it must authenticate over the local socket only`)
    const markers = await memberOf(d.kernelAdmin, role)
    if (markers.includes(PANEL_REQUESTER_MARKER) || !markers.includes(EXECUTOR_MARKER)) {
      throw new ProvisioningError('POSTCONDITION', `executor role ${role} memberships [${markers.join(', ')}], want ${EXECUTOR_MARKER} only`)
    }
    return { created: !exists }
  } finally {
    await sql.end({ timeout: 5 })
  }
}

/**
 * `gremion-tenant init` (Q15): gremion_platform created if absent, migrated
 * (migratePlatform asserts the connection), the catalogue rows loaded (Q20),
 * the ops realm made (Q5). Idempotent: a rerun creates, applies and inserts
 * nothing.
 */
export async function bootstrapPlatform(deps: BootstrapDeps): Promise<BootstrapResult> {
  const log = deps.log ?? (() => {})
  const db = await ensurePlatformDatabase(deps.kernelAdmin, { owner: deps.owner, ownerPassword: deps.ownerPassword })
  log(`gremion_platform ${db.created ? 'created' : 'present'} (owner ${db.owner})`)
  const platform = deps.openPlatform()
  try {
    await assertPlatform(platform)
    const m = await migratePlatform(platform, { releaseRef: deps.releaseRef, log })
    // TRD-092 MED-1: the platform owner (which just ran the migrations) must not own the access record
    await ensureAccessOwner({ kernelAdmin: deps.kernelAdmin, openAdminOn: (database) => deps.openAdminOn(database) })
    const catalogue = await loadCatalogueRows(platform, deps.catalogue)
    for (const u of catalogue.undecided) log(`catalogue: ${u.moduleKey} NOT loaded: ${u.reason}`)
    for (const r of catalogue.load) if (r.provisional) log(`catalogue: ${provisionalNote(r)}`)
    const opsRealm = deps.opsRealm ? await deps.opsRealm.ensure() : null
    return { platformCreated: db.created, applied: m.applied, catalogue, opsRealm }
  } finally {
    await platform.end({ timeout: 5 })
  }
}
