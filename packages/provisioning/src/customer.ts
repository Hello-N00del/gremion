// packages/provisioning/src/customer.ts — create, suspend, resume and inspect
// a customer (TASK-043 §5). Every function here is ORDER and POST-CONDITIONS
// over the ports; the phases map onto the containers and the host exactly as
// `gremion-tenant create` runs them:
//
//   phase A (container)  validate -> control row `provisioning` + primary host
//                        -> ledger opened -> realm_created -> database_created
//                        (ensureKernelDatabase, config.json, gremion-ui's
//                        runMigrations as the owner, seeds off, post-condition
//                        read from the database) -> governance_database_created
//                        (TASK-084-a: ensure, migrate as the owner, bind, post-condition
//                        read from the governance database) -> domain_bound ->
//                        storage_prefix_reserved -> first_body_created ->
//                        broker_account_created (kernel only)
//   host                 gremion-vendor-mail realm-smtp --tenant, then
//                        recordHostStep (verifies the stamp over Keycloak)
//   phase B (container)  first_accounts_created -> per --enable: the
//                        operator's DPIA decision recorded, enableModule
//                        through the level-1 gate (TASK-044) -> broker users
//                        for the enabled modules -> active, setup_complete ->
//                        the roster's move to the kernel model, asked ONLY
//                        while the customer is still being created (its status
//                        when phase B began was `provisioning`)
//   host                 the router file (render-router + atomic write)
// Both phases first run the gate's pre-flight (TASK-044 lane note D2): the
// release tip, a current-tip isolation pass and a DPIA decision per --enable
// module, BEFORE the phase's first write.
import type { UnprovenEnablement } from '@gremion/tenant-store/lifecycle'
import { assertUuid, ProvisioningError } from './errors.ts'
import { doneKinds, isDuplicateDone, latestStatus } from './ledger.ts'
import { openLedger, runPhase, type RunPhaseResult } from './machine.ts'
import { BOARD_MODULE, enableOne, ensureBoardLocation, preflightGate } from './module-gate.ts'
import { assertEnableList, CREATE_TIME_CLOSED } from './operator-gate.ts'
import type { AdminSpec, ControlRow, CustomerRef, DpiaSpec, GovernancePostCondition, ProvisioningDeps, RosterAdoption, RosterNotAsked } from './ports.ts'
import { assertCustomerSlug, principalFor, tokenFor } from './slug.ts'
import { EXECUTION_ORDER, isComplete, type StepKind, type StepStatus } from './steps.ts'

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

export interface CreateSpec {
  slug: string
  host: string
  /** Operator --enable ids (validated against the catalogue, board denied). */
  enable: readonly string[]
  /** The ops-realm user id of the operator (actor_operator_id, enabled_by). */
  operatorId: string
  /** The first IT-administrator and council-administrator (PRD-IDN-005). */
  admins: readonly AdminSpec[]
  /**
   * TASK-044 (lane note D2): the operator's dated DPIA-applicability decision
   * per enabled module, recorded after phase A and before its enable. A module
   * without one (and none recorded for the customer) refuses NO_DPIA_DECISION
   * before any write.
   */
  dpia?: Readonly<Record<string, DpiaSpec>>
  /**
   * create-harden H3: phase B leaves the customer `provisioning`; the host
   * marks it active (activateCustomer) only after it has written the router,
   * so a router failure never leaves an active customer with no route.
   */
  deferActivation?: boolean
}

export function assertHost(host: string): string {
  if (typeof host !== 'string' || !HOST.test(host)) throw new ProvisioningError('INVALID_INPUT', `host ${JSON.stringify(host)} is not a canonical lowercase DNS name`)
  return host
}

export function assertAdmins(admins: readonly AdminSpec[]): AdminSpec[] {
  const roles = admins.map((a) => a.role).sort()
  if (JSON.stringify(roles) !== JSON.stringify(['council-admin', 'it-admin'])) {
    throw new ProvisioningError('INVALID_INPUT', 'exactly one it-admin and one council-admin are required (PRD-IDN-005)')
  }
  for (const a of admins) {
    if (typeof a.email !== 'string' || !EMAIL.test(a.email.toLowerCase())) throw new ProvisioningError('INVALID_INPUT', `admin email ${JSON.stringify(a.email)} is not an address`)
  }
  return admins.map((a) => ({ role: a.role, email: a.email.toLowerCase() }))
}

