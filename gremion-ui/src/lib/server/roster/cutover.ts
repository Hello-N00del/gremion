// The roster cutover (user management, U7; Review Focus 6: the roster write fence). One customer at a time, five actions:
//
//   preview         the whole backfill is run and rolled back: what would be written and what would be refused, nothing is kept
//   run             the backfill is written and verified (state `verified` or `blocked`); the legacy roster stays the truth. While it runs, legacy
//                   roster writes are refused (cutover_running, roster/cutover-lock.ts). Its start (the check and its `running` row) is taken under the
//                   EXCLUSIVE roster lock, so of two runs one starts. Its backfill takes the SHARED one and reads the source again before it
//                   writes, so it never runs beside a flip and never writes behind one
//   flip            ONE transaction under the EXCLUSIVE roster lock: the backfill, the check, the council-admin condition, the post-flip snapshot and
//                   the flag `roster.source = kernel`. Everything or nothing: a blocked backfill, a failed check or a missing council admin
//                   rolls the whole transaction back and the flag is untouched.
//   rollback        back to `app`, only while the kernel model is exactly as the flip left it (row counts AND a content hash per table; what the kernel
//                   API's sweep moves by date is not part of the hash)
//   force-rollback  back to `app` WITHOUT that check, for the one case where the kernel database was restored from the pre-cutover dump
//
// KEYCLOAK IS READ BEFORE the transaction of a preview, a run or a flip opens: no lock is held while it answers.
//
// THE FIVE ADMIN ROLES between a run and the flip: a verified run keeps one digest per role of who held it (never an id). The flip compares the holders
// it has just read with that and, where they differ, is refused as `admin_roles_changed`: a new run is asked for. What the projection after a
// committed flip takes away is audited like what it adds. A flip with no verified run before it compares nothing.
//
// EVERY ACTION is audited: `roster.cutover.<action>` (`force-rollback` is `roster.cutover.rollback` with the result `forced`), the new
// value `<administration body id>:<run id>:<result>`, ids and codes only. The body id is the all-zero uuid while no administration body exists
// yet (a preview or a refused first run) or the kernel model is missing; where it could not be READ for another reason the entry is still written, with
// the all-zero uuid and `:scope_unread` at its end. The result is `ok`, `blocked`, `refused:<code>`, `forced` or `failed:<code>`.
//
// AN UNEXPECTED FAILURE (a Keycloak outage, a database error) is `failed:<code>`: logged and audited with safe diagnostics (diagnostics.ts: SQLSTATE,
// constraint, HTTP status, never a message), kept in the run row of a run or a flip, and then passed on to the caller.
//
// ROLLBACK AND THE RIGHTS MODES: a module in rights mode `decide` decides from the kernel roster. With the roster source back at `app` that
// roster is stale and frozen, so a rollback (clean or forced) sets every module that is in `decide` back to `shadow` IN THE SAME TRANSACTION
// (each audited `rights.mode.set`), and the old checks decide again. The alternative, refusing while a module decides, would leave a restored
// customer with no way back through the product (the rights-mode route needs the administration body of the kernel model).
import { createHash } from 'node:crypto'
import { writeAuditEntry } from '$lib/server/audit-db'
import { getDb } from '$lib/server/db'
import { readAdministrationBodyId } from '$lib/rights/load'
import { getRolloutFresh, setRollout } from '$lib/server/rollout'
import { requireTenant } from '$lib/server/tenant/context'
import type { PgTransaction } from '$lib/server/db/tx'
import { assertNoCutoverRunning, RosterLockError, setRosterWriter, takeRosterLock, withCutoverLock, withRosterWriteLock } from './cutover-lock'
import { readDirectory, runBackfill, type BackfillReport, type KcDirectory, type KcSource } from './backfill'
import { ADMIN_REALM_ROLES } from './mapping'
import { projectRealmRoles, ProjectionError, type ProjectionKc, type ProjectionResult } from './realm-projection'
import { diagnose, failureToken, logFailure } from './diagnostics'
import { RosterPreconditionError, type KernelWriteOptions } from './system-writer'
import { personIdOf, rosterRead } from './ids'
import { KernelRosterUnavailableError } from './types'

