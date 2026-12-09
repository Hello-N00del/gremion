// modules/handover/app/lib/server/handover/integration.testkit.ts
//
// What the two real-Postgres suites of the handover app half share (tenant-isolation.integration.test.ts and
// acceptance.integration.test.ts). Never imported by a screen or a route.
//
// A CUSTOMER here is what a customer is on the install: its own kernel database (the kernel migration chain), its
// own handover database t_<hex32>__handover (owner m_handover, the module's migrations run as the owner, then the
// blanket grant to m_handover_app, exactly the state the lifecycle leaves), and a request context. One handover leaf
// (the module's own factory, on loopback) serves every customer, as it does in production. The route handlers and
// services under test are the real ones; a request is made by running a handler inside runWithTenant(that customer's
// context), as the request hook does.
//
// The throwaway server is ISOLATION_TENANT_PG_URL when the isolation producer runs these files (loopback, a port
// other than 5432); otherwise the server of DATABASE_URL, which the integration harness has judged safe
// (assert-safe-test-db-url). Every database created here is named handover_iso_test_* (kernel) or t_<hex32>__handover
// of a tenant id minted for the run, and only those are dropped. The two module roles are cluster-wide (every
// module database of this server uses them); they are created if absent and dropped only when this run created them.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import type { Sql } from '@gremion/db'
import { runMigrations, tenantModuleDbName } from '@gremion/tenant-store'
import { ensureModuleRoles } from '@gremion/tenant-store/lifecycle'
import { isHttpError } from '@sveltejs/kit'
import { assertNonProductionDbUrl } from '../../../../tests/integration/assert-safe-test-db-url'
import { getPoolForTenant, evictTenantPool } from '$lib/server/db/pool-registry'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'
import { GET as listTracks, POST as createTrack } from '../../../routes/api/handover/tracks/+server'
import { GET as readTrack } from '../../../routes/api/handover/tracks/[id]/+server'
import { PATCH as saveSection, POST as createSection } from '../../../routes/api/handover/tracks/[id]/sections/+server'
import { GET as listEvents, POST as createEvent } from '../../../routes/api/handover/events/+server'
import { GET as readEvent } from '../../../routes/api/handover/events/[id]/+server'
import { POST as refreshContributions } from '../../../routes/api/handover/events/[id]/contributions/+server'
import { POST as finishEvent } from '../../../routes/api/handover/events/[id]/finish/+server'
import { POST as addGap } from '../../../routes/api/handover/events/[id]/gaps/+server'
import { POST as signEvent } from '../../../routes/api/handover/events/[id]/sign/+server'
import { PUT as designate } from '../../../routes/api/handover/events/[id]/signatories/+server'
import { POST as transition } from '../../../routes/api/handover/events/[id]/transition/+server'
import { GET as readSnapshot } from '../../../routes/api/handover/snapshots/[id]/+server'
import { GET as snapshotPdf } from '../../../routes/handover/snapshots/[id]/pdf/+server'

export const OWNER_ROLE = 'm_handover'
export const APP_ROLE = 'm_handover_app'
/** The scratch server is throwaway and trust-authenticated; this only feeds the role's SCRAM verifier. */
const APP_PASSWORD = 'scratch-only-not-a-secret'
const READER_ROLE = 'gremion_public_reader'
/** The kernel migration that needs the portal's read role: everything before it runs first (see migrateKernel). */
const ROLE_BOUNDARY = '0058_'

const UI_ROOT = path.resolve(__dirname, '..', '..', '..', '..')
const MIGRATIONS = path.join(UI_ROOT, 'migrations')

/**
 * The handover module as it sits in the repository. These files run from two places (in the module and as an overlay
 * copy under gremion-ui), so the module is found by walking up to the first directory that holds it.
 */