function refOf(row: ControlRow, host: string): CustomerRef {
  return { id: row.id, slug: row.slug, token: tokenFor(row.slug), realm: row.realm, host }
}

/** Validation shared by every phase: the inputs, before any write. */
/**
 * `isReservedHost` (the platform's reserved names and the control panel's own host, built by the caller from the
 * environment next to PLATFORM_DOMAIN) refuses a host that may never be a customer's, BEFORE any write: the registry
 * refuses it too, but only after the tenant row exists. Absent: not checked (tests).
 */
export function validateCreate(
  spec: CreateSpec,
  catalogueIds: readonly string[],
  isReservedHost?: (host: string) => boolean,
): { slug: string; host: string; token: string; enable: string[]; admins: AdminSpec[] } {
  const slug = assertCustomerSlug(spec.slug)
  const token = tokenFor(slug)
  const host = assertHost(spec.host)
  if (isReservedHost?.(host)) {
    throw new ProvisioningError('INVALID_INPUT', `host ${JSON.stringify(host)} is reserved for the platform or is the control panel's own host and can never be a customer host`)
  }
  assertUuid(spec.operatorId, 'operator id')
  const enable = assertEnableList(spec.enable, catalogueIds)
  const closed = enable.find((id) => CREATE_TIME_CLOSED.has(id))
  if (closed !== undefined) {
    throw new ProvisioningError('MODULE_DENIED', `module ${closed} cannot be enabled at creation: it is switched on for the customer afterwards (enable_module); nothing was written`)
  }
  const admins = assertAdmins(spec.admins)
  return { slug, host, token, enable, admins }
}

/**
 * Every --enable id must have the plt.module_version row `init` loads (Q20),
 * checked BEFORE any write (review B1, r2): otherwise enableModule refuses it
 * MODULE_VERSION_UNKNOWN in phase B, after the realm exists and both
 * administrators were invited, and the customer is stuck in `provisioning`.
 */
export async function assertEnableLoaded(enable: readonly string[], deps: Pick<ProvisioningDeps, 'modules'>): Promise<void> {
  if (!enable.length) return
  const missing = await deps.modules.unloaded(enable)
  if (missing.length) {
    throw new ProvisioningError(
      'MODULE_NOT_LOADED',
      `module(s) ${missing.join(', ')} cannot be enabled: gremion-tenant init loaded no plt.module_version for them (undecided under Q20, e.g. no retention profile declared); nothing was written`,
    )
  }
}

/**
 * The board's database server answers, checked BEFORE the phase writes anything (phase A: no row, no realm
 * exists yet; phase B: no administrator is invited for a create that cannot finish). Only the board is
 * asked: it is the one module whose create path writes a location flag, and a pre-check on every module
 * that declares a database would also change the creates with calendar, content, newsletter and finance,
 * whose servers a create has never been refused over. A passing check does not promise the server stays up:
 * if it fails a moment later, the create stops inside enableModule, whose order (database first,
 * enablement last) leaves no `enabled` row without a database, and a rerun resumes. Does nothing while the
 * catalogue's board entry declares no database. A declared database with no way to ask fails closed:
 * never a skipped check.
 */
export async function assertBoardServerAnswers(modules: readonly string[], deps: Pick<ProvisioningDeps, 'modules'>): Promise<void> {
  if (!modules.includes(BOARD_MODULE)) return
  const service = deps.modules.databaseService?.(BOARD_MODULE) ?? null
  if (!service) return
  if (!deps.modules.assertServerAnswers) {
    throw new ProvisioningError('PRECONDITION', `module servers are not checked by this port set, but the board declares a database on ${service}; nothing was written`)
  }
  await deps.modules.assertServerAnswers(service)
}