export type CutoverAction = 'preview' | 'run' | 'flip' | 'rollback' | 'force-rollback'

export const NIL_UUID = '00000000-0000-0000-0000-000000000000'

export interface CutoverDeps {
  kc: KcSource
  /** the signed-in person; the audit entries carry it */
  actorId: string
  /** the Keycloak the realm projection writes through (default: the current tenant's) */
  projectionKc?: ProjectionKc
  kernel?: KernelWriteOptions
  log?: (line: string) => void
}

interface ProjectionSummary {
  projected: number
  failed: number
  totpRequired: number
}

export interface CutoverOutcome {
  action: CutoverAction
  result: string
  /** the refusal code when the result is `refused:<code>` */
  code?: string
  runId: string
  report?: BackfillReport
  /** rollback_blocked: the tables whose rows differ from the flip's snapshot */
  tables?: string[]
  /** the rights modes a rollback set back to shadow */
  modesReset?: string[]
  projection?: ProjectionSummary
}

/**
 * Per table: the primary key and the columns the content hash reads. They are NAMED, so a column a later release adds does not change the hash of a
 * flip made before it. Not read: generated columns, and on a grant what the kernel API's sweep moves by date alone, with no act of anybody:
 * `state` (scheduled, active, expired), the profile generated from it, `updated_at`, `updated_by_kind`, `updated_by` and `row_version`.
 * A revocation writes `revoked_at`, `revoked_by_kind`, `revoked_by` and `revoke_reason`, which are read.
 */