function findModuleRoot(): string {
  let dir = __dirname
  for (;;) {
    const candidate = path.join(dir, 'modules', 'handover')
    if (existsSync(path.join(candidate, 'src', 'app.ts'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) throw new Error('[handover-iso] cannot find modules/handover above this file: refusing to run')
    dir = parent
  }
}
export const HANDOVER_MODULE_ROOT = findModuleRoot()

const sha = (text: string): string => createHash('sha1').update(text).digest('hex')

/** A deterministic lowercase uuid for a readable name (the audit trail accepts only uuid actors). */
export function uid(name: string): string {
  const h = sha(`handover-iso:${name}`)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

// == the throwaway server

/** The server of the integration harness's own database url, which the calling test file passes in (the per-tenant env guard keeps this shipped file from reading that variable itself). */
let harnessUrl = ''

function serverUrl(): URL {
  const explicit = process.env.ISOLATION_TENANT_PG_URL
  if (explicit) {
    const u = new URL(explicit)
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('[handover-iso] ISOLATION_TENANT_PG_URL must be loopback: refusing to run')
    if (u.port === '' || u.port === '5432') throw new Error('[handover-iso] ISOLATION_TENANT_PG_URL must not use port 5432 (the live server): refusing to run')
    return u
  }
  assertNonProductionDbUrl(harnessUrl, 'DATABASE_URL')
  return new URL(harnessUrl)
}

function urlOf(db: string, extra: Record<string, string> = {}): string {
  const u = serverUrl()
  u.pathname = `/${db}`
  u.search = ''
  for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v)
  return u.toString()
}

// == identities and the kernel fixture

export interface Session {
  id: string
  roles: readonly string[]
  /** Level of assurance of the login; default 2. */
  loa?: number
  /** auth_time, epoch seconds; default now. */
  authTime?: number
}

export interface Reply {
  status: number
  body: any
}

export interface Customer {
  key: string
  tenantId: string
  slug: string
  kernelDb: string
  leafDb: string
  ctx: TenantContext
  /** An administrative connection to the customer's kernel database: the fixtures and the oracle. */
  kernel: Sql
  /** An administrative connection to the customer's handover database: the oracle, never what the leaf uses. */
  leafAdmin: Sql
}

export interface Harness {
  customers: Record<string, Customer>
  /** The throwaway server's administrative connection (maintenance database). */
  server: Sql
  close(): Promise<void>
}

const ADMIN_POOL_ID = (name: string): string => `handover-iso-admin-${name}`
/** An administrative connection made with the kernel's own pool factory (this file opens no driver of its own). */
const adminPool = (name: string, url: string, max = 2): Sql => getPoolForTenant({ id: ADMIN_POOL_ID(name), dbUrl: url, dbMax: max, dbPrepare: false })

function kernelChain(): Array<{ name: string; text: string }> {
  return readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && !f.endsWith('_seed.sql'))
    .sort()
    .map((name) => ({ name, text: readFileSync(path.join(MIGRATIONS, name), 'utf8') }))
}

/**
 * 0058 requires the portal's read role and 0008 grants CONNECT on a database literally named `gremion` when the role
 * already exists: every database is migrated up to 0057 first, the role is created next, the rest of the chain follows.
 */
async function migrateKernel(sql: Sql, part: 'before-role' | 'after-role'): Promise<void> {
  for (const f of kernelChain()) {
    if ((part === 'before-role') !== f.name < ROLE_BOUNDARY) continue
    try {
      await sql.unsafe(f.text)
    } catch (e) {
      throw new Error(`${f.name}: ${e instanceof Error ? e.message : JSON.stringify(e)}`)
    }
  }
}

/** The statements of the lifecycle's blanket grant (grantAppPrivileges in packages/tenant-store/src/lifecycle/enable.ts, not exported); kept in step by hand. */
async function grantLikeLifecycle(owned: Sql): Promise<void> {
  await owned.unsafe(`GRANT USAGE ON SCHEMA public TO "${APP_ROLE}"`)
  await owned.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${APP_ROLE}"`)
  await owned.unsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${APP_ROLE}"`)
  await owned.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE "${OWNER_ROLE}" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${APP_ROLE}"`)
  await owned.unsafe(`ALTER DEFAULT PRIVILEGES FOR ROLE "${OWNER_ROLE}" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO "${APP_ROLE}"`)
  await owned.unsafe(`REVOKE ALL ON TABLE public.schema_migrations FROM "${APP_ROLE}"`)
  await owned.unsafe(`GRANT SELECT ON TABLE public.schema_migrations TO "${APP_ROLE}"`)
}

/** A handover database in the state the lifecycle leaves it: owner role, migrations as the owner, then the grant to the app role. */
async function provisionHandoverDb(server: Sql, key: string, db: string): Promise<void> {
  await ensureModuleRoles(server as never, 'handover', APP_PASSWORD)
  await server.unsafe(`CREATE DATABASE "${db}" OWNER "${OWNER_ROLE}"`)
  await server.unsafe(`GRANT CONNECT ON DATABASE "${db}" TO "${APP_ROLE}"`)
  // the migration pool runs AS the owner (a session parameter in the url), so the tables belong to m_handover
  const owned = adminPool(`${key}-owner`, urlOf(db, { options: `-c role=${OWNER_ROLE}` }), 2)
  try {
    const [who] = await owned<{ usr: string }[]>`SELECT current_user AS usr`
    if (who?.usr !== OWNER_ROLE) throw new Error(`[handover-iso] the migration pool runs as ${who?.usr}, not ${OWNER_ROLE}`)
    await runMigrations({ sql: owned, dir: path.join(HANDOVER_MODULE_ROOT, 'migrations'), releaseRef: 'dist-v0.0.1', log: () => {} })
    await grantLikeLifecycle(owned)
  } finally {
    await evictTenantPool(ADMIN_POOL_ID(`${key}-owner`))
  }
}

interface LeafProcess {
  server: http.Server
  close(): Promise<void>
}

const saved: Record<string, string | undefined> = {}
let leaf: LeafProcess | undefined
let createdRoles = false
let createdReader = false

/**
 * Starts the harness: one kernel database and one handover database per customer, and the one handover leaf the
 * app half calls (HANDOVER_SERVICE_URL, INTERNAL_HANDOVER_SECRET are set for the run and restored by close()).
 */
export async function startHarness(keys: readonly string[], opts: { harnessDatabaseUrl: string | undefined }): Promise<Harness> {
  harnessUrl = opts.harnessDatabaseUrl ?? ''
  const run = `${process.pid}_${Math.random().toString(36).slice(2, 8)}`
  const runHex = randomBytes(4).toString('hex')
  const secret = `handover-iso-secret-${runHex}`
  const adminUrl = urlOf('postgres')
  const server = adminPool('server', adminUrl, 2)
  const created: string[] = []
  const customers: Record<string, Customer> = {}
  const pools: string[] = []

  const harness: Harness = {
    customers,
    server,
    async close() {
      let first: unknown
      const step = async (fn: () => unknown): Promise<void> => {
        try {
          await fn()
        } catch (e) {
          first ??= e
        }
      }
      // the leaf first (its pools hold sessions on the handover databases), then the customers' and the oracle's pools
      if (leaf) await step(() => leaf!.close())
      leaf = undefined
      for (const c of Object.values(customers)) await step(() => evictTenantPool(c.tenantId))
      for (const id of pools) await step(() => evictTenantPool(id))
      for (const name of created) await step(() => server.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`))
      if (createdRoles) {
        await step(() => server.unsafe(`DROP ROLE IF EXISTS ${APP_ROLE}`))
        await step(() => server.unsafe(`DROP ROLE IF EXISTS ${OWNER_ROLE}`))
        createdRoles = false
      }
      if (createdReader) {
        await step(() => server.unsafe(`DROP ROLE IF EXISTS ${READER_ROLE}`))
        createdReader = false
      }
      await step(() => evictTenantPool(ADMIN_POOL_ID('server')))
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      if (first) throw first
    },
  }

  try {
    const [roles] = await server<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_roles WHERE rolname IN (${OWNER_ROLE}, ${APP_ROLE})`
    createdRoles = roles!.n === 0

    for (const [i, key] of keys.entries()) {
      const tenantId = `0192b0a0-0000-7000-8000-${runHex}${key.toLowerCase().charCodeAt(0).toString(16).padStart(2, '0')}${String(i).padStart(2, '0')}`
      const kernelDb = `handover_iso_test_${key.toLowerCase()}_${run}`
      const leafDb = tenantModuleDbName(tenantId, 'handover')
      await server.unsafe(`CREATE DATABASE "${kernelDb}"`)
      created.push(kernelDb)
      const kernel = adminPool(`${key}-kernel`, urlOf(kernelDb), 1)
      pools.push(ADMIN_POOL_ID(`${key}-kernel`))
      await migrateKernel(kernel, 'before-role')
      created.push(leafDb)
      await provisionHandoverDb(server, key, leafDb)
      const leafAdmin = adminPool(`${key}-leaf`, urlOf(leafDb), 2)
      pools.push(ADMIN_POOL_ID(`${key}-leaf`))
      const ctx = { id: tenantId, slug: `iso-handover-${key.toLowerCase()}`, dbUrl: urlOf(kernelDb), dbMax: 3, dbPrepare: true } as unknown as TenantContext
      customers[key] = { key, tenantId, slug: ctx.slug, kernelDb, leafDb, ctx, kernel, leafAdmin }
    }
    const [reader] = await server<{ exists: boolean }[]>`SELECT EXISTS (SELECT FROM pg_roles WHERE rolname = ${READER_ROLE}) AS exists`
    if (!reader!.exists) {
      await server.unsafe(`CREATE ROLE ${READER_ROLE} NOLOGIN`)
      createdReader = true
    }
    for (const c of Object.values(customers)) await migrateKernel(c.kernel, 'after-role')

    // The handover leaf: the module's own factory, on loopback, opening t_<hex32>__handover as the module's app role.
    // It is imported by path from the repository (the app half has no dependency on the leaf's package).
    const leafApp = path.join(HANDOVER_MODULE_ROOT, 'src', 'app.ts')
    const { buildApp } = (await import(/* @vite-ignore */ leafApp)) as {
      buildApp: (env: Record<string, string | undefined>, opts?: { log?: () => void }) => LeafProcess
    }
    const appUrl = serverUrl()
    appUrl.pathname = '/postgres'
    appUrl.username = APP_ROLE
    appUrl.password = encodeURIComponent(APP_PASSWORD)
    leaf = buildApp({ GREMION_HANDOVER_PG_URL: appUrl.toString(), INTERNAL_HANDOVER_SECRET: secret }, { log: () => {} })
    await new Promise<void>((resolve) => leaf!.server.listen(0, '127.0.0.1', resolve))
    const addr = leaf.server.address()
    if (!addr || typeof addr === 'string') throw new Error('[handover-iso] the handover leaf is not listening')
    for (const key of ['HANDOVER_SERVICE_URL', 'INTERNAL_HANDOVER_SECRET']) saved[key] = process.env[key]
    process.env.HANDOVER_SERVICE_URL = `http://127.0.0.1:${addr.port}`
    process.env.INTERNAL_HANDOVER_SECRET = secret
  } catch (err) {
    await harness.close().catch(() => {})
    throw err
  }
  return harness
}

// == kernel fixtures

export interface KernelSeed {
  unitId: string
  unitName: string
  roleId: string
  roleName: string
}

/** One org unit with one role and the given members (roster rows). */
export async function seedKernel(c: Customer, opts: { unitName?: string; roleName?: string; members: readonly string[] }): Promise<KernelSeed> {
  const unitName = opts.unitName ?? `Vorstand ${c.key}`
  const roleName = opts.roleName ?? `Vorsitz ${c.key}`
  const [unit] = await c.kernel<{ id: string }[]>`
    INSERT INTO org_units (name, kind, visibility, wants_matrix_room, wants_nextcloud_folder)
    VALUES (${unitName}, 'council', 'all_members', false, false) RETURNING id`
  for (const userId of opts.members) await c.kernel`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id) VALUES (${unit!.id}, ${userId})`
  const [role] = await c.kernel<{ id: string }[]>`INSERT INTO committee_roles (org_unit_id, name) VALUES (${unit!.id}, ${roleName}) RETURNING id`
  return { unitId: unit!.id, unitName, roleId: role!.id, roleName }
}

export async function seedAssignment(c: Customer, roleId: string, userId: string, startDate: string | null, endDate: string | null): Promise<void> {
  await c.kernel`
    INSERT INTO role_assignments (role_id, user_keycloak_id, start_date, end_date, status, assigned_by_keycloak_id)
    VALUES (${roleId}, ${userId}, ${startDate}, ${endDate}, 'active', ${uid('assigner')})`
}

// == driving the real handlers as one customer

const localsOf = (s: Session) => ({
  auth: async () => ({ user: { id: s.id, roles: [...s.roles], loa: s.loa ?? 2, authTime: s.authTime ?? Math.floor(Date.now() / 1000) } }),
})

/** Runs a handler inside the customer's tenant context; an HTTP error of the framework becomes a status, like the framework does. */
export async function asTenant(c: Customer, run: () => Promise<Response> | Response): Promise<Reply & { response: Response | null }> {
  try {
    const res = await runWithTenant(c.ctx, () => run())
    const copy = res.clone()
    const text = await copy.text()
    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {
      /* not JSON (a PDF): keep the text */
    }
    return { status: res.status, body, response: res }
  } catch (e) {
    if (isHttpError(e)) return { status: e.status, body: e.body, response: null }
    throw e
  }
}

const jsonRequest = (method: string, body?: unknown): Request =>
  new Request('http://handover.example.org/', { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

/** Every route the suites use, as `person` of customer `c`. */
export function api(c: Customer, who: Session) {
  const locals = localsOf(who)
  const call = (run: (e: never) => Promise<Response> | Response): Promise<Reply> => asTenant(c, () => run({ locals } as never))
  const withEvent = (handler: unknown, id: string, method: string, body?: unknown) =>
    asTenant(c, () => (handler as (e: unknown) => Promise<Response>)({ locals, params: { id }, request: jsonRequest(method, body) }))
  return {
    listTracks: () => call((e) => (listTracks as (e: never) => Promise<Response>)(e)),
    createTrack: (body: unknown) => asTenant(c, () => (createTrack as (e: unknown) => Promise<Response>)({ locals, request: jsonRequest('POST', body) })),
    readTrack: (id: string) => withEvent(readTrack, id, 'GET'),
    createSection: (trackId: string, body: unknown) => withEvent(createSection, trackId, 'POST', body),
    saveSection: (trackId: string, body: unknown) => withEvent(saveSection, trackId, 'PATCH', body),
    listEvents: (query = '') => asTenant(c, () => (listEvents as (e: unknown) => Promise<Response>)({ locals, url: new URL(`http://handover.example.org/api/handover/events${query}`) })),
    createEvent: (body: unknown) => asTenant(c, () => (createEvent as (e: unknown) => Promise<Response>)({ locals, request: jsonRequest('POST', body) })),
    readEvent: (id: string) => withEvent(readEvent, id, 'GET'),
    refreshContributions: (id: string) => withEvent(refreshContributions, id, 'POST'),
    transition: (id: string, to: string) => withEvent(transition, id, 'POST', { to }),
    designate: (id: string, signatories: unknown) => withEvent(designate, id, 'PUT', { signatories }),
    gap: (id: string, body: unknown) => withEvent(addGap, id, 'POST', body),
    sign: (id: string, signatoryId: string, capacity: string) => withEvent(signEvent, id, 'POST', { signatoryId, capacity }),
    finish: (id: string) => withEvent(finishEvent, id, 'POST'),
    readSnapshot: (id: string) => withEvent(readSnapshot, id, 'GET'),
    pdf: (id: string) => withEvent(snapshotPdf, id, 'GET'),
  }
}

export type Api = ReturnType<typeof api>

// == a complete handover, through the routes

export interface SealedHandover {
  trackId: string
  sectionId: string
  eventId: string
  snapshotId: string
  contentHash: string
  trackName: string
  sectionBody: string
  outgoing: string
  incoming: string
}

export interface SealedOptions {
  admin: Session
  outgoing: Session
  incoming: Session
  unitId: string
  trackName: string
  sectionBody: string
  termEnd?: string
}

/** Track bound to the unit, one required section filled by the outgoing person, both parties sign: SIGNED, with its snapshot. */
export async function sealedHandover(c: Customer, o: SealedOptions): Promise<SealedHandover> {
  const admin = api(c, o.admin)
  const track = await admin.createTrack({ name: o.trackName, bindings: [{ kind: 'org_unit', orgUnitId: o.unitId }], modules: ['board'] })
  if (track.status !== 201) throw new Error(`createTrack: ${track.status} ${JSON.stringify(track.body)}`)
  const trackId = track.body.data.id as string
  const section = await admin.createSection(trackId, { sourceKind: 'guided', sectionType: 'where_things_live', title: 'Ablage', required: true })
  if (section.status !== 201) throw new Error(`createSection: ${section.status} ${JSON.stringify(section.body)}`)
  const sectionId = section.body.data.id as string
  const created = await admin.createEvent({
    trackId,
    outgoingUserId: o.outgoing.id,
    outgoingName: 'Alice Example',
    incomingUserId: o.incoming.id,
    incomingName: 'Bob Example',
    termEnd: o.termEnd ?? '2027-03-31',
  })
  if (created.status !== 201) throw new Error(`createEvent: ${created.status} ${JSON.stringify(created.body)}`)
  const eventId = created.body.data.id as string
  const out = api(c, o.outgoing)
  const saved = await out.saveSection(trackId, { sectionId, body: o.sectionBody })
  if (saved.status !== 200) throw new Error(`saveSection: ${saved.status} ${JSON.stringify(saved.body)}`)
  // the modules the track selects are asked (a module that is not served is stored as such): a contribution row per module
  const refreshed = await out.refreshContributions(eventId)
  if (refreshed.status !== 200) throw new Error(`refreshContributions: ${refreshed.status} ${JSON.stringify(refreshed.body)}`)
  for (const to of ['READY', 'HANDOFF']) {
    const t = await out.transition(eventId, to)
    if (t.status !== 200) throw new Error(`transition ${to}: ${t.status} ${JSON.stringify(t.body)}`)
  }
  const view = (await admin.readEvent(eventId)).body.data
  let signed: Reply | undefined
  for (const [session, kind] of [[o.outgoing, 'outgoing'], [o.incoming, 'incoming']] as const) {
    const signatory = (view.signatories as { id: string; partyKind: string }[]).find((s) => s.partyKind === kind)
    if (!signatory) throw new Error(`no ${kind} signatory`)
    signed = await api(c, session).sign(eventId, signatory.id, kind === 'outgoing' ? 'Vorsitz' : 'Nachfolge')
    if (signed.status !== 200) throw new Error(`sign ${kind}: ${signed.status} ${JSON.stringify(signed.body)}`)
  }
  const after = signed!.body.data
  if (after.state !== 'SIGNED' || typeof after.snapshotId !== 'string') throw new Error(`the handover is not SIGNED: ${JSON.stringify(after)}`)
  const snap = await admin.readSnapshot(after.snapshotId as string)
  return {
    trackId,
    sectionId,
    eventId,
    snapshotId: after.snapshotId as string,
    contentHash: snap.body.data.contentHash as string,
    trackName: o.trackName,
    sectionBody: o.sectionBody,
    outgoing: o.outgoing.id,
    incoming: o.incoming.id,
  }
}

// == the oracle: everything the module holds for one customer, read over the administrative connection

/** Every table of the handover database except the migration ledger, in a stable order, as one string. */
export async function fingerprint(c: Customer, opts: { ignoreColumns?: readonly string[] } = {}): Promise<string> {
  const skip = new Set(opts.ignoreColumns ?? [])
  const tables = await c.leafAdmin<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'schema_migrations' ORDER BY table_name`
  const out: Record<string, unknown[]> = {}
  for (const { table_name } of tables) out[table_name] = (await c.leafAdmin.unsafe(`SELECT t.* FROM "${table_name}" t ORDER BY to_jsonb(t)::text`)).map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => !skip.has(k))))
  return JSON.stringify(out)
}