/** The control row for `slug`, created `provisioning` with its primary host if absent. */
async function ensureControlRow(deps: ProvisioningDeps, slug: string, host: string): Promise<{ row: ControlRow; created: boolean }> {
  const existing = await deps.control.getBySlug(slug)
  if (existing) {
    if (existing.status === 'deleted' || existing.status === 'deleting') {
      throw new ProvisioningError('CUSTOMER_STATE', `slug ${slug} is a tombstone (status ${existing.status}); identifiers are never reissued`)
    }
    if (existing.host !== null && existing.host !== host) {
      throw new ProvisioningError('CUSTOMER_STATE', `customer ${slug} is bound to ${existing.host}, not ${host}`)
    }
    if (existing.host === null) {
      // a crash between the tenant insert and addTenantDomain: bind the host now, or domain_bound fails forever
      await deps.control.bindPrimaryHost(existing.id, host)
      return { row: { ...existing, host }, created: false }
    }
    return { row: existing, created: false }
  }
  return { row: await deps.control.registerProvisioning({ slug, host, realm: slug }), created: true }
}

export interface PhaseOutcome {
  customer: CustomerRef
  run: RunPhaseResult
}

export async function createPhaseA(spec: CreateSpec, deps: ProvisioningDeps): Promise<PhaseOutcome & { registered: boolean }> {
  const v = validateCreate(spec, deps.modules.catalogueIds(), deps.isReservedHost)
  await assertEnableLoaded(v.enable, deps)
  // TASK-044 D2: a stale tip, a missing pass or a missing DPIA decision fails before a realm exists
  await preflightGate(v.enable, spec.dpia, (await deps.control.getBySlug(v.slug))?.id ?? null, spec.operatorId, deps.gate)
  // the board's database server being down refuses the create here, with nothing written to clean up
  await assertBoardServerAnswers(v.enable, deps)
  const { row, created } = await ensureControlRow(deps, v.slug, v.host)
  const c = refOf(row, v.host)
  await openLedger(deps.ledger, c.id, spec.operatorId)
  const run = await runPhase('a', {
    customerId: c.id,
    operatorId: spec.operatorId,
    ledger: deps.ledger,
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.hooks ? { hooks: deps.hooks } : {}),
    steps: {
      realm_created: () => deps.realm.ensureRealm(c),
      database_created: async () => {
        await deps.kernel.ensureDatabase(c)
        await deps.config.ensure(c)
        await deps.kernel.migrate(c)
        const pc = await deps.kernel.postCondition(c)
        if (JSON.stringify(pc.ledgerColumns) !== JSON.stringify(['filename', 'applied_at'])) {
          throw new ProvisioningError('POSTCONDITION', `the kernel ledger has columns [${pc.ledgerColumns.join(', ')}], not gremion-ui's (filename, applied_at): it was not migrated by db.ts runMigrations (Q3)`)
        }
        if (pc.seedRows.length) throw new ProvisioningError('POSTCONDITION', `the kernel ledger records seed file(s) ${pc.seedRows.join(', ')}: GREMION_DISABLE_SEEDS was not "true"`)
        if (pc.committees !== 0) throw new ProvisioningError('POSTCONDITION', `the fresh kernel database holds ${pc.committees} committee(s), expected 0`)
        if (pc.orgUnits !== 0) throw new ProvisioningError('POSTCONDITION', `the fresh kernel database holds ${pc.orgUnits} org unit(s) before the first body, expected 0`)
      },
      governance_database_created: () => makeGovernanceDatabase(c, deps),
      domain_bound: () => deps.domain.assertBound(c),
      storage_prefix_reserved: () => deps.storage.reservePrefix(c),
      first_body_created: async () => {
        await deps.firstBody.ensure(c)
        const pc = await deps.kernel.postCondition(c)
        if (pc.orgUnits !== 1 || pc.committees !== 0) {
          throw new ProvisioningError('POSTCONDITION', `after the first body the kernel database holds ${pc.orgUnits} org unit(s) and ${pc.committees} committee(s), expected 1 and 0`)
        }
      },
      broker_account_created: async () => {
        await deps.broker.ensure(c, [])
      },
    },
  })
  return { customer: c, run, registered: created }
}