const SNAPSHOT_TABLES = [
  ['person', 'person_id', ['person_id', 'customer_id', 'idp_subject', 'display_name', 'email', 'account_state', 'pseudonym', 'invited_at', 'activated_at', 'disabled_at', 'erased_at', 'erasure_trigger_kind', 'erasure_request_ref', 'created_at', 'created_by_kind', 'created_by', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version']],
  ['body', 'body_id', ['body_id', 'customer_id', 'kind_key', 'kind_level', 'name', 'short_name', 'parent_body_id', 'state', 'archived_at', 'created_at', 'created_by_kind', 'created_by', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version']],
  ['org_unit', 'org_unit_id', ['org_unit_id', 'customer_id', 'body_id', 'parent_org_unit_id', 'kind_key', 'kind_level', 'name', 'state', 'archived_at', 'created_at', 'created_by_kind', 'created_by', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version', 'app_unit_id', 'member_role_key']],
  ['seat', 'seat_id', ['seat_id', 'customer_id', 'body_id', 'org_unit_id', 'title', 'seat_kind', 'fill_mode', 'delegating_body_id', 'conferred_role_key', 'holder_cardinality', 'voting', 'state', 'retired_at', 'created_at', 'created_by_kind', 'created_by', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version', 'app_seat_id', 'grace_days']],
  ['membership', 'membership_id', ['membership_id', 'customer_id', 'body_id', 'org_unit_id', 'person_id', 'participation_kind', 'voting', 'body_adopts_beschluesse', 'valid_from', 'valid_until', 'wahlperiode_id', 'end_reason', 'warning_codes', 'source', 'created_at', 'created_by_kind', 'created_by', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version', 'ended_at']],
  ['tenure', 'tenure_id', ['tenure_id', 'customer_id', 'body_id', 'seat_id', 'seat_holder_cardinality', 'person_id', 'wahlperiode_id', 'starts_on', 'planned_end_on', 'ended_on', 'end_reason', 'source', 'mandate_beschluss_ref', 'warning_codes', 'public_released_at', 'created_at', 'created_by_kind', 'created_by', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version', 'ended_at']],
  ['authz_grant', 'grant_id', ['grant_id', 'customer_id', 'body_id', 'subject_person_id', 'grant_kind', 'role_key', 'capability_key', 'resource_kind', 'resource_id', 'valid_from', 'valid_until', 'granter_kind', 'granted_by', 'source', 'mandate_beschluss_ref', 'origin_membership_id', 'origin_tenure_id', 'revoked_at', 'revoked_by_kind', 'revoked_by', 'revoke_reason', 'created_at', 'created_by_kind', 'created_by']],
  ['roster_change', 'change_id', ['change_id', 'customer_id', 'body_id', 'org_unit_id', 'kind', 'person_id', 'membership_id', 'tenure_id', 'before', 'after', 'basis_kind', 'basis_ref', 'basis_note', 'actor_kind', 'actor_id', 'at']],
] as const

const ROLE_COLUMNS = ['role_key', 'customer_id', 'label_de', 'label_en', 'scope_level', 'privileged', 'capability_keys', 'applicable_body_kinds', 'origin', 'state', 'created_at', 'created_by_kind', 'created_by', 'updated_at', 'updated_by_kind', 'updated_by', 'row_version', 'owner_org_unit_id']

export interface TableSnapshot {
  count: number
  hash: string
}

/**
 * The state of the kernel model the flip leaves, per table: the row count AND a hash of the content. Updates do not change counts
 * (a voting flag corrected, a term ended, a grant revoked), so counts alone would let a rollback silently drop them. The customer-defined
 * rows of `role` are included (vendor rows are rewritten by the catalogue sync and are left out).
 */
export async function snapshotIn(tx: PgTransaction): Promise<Record<string, TableSnapshot>> {
  const out: Record<string, TableSnapshot> = {}
  const one = async (name: string, from: string, pk: string, columns: readonly string[]) => {
    const row = columns.map((c) => `t.${c}`).join(', ')
    const rows = (await tx.unsafe(`SELECT count(*)::int AS n, coalesce(md5(string_agg(ROW(${row})::text, '' ORDER BY ${pk})), '') AS h FROM ${from} t`)) as unknown as { n: number; h: string }[]
    out[name] = { count: rows[0]!.n, hash: rows[0]!.h }
  }
  for (const [t, pk, columns] of SNAPSHOT_TABLES) await one(t, `idt.${t}`, pk, columns)
  await one('role', `(SELECT * FROM idt.role WHERE origin = 'customer_defined') `, 'role_key', ROLE_COLUMNS)
  return out
}

export function snapshotDiff(was: Record<string, TableSnapshot>, now: Record<string, TableSnapshot>): string[] {
  return Object.keys({ ...was, ...now }).filter((k) => was[k]?.count !== now[k]?.count || was[k]?.hash !== now[k]?.hash).sort()
}

// ---- the admin holders ----------------------------------------------------------------------------------------------

/** role key -> a digest of the sorted subjects that hold the matching realm role: enough to see a change, without keeping an id. */
type AdminHolders = Record<string, string>

function adminHoldersOf(directory: KcDirectory): AdminHolders {
  return Object.fromEntries(
    ADMIN_REALM_ROLES.map(({ roleKey }) => [roleKey, createHash('sha256').update((directory.holders.get(roleKey) ?? []).map((u) => u.id).sort().join('\n')).digest('hex')]),
  )
}

const sameHolders = (a: AdminHolders, b: AdminHolders): boolean => ADMIN_REALM_ROLES.every(({ roleKey }) => a[roleKey] === b[roleKey])

// ---- the run rows ---------------------------------------------------------------------------------------------------

interface RunRow {
  id: string
  state: 'running' | 'blocked' | 'verified' | 'flipped' | 'rolled_back'
  counts: { snapshot?: Record<string, TableSnapshot>; metrics?: BackfillReport['counts']; adminHolders?: AdminHolders } | null
  report: unknown
  started_by: string | null
  started_at: string
  finished_at: string | null
}

async function latestRun(tx: PgTransaction, state?: RunRow['state']): Promise<RunRow | null> {
  const rows = (await tx`
    SELECT id::text AS id, state, counts, report, started_by, started_at::text AS started_at, finished_at::text AS finished_at
      FROM roster_cutover_run WHERE (${state ?? null}::text IS NULL OR state = ${state ?? null}) ORDER BY started_at DESC, id DESC LIMIT 1`) as unknown as RunRow[]
  return rows[0] ?? null
}

/** The scope of an audit entry: the administration body, and whether it could not be read (then `id` says nothing). */
interface AuditScope {
  id: string
  unread: boolean
}
const scopeOf = (id: string): AuditScope => ({ id, unread: false })

/** The administration body, null while there is none or the kernel model is missing. Any other failure is thrown: it is no answer. */
async function administrationBody(): Promise<string | null> {
  try {
    return await rosterRead({}, (tx) => readAdministrationBodyId(tx))
  } catch (err) {
    if (err instanceof KernelRosterUnavailableError) return null
    throw err
  }
}

/** The same for an audit entry, which is written in any case: a failure to read the body is logged by its code and marked in the entry. */
async function auditScope(): Promise<AuditScope> {
  try {
    return scopeOf((await administrationBody()) ?? NIL_UUID)
  } catch (err) {
    logFailure('the administration body could not be read', err)
    return { id: NIL_UUID, unread: true }
  }
}

async function audit(o: { actorId: string; action: CutoverAction; scope: AuditScope; runId: string; result: string; from?: string | null }, tx?: PgTransaction): Promise<void> {
  const field = o.action === 'force-rollback' ? 'roster.cutover.rollback' : `roster.cutover.${o.action}`
  await writeAuditEntry({ userId: o.actorId, field, oldValue: o.from ?? null, newValue: `${o.scope.id}:${o.runId}:${o.result}${o.scope.unread ? ':scope_unread' : ''}` }, tx)
}

/** Runs one action. What it throws is unexpected (a refusal is an outcome): it is logged and audited as `failed:<code>`, after its transaction is gone, and passed on. */
async function audited(deps: CutoverDeps, action: CutoverAction, fn: (runId: string) => Promise<CutoverOutcome>): Promise<CutoverOutcome> {
  const runId = crypto.randomUUID()
  try {
    return await fn(runId)
  } catch (err) {
    const d = logFailure(`${action} ${runId} failed`, err)
    try {
      await audit({ actorId: deps.actorId, action, scope: await auditScope(), runId, result: `failed:${failureToken(d)}` })
    } catch (unaudited) {
      logFailure(`the failure of ${action} ${runId} could not be audited`, unaudited)
    }
    throw err
  }
}

async function sourceOf(tx: PgTransaction): Promise<'app' | 'kernel'> {
  return getRolloutFresh('roster.source', tx)
}

// ---- status ---------------------------------------------------------------------------------------------------------

export interface CutoverStatus {
  source: 'app' | 'kernel'
  administrationBodyId: string | null
  lastRun: { id: string; state: RunRow['state']; startedAt: string; finishedAt: string | null; counts: BackfillReport['counts'] | null } | null
  modesInDecide: string[]
}

export async function cutoverStatus(): Promise<CutoverStatus> {
  return getDb().begin(async (tx) => {
    const source = await sourceOf(tx as unknown as PgTransaction)
    const run = await latestRun(tx as unknown as PgTransaction)
    const modes = (await tx`SELECT key FROM rollout_flag WHERE key LIKE 'rights.mode.%' AND value = 'decide' ORDER BY key`) as unknown as { key: string }[]
    return {
      source,
      administrationBodyId: await administrationBody(),
      lastRun: run ? { id: run.id, state: run.state, startedAt: run.started_at, finishedAt: run.finished_at, counts: run.counts?.metrics ?? null } : null,
      modesInDecide: modes.map((m) => m.key.slice('rights.mode.'.length)),
    }
  })
}

// ---- preview, run ----------------------------------------------------------------------------------------------------

/** The customer's roster moved to the kernel before the first write of a preview or a run. */
class AlreadyFlipped extends Error {
  constructor() {
    super('the roster of this customer is already in the kernel')
  }
}

function refusedOf(err: unknown): string | null {
  if (err instanceof RosterPreconditionError) return err.code
  if (err instanceof RosterLockError) return 'run_in_progress'
  if (err instanceof AlreadyFlipped) return 'already_flipped'
  return null
}

export function previewCutover(deps: CutoverDeps): Promise<CutoverOutcome> {
  return audited(deps, 'preview', (runId) => preview(deps, runId))
}

async function preview(deps: CutoverDeps, runId: string): Promise<CutoverOutcome> {
  const scope = await auditScope()
  let outcome: CutoverOutcome
  try {
    const source = await sourceOf(getDb() as unknown as PgTransaction)
    if (source === 'kernel') {
      outcome = { action: 'preview', result: 'refused:already_flipped', code: 'already_flipped', runId }
    } else {
      // the shared roster lock and the fresh source: what is reported is the roster of one moment, not one a flip or a run is changing
      const guard = (tx: PgTransaction) =>
        withRosterWriteLock(tx, async (now) => {
          if (now === 'kernel') throw new AlreadyFlipped()
        })
      const report = await runBackfill({ kc: deps.kc, actorId: deps.actorId, dryRun: true, guard, kernel: deps.kernel, log: deps.log })
      outcome = { action: 'preview', result: report.state === 'verified' ? 'ok' : 'blocked', runId, report }
    }
  } catch (err) {
    const code = refusedOf(err)
    if (code === null) throw err
    outcome = { action: 'preview', result: `refused:${code}`, code, runId }
  }
  await audit({ actorId: deps.actorId, action: 'preview', scope, runId, result: outcome.result })
  return outcome
}

export function runCutover(deps: CutoverDeps): Promise<CutoverOutcome> {
  return audited(deps, 'run', (runId) => run(deps, runId))
}

async function run(deps: CutoverDeps, runId: string): Promise<CutoverOutcome> {
  const sql = getDb()
  // the check and the insert are one step for everybody: a second run waits here and then sees the first one's row, a run behind a flip sees the flip
  const notStarted = await sql.begin(async (tx) => {
    const t = tx as unknown as PgTransaction
    return withCutoverLock(t, async () => {
      if ((await sourceOf(t)) === 'kernel') return 'already_flipped'
      try {
        await assertNoCutoverRunning(t)
      } catch (err) {
        if (err instanceof RosterLockError) return 'run_in_progress'
        throw err
      }
      await t`INSERT INTO roster_cutover_run (id, state, started_by) VALUES (${runId}, 'running', ${deps.actorId})`
      return null
    })
  })
  if (notStarted !== null) return finish(deps, 'run', runId, `refused:${notStarted}`)
  let report: BackfillReport | null = null
  let holders: AdminHolders | null = null
  let refused: string | null = null
  let failure: unknown = null
  try {
    // a run taken for dead (its row is stale) does not stop a flip, so the source is read again behind the lock, before the first write
    const guard = async (tx: PgTransaction) => {
      if ((await takeRosterLock(tx)) === 'kernel') throw new AlreadyFlipped()
    }
    const directory = await readDirectory(deps)
    holders = adminHoldersOf(directory)
    report = await runBackfill({ kc: deps.kc, actorId: deps.actorId, directory, guard, kernel: deps.kernel, log: deps.log })
  } catch (err) {
    refused = refusedOf(err)
    if (refused === null) failure = err
  }
  const state = report?.state ?? 'blocked'
  await sql`
    UPDATE roster_cutover_run
       SET state = ${state}, counts = ${sql.json(({ metrics: report?.counts ?? null, ...(state === 'verified' ? { adminHolders: holders } : {}) }) as never)},
           report = ${sql.json((report ? { ...report, adminSubjects: undefined } : { refused, error: failure === null ? null : diagnose(failure) }) as never)}, finished_at = now()
     WHERE id = ${runId}`
  if (failure !== null) throw failure
  const outcome: CutoverOutcome = { action: 'run', result: refused ? `refused:${refused}` : report!.state === 'verified' ? 'ok' : 'blocked', ...(refused ? { code: refused } : {}), runId, ...(report ? { report } : {}) }
  // the backfill is committed: its entry is written before anything that can still fail
  await audit({ actorId: deps.actorId, action: 'run', scope: report ? scopeOf(report.administrationBodyId) : await auditScope(), runId, result: outcome.result })
  // Keycloak is still the truth for the admin roles while the source is `app`: a blocked run (its grants may not equal the realm roles) never projects
  if (report && report.state === 'verified') outcome.projection = await projectAdmins(report, deps)
  return outcome
}

/** One projection; a logout that failed after the removal is made up for at once, because no later call would see that it is owed. */
async function projectOnce(personId: string, deps: CutoverDeps): Promise<ProjectionResult> {
  try {
    return await projectRealmRoles(personId, { kc: deps.projectionKc })
  } catch (err) {
    if (!(err instanceof ProjectionError && err.code === 'sessions_not_ended')) throw err
    return projectRealmRoles(personId, { kc: deps.projectionKc, endSessions: true })
  }
}

/**
 * After the commit: the realm roles of every backfilled admin follow their grants (CONFIGURE_TOTP is added). The cutover itself is done at this point,
 * so NO failure of one person, of whatever kind, leaves this function: it is counted, logged and audited, and the next person is projected.
 */
async function projectAdmins(report: BackfillReport, deps: CutoverDeps): Promise<ProjectionSummary> {
  const summary: ProjectionSummary = { projected: 0, failed: 0, totpRequired: 0 }
  for (const subject of report.adminSubjects) {
    let personId: string | null = null
    try {
      personId = await personIdOf(subject)
      if (personId === null) continue
      const r = await projectOnce(personId, deps)
      summary.projected++
      // The grants were derived from the realm roles a moment ago, so a projection that has to ADD an admin role found Keycloak changed in
      // between (or a role lost since). It is applied (the kernel model is the truth from the flip on) but never silent: audited, role names only.
      const addedAdmin = r.added.filter((n) => ADMIN_REALM_ROLES.some((a) => a.realmRole === n))
      if (addedAdmin.length > 0) await writeAuditEntry({ userId: deps.actorId, field: 'admin.grant', oldValue: null, newValue: `${report.administrationBodyId}:${personId}:projection_added:${addedAdmin.join('+')}` })
      const removedAdmin = r.removed.filter((n) => ADMIN_REALM_ROLES.some((a) => a.realmRole === n))
      if (removedAdmin.length > 0) await writeAuditEntry({ userId: deps.actorId, field: 'admin.revoke', oldValue: null, newValue: `${report.administrationBodyId}:${personId}:projection_removed:${removedAdmin.join('+')}` })
      if (r.totpRequired) summary.totpRequired++
    } catch (err) {
      summary.failed++
      logFailure(`the realm roles of ${personId ?? subject} could not be projected`, err)
      const owed = err instanceof ProjectionError && err.code === 'sessions_not_ended' ? ':sessions_not_ended' : ''
      try {
        await writeAuditEntry({ userId: deps.actorId, field: 'admin.grant', oldValue: null, newValue: `${report.administrationBodyId}:${personId ?? subject}:projection_failed${owed}` })
      } catch (unaudited) {
        logFailure(`the failed projection of ${personId ?? subject} could not be audited`, unaudited)
      }
    }
  }
  return summary
}

// ---- flip -------------------------------------------------------------------------------------------------------------

class FlipStopped extends Error {
  constructor(
    readonly result: 'blocked' | `refused:${string}`,
    readonly report?: BackfillReport,
  ) {
    super(result)
  }
}

export function flipCutover(deps: CutoverDeps): Promise<CutoverOutcome> {
  return audited(deps, 'flip', (runId) => flip(deps, runId))
}

async function flip(deps: CutoverDeps, runId: string): Promise<CutoverOutcome> {
  const sql = getDb()
  // Keycloak first: no lock is held while it is read
  if ((await sourceOf(sql as unknown as PgTransaction)) === 'kernel') return finish(deps, 'flip', runId, 'refused:already_flipped')
  const customerId = deps.kernel?.customerId ?? requireTenant().id
  let flipped: BackfillReport
  try {
    const directory = await readDirectory(deps)
    flipped = await sql.begin(async (raw) => {
      const tx = raw as unknown as PgTransaction
      return withCutoverLock(tx, async () => {
        if ((await sourceOf(tx)) === 'kernel') throw new FlipStopped('refused:already_flipped')
        try {
          await assertNoCutoverRunning(tx)
        } catch (err) {
          if (err instanceof RosterLockError) throw new FlipStopped('refused:run_in_progress')
          throw err
        }
        const lastRun = (await latestRun(tx, 'verified'))?.counts?.adminHolders
        if (lastRun !== undefined && !sameHolders(lastRun, adminHoldersOf(directory))) throw new FlipStopped('refused:admin_roles_changed')
        await tx`SELECT set_config('gremion.customer_id', ${customerId}, true)`
        const report = await runBackfill({ kc: deps.kc, actorId: deps.actorId, tx, directory, log: deps.log })
        if (report.state !== 'verified') throw new FlipStopped('blocked', report)
        // after the flip nobody could pass the write authorizer without a council admin
        const admin = (await tx`SELECT idt.other_live_council_admin(NULL, NULL) AS ok`) as unknown as { ok: boolean }[]
        if (!admin[0]?.ok) throw new FlipStopped('refused:no_council_admin', report)
        const snapshot = await snapshotIn(tx)
        await setRollout('roster.source', 'kernel', deps.actorId, tx)
        await tx`
          INSERT INTO roster_cutover_run (id, state, counts, report, started_by, finished_at)
          VALUES (${runId}, 'flipped', ${sql.json(({ metrics: report.counts, snapshot }) as never)}, ${sql.json(({ ...report, adminSubjects: undefined }) as never)}, ${deps.actorId}, now())`
        await audit({ actorId: deps.actorId, action: 'flip', scope: scopeOf(report.administrationBodyId), runId, result: 'ok', from: 'app' }, tx)
        return report
      })
    })
  } catch (thrown) {
    const err = thrown instanceof RosterPreconditionError ? new FlipStopped(`refused:${thrown.code}`) : thrown
    if (!(err instanceof FlipStopped)) {
      // an unexpected failure leaves its diagnostics in a run row of its own; a database that does not take it changes nothing about the failure
      await sql`
        INSERT INTO roster_cutover_run (id, state, report, started_by, finished_at)
        VALUES (${runId}, 'blocked', ${sql.json(({ error: diagnose(err) }) as never)}, ${deps.actorId}, now())`.catch((e: unknown) => logFailure(`the failed flip ${runId} could not be recorded`, e))
      throw err
    }
    // the transaction is gone and with it everything it wrote: the flag is as it was. The refusal is recorded on its own.
    await sql`
      INSERT INTO roster_cutover_run (id, state, counts, report, started_by, finished_at)
      VALUES (${runId}, 'blocked', ${sql.json(({ metrics: err.report?.counts ?? null }) as never)}, ${sql.json((err.report ? { ...err.report, adminSubjects: undefined } : { refused: err.result }) as never)}, ${deps.actorId}, now())`
    const outcome = await finish(deps, 'flip', runId, err.result)
    if (err.report) outcome.report = err.report
    return outcome
  }
  // committed (the entry is part of that transaction): what follows can no longer turn the flip into a failure
  return { action: 'flip', result: 'ok', runId, report: flipped, projection: await projectAdmins(flipped, deps) }
}

async function finish(deps: CutoverDeps, action: CutoverAction, runId: string, result: string, extra: Partial<CutoverOutcome> = {}): Promise<CutoverOutcome> {
  await audit({ actorId: deps.actorId, action, scope: await auditScope(), runId, result })
  const code = result.startsWith('refused:') ? result.slice('refused:'.length) : undefined
  return { action, result, ...(code ? { code } : {}), runId, ...extra }
}

// ---- rollback ----------------------------------------------------------------------------------------------------------

/** Every module in rights mode `decide` goes back to `shadow`, audited per module, in the caller's transaction. */
async function resetDecideModes(tx: PgTransaction, actorId: string, scope: string): Promise<string[]> {
  const modes = (await tx`SELECT key FROM rollout_flag WHERE key LIKE 'rights.mode.%' AND value = 'decide' ORDER BY key`) as unknown as { key: string }[]
  const reset: string[] = []
  for (const { key } of modes) {
    const module = key.slice('rights.mode.'.length)
    await setRollout(key as `rights.mode.${string}`, 'shadow', actorId, tx)
    await writeAuditEntry({ userId: actorId, field: 'rights.mode.set', oldValue: 'decide', newValue: `${scope}:${module}:shadow` }, tx)
    reset.push(module)
  }
  return reset
}

export async function rollbackCutover(deps: CutoverDeps, opts: { force?: boolean; confirm?: string } = {}): Promise<CutoverOutcome> {
  const force = opts.force === true
  const action: CutoverAction = force ? 'force-rollback' : 'rollback'
  if (force && opts.confirm !== 'restored') throw new RangeError("force-rollback needs confirm: 'restored'")
  return audited(deps, action, (runId) => rollback(deps, action, runId))
}

async function rollback(deps: CutoverDeps, action: CutoverAction, runId: string): Promise<CutoverOutcome> {
  const force = action === 'force-rollback'
  const sql = getDb()
  const scope = await auditScope()
  const outcome = await sql.begin(async (raw): Promise<CutoverOutcome> => {
    const tx = raw as unknown as PgTransaction
    return withCutoverLock(tx, async () => {
      const source = await sourceOf(tx)
      if (!force && source !== 'kernel') return { action, result: 'refused:not_flipped', code: 'not_flipped', runId }
      let tables: string[] | undefined
      if (!force) {
        const flipped = await latestRun(tx, 'flipped')
        const was = flipped?.counts?.snapshot
        if (!flipped || !was) return { action, result: 'refused:no_snapshot', code: 'no_snapshot', runId }
        await tx`SELECT set_config('gremion.customer_id', ${deps.kernel?.customerId ?? requireTenant().id}, true)`
        tables = snapshotDiff(was, await snapshotIn(tx))
        if (tables.length > 0) return { action, result: 'refused:rollback_blocked', code: 'rollback_blocked', runId, tables }
      }
      await setRosterWriter(tx, 'rollback')
      const modesReset = await resetDecideModes(tx, deps.actorId, scope.id)
      await setRollout('roster.source', 'app', deps.actorId, tx)
      if (!force) await tx`UPDATE roster_cutover_run SET state = 'rolled_back', finished_at = now() WHERE state = 'flipped'`
      await tx`
        INSERT INTO roster_cutover_run (id, state, report, started_by, finished_at)
        VALUES (${runId}, 'rolled_back', ${sql.json(({ forced: force, modesReset }) as never)}, ${deps.actorId}, now())`
      const result = force ? 'forced' : 'ok'
      await audit({ actorId: deps.actorId, action, scope, runId, result, from: 'kernel' }, tx)
      return { action, result, runId, modesReset }
    })
  })
  if (outcome.result.startsWith('refused:')) await audit({ actorId: deps.actorId, action, scope, runId, result: outcome.result })
  return outcome
}