/** The governance step, the same for a create and for `governanceEnsure`: each call creates only what is missing. */
async function makeGovernanceDatabase(c: CustomerRef, deps: Pick<ProvisioningDeps, 'governance'>): Promise<void> {
  await deps.governance.ensureDatabase(c)
  await deps.governance.migrate(c)
  await deps.governance.bind(c)
  assertGovernancePostCondition(c, await deps.governance.postCondition(c))
}

/**
 * TASK-084-a: the governance step's post-condition, checked on what the
 * adapter read from the database itself, in this order: binding, ledger,
 * shipped hashes, row level security, CONNECT, where the pool really is.
 */
function assertGovernancePostCondition(c: CustomerRef, pc: GovernancePostCondition): void {
  const fail = (m: string): never => {
    throw new ProvisioningError('POSTCONDITION', m)
  }
  const b = pc.binding
  if (!b) fail(`gov.database_binding of ${c.id} holds no row: the database was not bound`)
  else if (b.customerId !== c.id || b.tenantToken !== c.token || b.contextCode !== 'gov') {
    fail(`gov.database_binding names (${b.customerId}, ${b.tenantToken}, ${b.contextCode}), expected (${c.id}, ${c.token}, gov): a database_binding of another customer is not adopted`)
  }
  const shipped = pc.shipped.map((f) => f.filename)
  if (JSON.stringify(pc.ledger.map((f) => f.filename)) !== JSON.stringify(shipped)) {
    fail(`the governance ledger lists [${pc.ledger.map((f) => f.filename).join(', ')}], the shipped migrations are [${shipped.join(', ')}]`)
  }
  for (const [i, f] of pc.ledger.entries()) {
    if (f.sha256 !== pc.shipped[i]?.sha256) fail(`the governance ledger sha256 of ${f.filename} is not the shipped file's`)
  }
  if (pc.unforcedRlsTables.length) fail(`row level security is not forced on gov.${pc.unforcedRlsTables.join(', gov.')}`)
  const want = [...pc.expectedConnectGrantees].sort()
  const got = [...pc.connectGrantees].sort()
  if (got.includes('PUBLIC') || JSON.stringify(got) !== JSON.stringify(want)) {
    fail(`CONNECT on the governance database is held by [${got.join(', ')}], expected exactly [${want.join(', ')}] and never PUBLIC`)
  }
  if (pc.currentDatabase !== pc.expectedDatabase) fail(`the governance pool is connected to database ${JSON.stringify(pc.currentDatabase)}, not ${JSON.stringify(pc.expectedDatabase)}`)
}

async function requireCustomer(deps: ProvisioningDeps, slug: string): Promise<CustomerRef & { status: ControlRow['status'] }> {
  const s = assertCustomerSlug(slug)
  const row = await deps.control.getBySlug(s)
  if (!row) throw new ProvisioningError('NOT_FOUND', `no customer ${s}`)
  if (!row.host) throw new ProvisioningError('CUSTOMER_STATE', `customer ${s} has no primary host bound`)
  return { ...refOf(row, row.host), status: row.status }
}

/**
 * The host phase's ledger step: the host already ran
 * `gremion-vendor-mail realm-smtp --realm <r> --tenant <token>`; this verifies
 * the stamp over Keycloak (the post-condition, never the launcher's exit code)
 * and records mail_principal_issued.
 */
export async function recordHostStep(slug: string, kind: StepKind, operatorId: string, deps: ProvisioningDeps): Promise<PhaseOutcome> {
  if (kind !== 'mail_principal_issued') throw new ProvisioningError('INVALID_INPUT', `record-step accepts mail_principal_issued only, not ${kind}`)
  const c = await requireCustomer(deps, slug)
  const run = await runPhase('host', {
    customerId: c.id,
    operatorId,
    ledger: deps.ledger,
    ...(deps.log ? { log: deps.log } : {}),
    steps: { mail_principal_issued: () => assertSmtpStamped(c, deps) },
  })
  return { customer: c, run }
}

export async function assertSmtpStamped(c: CustomerRef, deps: ProvisioningDeps): Promise<void> {
  const got = await deps.realm.readSmtp(c.realm)
  const sender = deps.mailSender ?? { mode: 'stalwart' as const }
  if (sender.mode === 'relay') {
    // PLAN-mail-transport: one shared relay credential, no per-realm principal.
    // readSmtp reports a user only when a password is set, so an authenticating
    // relay needs a user read back; an IP-allow-listed one (user '') needs none.
    const problems: string[] = []
    if ((got.user ?? '').startsWith('kc-') || (got.from ?? '').startsWith('kc-')) {
      problems.push(`the realm carries the per-customer principal ${got.user ?? got.from} but MAIL_TRANSPORT is relay -- migration residue`)
    } else if ((got.user ?? '') !== sender.user) {
      problems.push(`user ${JSON.stringify(got.user)} (want ${JSON.stringify(sender.user === '' ? null : sender.user)})`)
    }
    if (got.from !== sender.fromAddress && !(got.from ?? '').startsWith('kc-')) problems.push(`from ${JSON.stringify(got.from)} (want ${sender.fromAddress})`)
    if (got.host !== sender.host) problems.push(`host ${JSON.stringify(got.host)} (want ${sender.host})`)
    if (got.port !== String(sender.port)) problems.push(`port ${JSON.stringify(got.port)} (want ${sender.port})`)
    const wantStarttls = sender.port === 465 ? 'false' : 'true'
    if (got.starttls !== wantStarttls) problems.push(`starttls ${JSON.stringify(got.starttls)} (want ${wantStarttls})`)
    if (problems.length) throw new ProvisioningError('POSTCONDITION', `realm ${c.realm} is not stamped with the relay sender: ${problems.join('; ')}`)
    return
  }
  const want = principalFor(c.token, deps.platformDomain)
  const problems: string[] = []
  if (got.user !== want) problems.push(`user ${JSON.stringify(got.user)} (want ${want})`)
  if (got.from !== want) problems.push(`from ${JSON.stringify(got.from)} (want ${want})`)
  if (got.host !== `mail.${deps.platformDomain}`) problems.push(`host ${JSON.stringify(got.host)} (want mail.${deps.platformDomain})`)
  if (got.port !== '587') problems.push(`port ${JSON.stringify(got.port)} (want 587)`)
  if (got.starttls !== 'true') problems.push(`starttls ${JSON.stringify(got.starttls)} (want true)`)
  if (problems.length) throw new ProvisioningError('POSTCONDITION', `realm ${c.realm} is not stamped with its own submission principal: ${problems.join('; ')}`)
}

/**
 * The roster of a customer moves to the kernel model as an operation of its own: asked at the end of phase B while the customer is still being
 * created, and by the `adopt-kernel-roster` verb (the host runs it for a new customer after the kernel-api chain; for an active one it is the
 * deliberate act). Whatever it answers, it never fails the create and
 * never touches the ledger: a customer that is not ready stays in app mode and works. The answer is returned for the create's report.
 */
async function adoptRoster(c: CustomerRef, deps: Pick<ProvisioningDeps, 'roster' | 'log'>): Promise<RosterAdoption | null> {
  if (!deps.roster) return null
  try {
    return await deps.roster.adoptKernelRoster(c)
  } catch (err) {
    // the port reports its own failures as a value; this is the net under it. The class and the code of the error are logged and no more: a message
    // may name a person
    const code = shaped((err as { code?: unknown } | null)?.code)
    const cls = err instanceof Error ? (shaped(err.name) ?? 'Error') : typeof err
    deps.log?.(`roster: the move of ${c.slug} to the kernel model failed unexpectedly (${cls}${code ? `, code ${code}` : ''}); it stays in app mode`)
    if (code === null) return { status: 'failed', code: 'error' }
    // five characters of digits and capitals with a digit among them is a database SQLSTATE
    return { status: 'failed', code: /^(?=.*[0-9])[0-9A-Z]{5}$/.test(code) ? `db_${code.toLowerCase()}` : code.toLowerCase() }
  }
}

/** A name or code that is safe to log: letters, digits and underscores only. */
const shaped = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(v) ? v : null)

export async function adoptKernelRosterBySlug(slug: string, deps: Pick<ProvisioningDeps, 'control' | 'roster' | 'log'>): Promise<{ customer: CustomerRef; roster: RosterAdoption }> {
  const c = await requireCustomer(deps as ProvisioningDeps, slug)
  if (c.status !== 'provisioning' && c.status !== 'active') throw new ProvisioningError('CUSTOMER_STATE', `customer ${c.slug} is ${c.status}; the roster is moved while it is provisioning or active`)
  if (!deps.roster) throw new ProvisioningError('PRECONDITION', 'this port set has no roster port')
  return { customer: c, roster: (await adoptRoster(c, deps))! }
}

/** The report of a phase B run that did not ask for the roster's move: the customer was active when it began (see RosterNotAsked). */
function rosterNotAsked(c: CustomerRef): RosterNotAsked {
  return { status: 'not_asked', code: 'customer_active', next: `adopt-kernel-roster ${c.slug}` }
}

export async function createPhaseB(
  spec: CreateSpec,
  deps: ProvisioningDeps,
): Promise<PhaseOutcome & { enabled: string[]; reloaded: boolean; activated: boolean; roster: RosterAdoption | RosterNotAsked | null }> {
  const v = validateCreate(spec, deps.modules.catalogueIds(), deps.isReservedHost)
  await assertEnableLoaded(v.enable, deps)
  const c = await requireCustomer(deps, v.slug)
  if (c.host !== v.host) throw new ProvisioningError('CUSTOMER_STATE', `customer ${v.slug} is bound to ${c.host}, not ${v.host}`)
  if (c.status !== 'provisioning' && c.status !== 'active') throw new ProvisioningError('CUSTOMER_STATE', `customer ${v.slug} is ${c.status}; resume it instead`)
  // Read ONCE, here, before phase B activates anything: a customer that is `provisioning` now is still being created (a resumed create and a deferred
  // activation included) and is asked for the roster's move at the end; one that is already `active` is a finished customer and is never switched here
  const beingCreated = c.status === 'provisioning'
  // TASK-044 D2: re-checked before the accounts step (the tip or a result may have moved since phase A)
  await preflightGate(v.enable, spec.dpia, c.id, spec.operatorId, deps.gate)
  // only the modules not enabled yet need their server: a finished module is not asked again on a rerun
  const alreadyEnabled = new Set(await deps.modules.enabled(c))
  await assertBoardServerAnswers(v.enable.filter((m) => !alreadyEnabled.has(m)), deps)
  // an active customer is never flipped, so one whose board location is not `module` is refused here, before
  // any module is enabled. Not conditional on the board being enabled yet: a board enabled before it declared
  // a database has no module database row, and the real enableModule would create an empty database beside
  // the kernel rows before the location step could refuse
  if (c.status === 'active' && v.enable.includes(BOARD_MODULE)) await ensureBoardLocation(c, deps)
  const run = await runPhase('b', {
    customerId: c.id,
    operatorId: spec.operatorId,
    ledger: deps.ledger,
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.hooks ? { hooks: deps.hooks } : {}),
    steps: {
      first_accounts_created: async () => {
        await assertSmtpStamped(c, deps)
        await deps.realm.ensureAdmins(c, v.admins)
      },
    },
  })
  // TASK-044: the same path as a later enable (module-gate.ts): the DPIA
  // decision recorded (reused on a resume), then enableModule through the gate.
  for (const moduleId of v.enable) {
    await enableOne(c, moduleId, { operatorId: spec.operatorId, dpia: spec.dpia?.[moduleId] }, deps)
    // the board's own database exists now (enableModule records the enablement last): say where the board lives
    if (moduleId === BOARD_MODULE) await ensureBoardLocation(c, deps)
  }
  const enabled = (await deps.modules.enabled(c)).sort()
  const broker = await deps.broker.ensure(c, enabled)
  const activated = spec.deferActivation ? false : (await activateCustomer(c, deps)).activated
  if (!(await deps.config.setupComplete(c))) await deps.config.markSetupComplete(c)
  // LAST, after the ledger is complete and the customer is active (or waiting for its router): the move to the kernel roster, reported not enforced.
  // Only for a customer that was still being created: switching a finished one is its own decision (the adopt-kernel-roster verb), and nothing of the
  // adoption is called for it (no app-reader grant, no Keycloak read, no write)
  const roster = beingCreated ? await adoptRoster(c, deps) : deps.roster ? rosterNotAsked(c) : null
  return { customer: c, run, enabled, reloaded: broker.reloaded, activated, roster }
}

/**
 * The last create step (create-harden H3): `provisioning` -> `active`, once the
 * ledger is complete. Re-runnable: an active customer is left as it is.
 */
export async function activateCustomer(c: CustomerRef & { status: ControlRow['status'] }, deps: ProvisioningDeps): Promise<{ customer: CustomerRef; activated: boolean }> {
  if (c.status === 'active') return { customer: c, activated: false }
  if (c.status !== 'provisioning') throw new ProvisioningError('CUSTOMER_STATE', `customer ${c.slug} is ${c.status}; only a provisioning customer is activated`)
  const done = doneKinds(await deps.ledger.rows(c.id))
  if (!isComplete(done)) throw new ProvisioningError('STEP_OUT_OF_ORDER', `customer ${c.slug} is not complete (missing ${EXECUTION_ORDER.filter((k) => !done.has(k)).join(', ')})`)
  await deps.control.setStatus(c.id, 'active')
  return { customer: c, activated: true }
}

export async function activateBySlug(slug: string, deps: ProvisioningDeps): Promise<{ customer: CustomerRef; activated: boolean }> {
  return activateCustomer(await requireCustomer(deps, slug), deps)
}

/**
 * Suspend (§5): status `suspended` FIRST (the app serves the branded 503 and
 * resolves nothing), then the realm disabled with notBefore and every session
 * logged out, then every module user evicted from the broker (kernel stays).
 * The host then revokes the mail principal (gremion-vendor-mail --revoke).
 */
export async function suspendCustomer(slug: string, deps: ProvisioningDeps): Promise<{ customer: CustomerRef; changed: boolean }> {
  const c = await requireCustomer(deps, slug)
  if (c.status !== 'active' && c.status !== 'suspended') throw new ProvisioningError('CUSTOMER_STATE', `customer ${c.slug} is ${c.status}; only an active customer is suspended`)
  let changed = false
  if (c.status === 'active') {
    await deps.control.setStatus(c.id, 'suspended')
    changed = true
  }
  // Always asserted, never skipped on "already disabled": the disable and the logout-all are two calls
  // (setRealmEnabled), and a rerun after a failed logout must still log every session out.
  if (await deps.realm.isEnabled(c.realm)) changed = true
  await deps.realm.setEnabled(c.realm, false)
  const r = await deps.broker.ensure(c, [])
  return { customer: c, changed: changed || r.reloaded }
}

/**
 * Resume: the host has re-issued a FRESH principal and stamped it (never
 * --rotate after a revoke); this verifies the stamp, enables the realm,
 * restores the enabled modules' broker users, and sets `active` LAST.
 */
export async function resumeCustomer(slug: string, deps: ProvisioningDeps): Promise<{ customer: CustomerRef; changed: boolean }> {
  const c = await requireCustomer(deps, slug)
  if (c.status !== 'suspended' && c.status !== 'active') throw new ProvisioningError('CUSTOMER_STATE', `customer ${c.slug} is ${c.status}; only a suspended customer is resumed`)
  await assertSmtpStamped(c, deps)
  let changed = false
  if (!(await deps.realm.isEnabled(c.realm))) {
    await deps.realm.setEnabled(c.realm, true)
    changed = true
  }
  const r = await deps.broker.ensure(c, (await deps.modules.enabled(c)).sort())
  if (c.status === 'suspended') {
    await deps.control.setStatus(c.id, 'active')
    changed = true
  }
  return { customer: c, changed: changed || r.reloaded }
}

export interface ProvisioningStatus {
  slug: string
  customerId: string
  status: ControlRow['status']
  host: string | null
  complete: boolean
  steps: { kind: StepKind; status: StepStatus | 'absent' }[]
  /**
   * TASK-044 (Q8): the customer's enabled modules that are not proven on this
   * release (no current-tip pass, a stale or interim reference, no written
   * DPIA decision). Empty before go-live (TASK-038).
   */
  unprovenEnablements: Pick<UnprovenEnablement, 'moduleKey' | 'codes' | 'reason'>[]
}

export async function provisioningStatus(slug: string, deps: Pick<ProvisioningDeps, 'control' | 'ledger' | 'gate'>): Promise<ProvisioningStatus> {
  const s = assertCustomerSlug(slug)
  const row = await deps.control.getBySlug(s)
  if (!row) throw new ProvisioningError('NOT_FOUND', `no customer ${s}`)
  const rows = await deps.ledger.rows(row.id)
  const latest = latestStatus(rows)
  const done = doneKinds(rows)
  return {
    slug: row.slug,
    customerId: row.id,
    status: row.status,
    host: row.host,
    complete: isComplete(done),
    steps: EXECUTION_ORDER.map((kind) => ({ kind, status: latest.get(kind) ?? 'absent' })),
    unprovenEnablements: (await deps.gate.unproven(row.id)).map((u) => ({ moduleKey: u.moduleKey, codes: u.codes, reason: u.reason })),
  }
}

export type GovernanceEnsureResult =
  | { customerId: string; outcome: 'pass' }
  /** `gone`: when its turn came, the slug had no row, or named a row with another id. */
  | { customerId: string; outcome: 'skipped'; status: ControlRow['status'] | 'gone' }
  /** `error` is whatever was thrown; its message may name the customer's slug, so the caller decides what to print. */
  | { customerId: string; outcome: 'fail'; error: unknown }

/**
 * The governance database of existing customers: a customer created before the governance step has none. For each
 * `active` or `suspended` row the create step's four calls, then that step recorded as done if the ledger lacks it.
 * With `check` only the post-condition is read, and nothing is written (also the content check after a restore, so
 * it never repairs). One result per row, in the order given; a failing customer does not stop the others.
 *
 * `rows` was collected before the run, and handling one customer takes time, so each row is read again right
 * before its turn and that reading decides. This narrows the window in which a status change goes unseen; it is
 * no lock, and a status can still change while its customer is handled.
 */
export async function governanceEnsure(
  rows: readonly ControlRow[],
  opts: { operatorId: string; check: boolean },
  deps: Pick<ProvisioningDeps, 'control' | 'governance' | 'ledger'>,
): Promise<GovernanceEnsureResult[]> {
  assertUuid(opts.operatorId, 'operator id')
  const results: GovernanceEnsureResult[] = []
  for (const listed of rows) {
    try {
      const row = await deps.control.getBySlug(listed.slug)
      if (row === null || row.id !== listed.id) {
        results.push({ customerId: listed.id, outcome: 'skipped', status: 'gone' })
        continue
      }
      if (row.status !== 'active' && row.status !== 'suspended') {
        results.push({ customerId: row.id, outcome: 'skipped', status: row.status })
        continue
      }
      // the governance calls read id, slug and token; an unbound host does not stop them
      const c = refOf(row, row.host ?? '')
      if (opts.check) {
        assertGovernancePostCondition(c, await deps.governance.postCondition(c))
      } else {
        await makeGovernanceDatabase(c, deps)
        await recordGovernanceStep(c.id, opts.operatorId, deps)
      }
      results.push({ customerId: row.id, outcome: 'pass' })
    } catch (error) {
      results.push({ customerId: listed.id, outcome: 'fail', error })
    }
  }
  return results
}

async function recordGovernanceStep(customerId: string, operatorId: string, deps: Pick<ProvisioningDeps, 'ledger'>): Promise<void> {
  if (doneKinds(await deps.ledger.rows(customerId)).has('governance_database_created')) return
  try {
    await deps.ledger.append(customerId, 'governance_database_created', 'done', operatorId)
  } catch (err) {
    // a concurrent run recorded it first
    if (!isDuplicateDone(err)) throw err
  }
}
