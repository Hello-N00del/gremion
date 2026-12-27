// src/lib/server/governance/provisioning/orchestrator.ts
import { getDb } from '../../db'
import { readConfig } from '../../config'
import { effectiveModulesForCurrentTenant, enqueueModulesForCurrentTenant } from '../../module-gate'
import { getKeycloakAdminClientForCurrentTenant } from '../../keycloak-admin'
import { buildModuleProvisioningSubsystems } from '$lib/server/modules/runtime-registry'
import {
  getOrgUnit, updateOrgUnit, listOrgUnitMembers,
  addOrgUnitMember, removeOrgUnitMember, setSubsystemWanted, isMemberOf
} from '../org-units-db'
import type { AddOrgUnitMemberData, MembershipType, OrgUnit, UpdateOrgUnitPatch } from '../org-units-db'
import {
  ensureResourceRow, enqueueResources, getResource, getResources, detachResource,
  markResourceOk, markResourceOkIfUnchanged, getResourceMark, markResourceFailed, recordResourceExternalId, requestResync,
  claimResourceExternalId,
  postponeResource, deferResource, keepResourceDue, otherUnitResources, resourceHeldByAnotherUnit
} from './ledger'
import type { ProvisioningResource } from './ledger'
import { enqueueMemberRemoveOps } from './member-ops'
import { activateRemoveOps, dropRemoveOps, enqueueDormantRemoveOps, isProvenRefusal } from './member-remove-guard'
import { getRollout } from '../../rollout'
import { setRosterWriter, takeRosterLock, withRosterWriteLock } from '../../roster/cutover-lock'
import { errorToken } from '../../roster/error-token'
import { reportRosterWarning } from '../../roster/write-fence'
import { personIdOf } from '../../roster/ids'
import { ProjectionError, projectRealmRoles, type ProjectionDeps } from '../../roster/realm-projection'
import { kernelAllOrgUnitIdsForUser } from '../../roster/read'
import { kernelWrite, systemWriter } from '../../roster/system-writer'
import type { PgTransaction } from '../../db/tx'
import { withUnitLock } from './mutex'
import { createKeycloakSubsystem } from './subsystems/keycloak'
import { isNotFound } from './not-found'
import { isUsable, UNFINISHED_MARK } from './resource-state'
import { folderPeople, placementOf } from './placed'
import type { Adapters, ProvisionContext, ProvisioningReport, SubsystemResult, Subsystem } from './types'

const OPTIONAL: Subsystem[] = ['matrix', 'nextcloud']

/** Leads the `last_error` of a resource whose `ensureResource` failed: it may be there in part only. Every other failure is written on a resource
 *  that was usable. */
const ENSURE_MARK = 'ensure: '

/** The failure text of a row for which the adapter returned a resource that another unit's row holds. */
const HELD_ELSEWHERE = 'the resource found belongs to another unit'

/** Feature module that owns each optional subsystem. */
const SUBSYSTEM_MODULE: Record<'matrix' | 'nextcloud', string> = {
  matrix: 'messages',
  nextcloud: 'files',
}

/** The current tenant's module toggle map, or undefined when it cannot be read
 *  (no tenant scope): undefined means "do not filter" (the pre-F7 behaviour). */
function currentModules(): Record<string, boolean> | undefined {
  try {
    return readConfig().modules
  } catch {
    return undefined
  }
}

/** Keycloak always; matrix/nextcloud per wants_* flags AND only when the owning
 *  feature module (messages / files) is enabled for the tenant (F7: a disabled
 *  module's subsystem is skipped, never enqueued, never reported failed). Single
 *  source for the inline provision loop AND the create-side atomic enqueue. */
export function wantedSubsystems(
  unit: Pick<OrgUnit, 'wants_matrix_room' | 'wants_nextcloud_folder'>,
  modules: Record<string, boolean> | undefined = currentModules(),
): Subsystem[] {
  const on = (sub: 'matrix' | 'nextcloud') => !modules || !!modules[SUBSYSTEM_MODULE[sub]]
  const subs: Subsystem[] = ['keycloak']
  if (unit.wants_matrix_room && on('matrix')) subs.push('matrix')
  if (unit.wants_nextcloud_folder && on('nextcloud')) subs.push('nextcloud')
  return subs
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The time an adapter's failure asks to wait, where the other system named one (a 429); else null. */
function askedWaitMs(err: unknown): number | null {
  const ms = (err as { retryAfterMs?: unknown } | null)?.retryAfterMs
  return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : null
}

/** Build the real adapter registry from the app's service clients. */
export function defaultAdapters(): Adapters {
  // P2.1b T4: defaultAdapters() runs from the out-of-request provisioning
  // worker, whose tick IS wrapped in an explicit per-tenant scope by
  // worker-fleet.ts (forEachActiveTenant → runWithTenant) — so the fail-closed
  // KC admin lookup below resolves the ticking tenant's context.
  // (Request-scoped seed callers already have ALS from the resolution seam.)
  const kc = getKeycloakAdminClientForCurrentTenant()
  // Session-A inversion A1: the keycloak subsystem is the kernel/core
  // provisioning backbone (always present) and stays a direct construction. The
  // matrix + nextcloud subsystems are MODULE-owned — the messages/files modules
  // registered their factories via the runtime-registry, so the orchestrator
  // builds them through that seam instead of importing the modules' client and
  // subsystem code. The generated server-init barrel (imported by hooks.server.ts
  // at boot) runs those registrations.
  return {
    keycloak: createKeycloakSubsystem(kc),
    ...buildModuleProvisioningSubsystems(kc),
  } as Adapters
}

function buildReport(orgUnitId: string, results: SubsystemResult[]): ProvisioningReport {
  const kc = results.find((r) => r.subsystem === 'keycloak')
  const overall: ProvisioningReport['overall'] = kc?.status === 'failed'
    ? 'failed'
    : results.some((r) => r.status === 'failed') ? 'degraded' : 'ok'
  return { orgUnitId, overall, subsystems: results }
}

/** Reconcile one subsystem's resource. Records the outcome in the ledger. */
async function ensureOne(
  unitId: string, subsystem: Subsystem, adapters: Adapters, ctx: ProvisionContext
): Promise<SubsystemResult> {
  await ensureResourceRow(unitId, subsystem)
  const existing = await getResource(unitId, subsystem)
  if (existing?.status === 'ok' && existing.external_id) {
    return { subsystem, status: 'ok', willRetry: false }
  }
  // The row's mark BEFORE the unit is read: a change that re-marks the row while the adapter works (a second rename
  // committing its name and its mark together) is then either already in the unit read below or leaves the mark
  // different at the end.
  const mark = await getResourceMark(unitId, subsystem)
  const unit = (await getOrgUnit(unitId))!
  // The adapter may record what it has made so far (see ProvisionContext.recordExternalId); the
  // recorder is bound to this unit and subsystem, the shared ctx is not changed.
  const claim = (externalId: string) => claimResourceExternalId(unitId, subsystem, externalId)
  const unitCtx: ProvisionContext = {
    ...ctx,
    recordExternalId: (externalId) => recordResourceExternalId(unitId, subsystem, externalId),
    claimExternalId: claim
  }
  try {
    const { externalId, unfinished } = await adapters[subsystem].ensureResource(
      unit, unitCtx, existing?.external_id ?? null
    )
    // An id the row did not hold yet is taken only while no other unit's row has it. One it holds already is left.
    if (externalId !== existing?.external_id && !(await claim(externalId))) throw new Error(HELD_ELSEWHERE)
    if (unfinished !== undefined) {
      // The resource is there and usable; one step was not carried out. The pass goes on (the members of the unit
      // are still reconciled below), and the row is left due: its id kept, marked failed so the retry backs off.
      console.error(`[provisioning] unit ${unitId}: ${subsystem}: ${unfinished}; the pass goes on and the step is retried`)
      await recordResourceExternalId(unitId, subsystem, externalId)
      await markResourceFailed(unitId, subsystem, UNFINISHED_MARK + unfinished)
      return { subsystem, status: 'ok', error: unfinished, willRetry: true }
    }
    if (mark === null) {
      await markResourceOk(unitId, subsystem, externalId)
    } else if (!(await markResourceOkIfUnchanged(unitId, subsystem, externalId, mark))) {
      // The row was re-marked while the adapter worked (a rename that committed after this pass read the unit).
      // What the adapter did may not cover it: the row stays due with the id the adapter returned, and the next
      // pass (the rename's own, or the worker's) runs again against the current unit.
      await recordResourceExternalId(unitId, subsystem, externalId)
      return { subsystem, status: 'ok', willRetry: true }
    }
    return { subsystem, status: 'ok', willRetry: false }
  } catch (err) {
    const msg = errMsg(err)
    const waitMs = askedWaitMs(err)
    if (waitMs !== null) {
      // not a failed attempt: the row waits for the time asked for
      console.warn(`[provisioning] unit ${unitId}: ${subsystem}: asked to try again in ${waitMs} ms`)
      await deferResource(unitId, subsystem, waitMs)
    } else {
      // Led by its step, like every other failure text of the ledger: raw upstream text could otherwise begin with
      // UNFINISHED_MARK and be read as a usable-but-unfinished row. The report keeps the plain text.
      await markResourceFailed(unitId, subsystem, `${ENSURE_MARK}${msg}`)
    }
    return { subsystem, status: 'failed', error: msg, willRetry: true }
  }
}

/**
 * Idempotent reconcile of one org-unit across all desired subsystems.
 * Keycloak first (it is the backbone and the parent dependency); Matrix and
 * Nextcloud independently. Every failure is recorded in the ledger AND returned.
 * Wrapped by the per-unit mutex so concurrent callers serialize.
 */
export async function provisionOrgUnit(
  unitId: string, adapters: Adapters = defaultAdapters()
): Promise<ProvisioningReport> {
  return withUnitLock(unitId, () => provisionOrgUnitLocked(unitId, adapters))
}

async function provisionOrgUnitLocked(
  unitId: string, adapters: Adapters
): Promise<ProvisioningReport> {
  const unit = await getOrgUnit(unitId)
  if (!unit) throw new Error(`org_unit not found: ${unitId}`)

  // Resolve the parent's Keycloak group id for subgroup creation.
  let parentKeycloakGroupId: string | null = null
  if (unit.parent_id) {
    const parentKc = await getResource(unit.parent_id, 'keycloak')
    parentKeycloakGroupId = parentKc?.status === 'ok' ? parentKc.external_id : null
  }
  const ctx: ProvisionContext = { parentKeycloakGroupId, unitPeople: () => folderPeople(unitId) }

  // The shared Matrix and Nextcloud are used only for a module that is served to the customer: level 2 narrowed
  // by level 1 (module-gate.ts). Read once per pass; undefined (no tenant scope) leaves the list unfiltered.
  // `memo` shares the one level-1 read between the two views below.
  const memo = {}
  const modules = await effectiveModulesForCurrentTenant(memo)
  // What level 2 alone asks for, narrowed by level 1 only where level 1 answered. A subsystem that level 2 wants
  // but the strict view above drops can only have been dropped because level 1 could not be read: it is DEFERRED
  // (its row stays due, the next pass retries), never treated as off.
  const requested = await enqueueModulesForCurrentTenant(memo)
  const results: SubsystemResult[] = []
  results.push(await ensureOne(unitId, 'keycloak', adapters, ctx))

  for (const sub of OPTIONAL) {
    const wanted = wantedSubsystems(unit, modules).includes(sub)
    if (!wanted && wantedSubsystems(unit, requested).includes(sub)) {
      results.push({ subsystem: sub, status: 'skipped', willRetry: true })
      continue
    }
    if (wanted && !adapters[sub]) {
      // Module ENABLED and wanted but no adapter registered: still skipped, but
      // never silently (a misconfigured deployment would otherwise look fine).
      console.warn(`[provisioning] ${sub} is wanted for ${unitId} but has no adapter; skipped`)
    }
    // Off (level 1 or level 2 says so): a row left over from before must not keep the unit due every minute.
    if (!wanted) await postponeResource(unitId, sub)
    if (!wanted || !adapters[sub]) {
      results.push({ subsystem: sub, status: 'skipped', willRetry: false })
      continue
    }
    results.push(await ensureOne(unitId, sub, adapters, ctx))
  }

  // Member fan-out for every resource that is now ok.
  const memberIds = (await listOrgUnitMembers(unitId)).map((m) => m.user_keycloak_id)
  for (const r of results) {
    if (r.status !== 'ok') continue
    const res = await getResource(unitId, r.subsystem)
    if (!res?.external_id) continue
    try {
      // the folder also takes those who start later (placed.ts folderPeople); group and chat room take the live members
      const ids = r.subsystem === 'nextcloud' ? (await folderPeople(unitId)).add : memberIds
      await adapters[r.subsystem].reconcileMembers(res.external_id, ids)
    } catch (err) {
      const msg = errMsg(err)
      await markResourceFailed(unitId, r.subsystem, `member sync: ${msg}`)
      r.status = 'failed'
      r.error = msg
      r.willRetry = true
    }
  }

  return buildReport(unitId, results)
}

/** The subsystems that name their external resource after the unit and so have to follow a rename. */
const FOLLOWS_UNIT_NAME: readonly Subsystem[] = ['nextcloud']

/**
 * After a move, the unit's sign-in group goes under the new parent's group, so the group tree stays the unit tree. Only the group moves, and no
 * ledger row is marked: a row that is not ok keeps single members out of the group and holds back the groups of
 * the units below. A unit without a group yet gets it under the new parent from the normal pass. A group that another unit's row holds too, or that
 * is the platform's own, stays where it is, and so does one that cannot be read. A move that is not carried out never fails the saved change and is
 * not tried again: it is logged and said in the answer.
 */
async function moveLoginGroup(unitId: string, parentId: string, adapters: Adapters | undefined): Promise<void> {
  const notMoved = (reason: string) => {
    console.error(`[provisioning] unit ${unitId}: its sign-in group was not moved under the group of its new parent (code group_move_failed, ${reason})`)
    reportRosterWarning({ code: 'group_move_failed', detail: reason })
  }
  try {
    await withUnitLock(unitId, async () => {
      const own = await getResource(unitId, 'keycloak')
      if (!own?.external_id) return
      const parent = await getResource(parentId, 'keycloak')
      if (!parent?.external_id) return notMoved('parent_without_group')
      if (await resourceHeldByAnotherUnit(unitId, 'keycloak', own.external_id)) return notMoved('held_by_another_unit')
      const moved = await (adapters ?? defaultAdapters()).keycloak.moveResource?.(own.external_id, parent.external_id)
      if (moved?.kept) notMoved(moved.kept)
    })
  } catch (err) {
    notMoved(errorToken(err))
  }
}

/**
 * Update a unit and, when its NAME changed, carry the new name to the external resources that bear it. When its PARENT changed, the sign-in group
 * follows where it is the unit's alone (moveLoginGroup).
 *
 * A resource the ledger holds as 'ok' is never asked again (ensureOne returns early), so a rename that only
 * wrote org_units would never reach the Nextcloud folder. The name and the ledger mark commit in ONE
 * transaction: the Nextcloud row goes back to 'pending' keeping its external id, and the unit is due. The
 * adapter then reconciles the folder it finds BY THAT ID against the new name. The provisioning pass runs
 * right after the commit, so the rename shows at once; when it fails the row is 'failed' with its id kept and
 * the worker retries it with backoff. The saved name is never rolled back over a refused rename.
 *
 * While the row is not 'ok', fanOut skips direct member adds for that subsystem; reconcileMembers in the next
 * pass catches them up.
 */
export async function updateOrgUnitProvisioned(
  unitId: string, patch: UpdateOrgUnitPatch, adapters?: Adapters
): Promise<OrgUnit | null> {
  // Read before the transaction opens (a level-1 read is a platform round trip); only a rename needs it. The row is
  // marked due by what level 2 asks for where level 1 cannot be read: the pass below (or the worker) decides, and
  // makes nothing in the shared service until level 1 can be read, so the new name is carried on later, not lost.
  const modules = patch.name !== undefined ? await enqueueModulesForCurrentTenant() : undefined
  // THE MIRROR WRITER (user management, U11). Once the roster lives in the kernel model, the name and the parent of
  // the anchor row are a mirror of the kernel unit: the committee PATCH route calls the kernel first (U10b) and this
  // function writes the anchor and the provisioning event after it. It NEVER writes idt and never calls the kernel.
  // A patch that names a mirror column takes the shared roster lock, so a flip or rollback is ordered against it, and reads
  // the source fresh behind it (never the cache). In kernel mode the transaction is the 'structure' writer, the one the
  // freeze trigger lets change those columns. In app mode nothing else changes: the write is today's, and (unlike the
  // legacy roster writers of the port, U10a) a running cutover does not refuse it.
  // A patch without name and parentId (description, visibility, child term) is no roster write: no lock, no setting.
  const touchesMirror = patch.name !== undefined || patch.parentId !== undefined
  const { unit, renamed, movedTo } = await getDb().begin(async (tx) => {
    const write = async () => {
      const before = touchesMirror ? await getOrgUnit(tx, unitId) : null
      const updated = await updateOrgUnit(tx, unitId, patch)
      const renamed = updated !== null && before !== null && before.name !== updated.name
      if (renamed) {
        await requestResync(tx, unitId, wantedSubsystems(updated, modules).filter((s) => FOLLOWS_UNIT_NAME.includes(s)))
      }
      const movedTo = updated !== null && before !== null && before.parent_id !== updated.parent_id ? updated.parent_id : null
      return { unit: updated, renamed, movedTo }
    }
    if (!touchesMirror) return write()
    if ((await takeRosterLock(tx)) === 'kernel') await setRosterWriter(tx, 'structure')
    return write()
  })
  // before the pass of a new name, which makes a missing group under the new parent by itself
  if (movedTo !== null) await moveLoginGroup(unitId, movedTo, adapters)
  if (renamed) {
    try {
      await provisionOrgUnit(unitId, adapters ?? defaultAdapters())
    } catch (err) {
      // the name is saved and the ledger row is due: the worker carries it on
      console.error(`[provisioning] the rename of ${unitId} was saved, but the provisioning pass failed:`, err)
    }
  }
  return unit
}

/** FLOW-MSG-001 (TASK-009 lane B): turn on one optional subsystem and provision it
 *  inline, through the same ledger + lock path the worker uses — a double attach
 *  cannot double-create the external resource by construction (ensureResource is
 *  only ever called from provisionOrgUnitLocked, which is unit-locked and checks
 *  the ledger's 'ok' row first). The flag flip and the enqueue co-commit in one tx
 *  so a crash between them cannot leave `wants_*` true with no ledger row (or vice
 *  versa) — worst case a duplicate INSERT ... ON CONFLICT DO NOTHING no-ops. */
export async function attachSubsystem(
  unitId: string, subsystem: 'matrix' | 'nextcloud', adapters: Adapters = defaultAdapters()
): Promise<ProvisioningReport> {
  await getDb().begin(async (tx) => {
    await setSubsystemWanted(tx, unitId, subsystem, true)
    await enqueueResources(tx, unitId, [subsystem])
  })
  return provisionOrgUnit(unitId, adapters)
}

/** FLOW-MSG-001 (TASK-009 lane B): the inverse of attachSubsystem — detach a
 *  subsystem from the ledger so the worker stops driving it (listDueOrgUnitIds,
 *  fanOut and removeUserEverywhere all key off the ledger row, so removing it is
 *  sufficient; no separate "ignore this subsystem" flag is needed anywhere else).
 *
 *  Order is deliberate: `teardown` (the caller's Matrix-side work — see
 *  room-admin.ts's archive/delete) runs FIRST, under the unit lock so it cannot
 *  race a concurrent provision/reconcile of the same unit; the DB detach runs
 *  only after teardown succeeds. If teardown throws, the ledger row and the
 *  `wants_*` flag are left untouched and the error propagates — the caller (or
 *  the worker's own backoff) can retry teardown against a still-consistent
 *  ledger. Returns the external_id that was released (or null if there was
 *  none), for the caller's own bookkeeping (e.g. an audit entry). */
export async function releaseSubsystem(
  unitId: string,
  subsystem: 'matrix' | 'nextcloud',
  teardown: (externalId: string | null) => Promise<void>
): Promise<string | null> {
  return withUnitLock(unitId, async () => {
    const before = await getResource(unitId, subsystem)
    const externalId = before?.external_id ?? null
    await teardown(externalId)
    await getDb().begin(async (tx) => {
      await setSubsystemWanted(tx, unitId, subsystem, false)
      await detachResource(tx, unitId, subsystem)
    })
    return externalId
  })
}

/** Children first; Keycloak is the parent identity (Matrix/NC group-membership
 *  semantics hang off it), so it must be removed LAST. */
const TEARDOWN_ORDER: Subsystem[] = ['nextcloud', 'matrix', 'keycloak']

/**
 * Asked before a unit's resource is deleted. Where another unit's row holds it too, this answers true and the caller
 * deletes nothing: this unit's people are taken out of it, except,
 * where the other row names the very same id, those whom that unit places (placed.ts: a member, an office holder, a person
 * who starts later). Where only the key is the same (one
 * folder, a group per unit), all of them leave this unit's own group. `ended`: people of the unit that its member
 * list no longer names. `tx`: the caller's transaction. False: no other unit holds it. Takes no unit lock.
 * Two limits, only for a resource two units hold: a person whom this unit placed through an office alone is taken out only when
 * the caller names them in `ended`; and for a person left in through an office of the other unit no removal is queued there.
 */
export async function keepSharedResource(
  unitId: string, subsystem: Subsystem, externalId: string,
  opts: { adapters?: Adapters; tx?: PgTransaction; ended?: readonly string[] } = {}
): Promise<boolean> {
  const adapter = (opts.adapters ?? defaultAdapters())[subsystem]
  const key = (id: string) => adapter.resourceKey?.(id) ?? id
  const shared = (await otherUnitResources(unitId, subsystem, opts.tx)).filter((r) => key(r.external_id) === key(externalId))
  if (shared.length === 0) return false
  const stay = new Set<string>()
  const sameId = shared.filter((row) => row.external_id === externalId)
  for (const r of sameId) {
    for (const m of await listOrgUnitMembers(r.org_unit_id)) stay.add(m.user_keycloak_id)
  }
  const placedThere = async (userId: string): Promise<boolean> => {
    for (const r of sameId) if ((await placementOf(r.org_unit_id, userId)) !== null) return true
    return false
  }
  const own = (await listOrgUnitMembers(unitId)).map((m) => m.user_keycloak_id)
  // every read before the first removal: a read that fails takes nobody out
  const leaving: string[] = []
  for (const userId of new Set([...own, ...(opts.ended ?? [])])) {
    if (!stay.has(userId) && !(await placedThere(userId))) leaving.push(userId)
  }
  for (const userId of leaving) {
    try {
      await adapter.removeMember(externalId, userId)
    } catch (err) {
      // a person whose account is gone is out already, as for the worker
      if (!isNotFound(err)) throw err
    }
  }
  console.warn(`[provisioning] unit ${unitId}: ${subsystem}: not deleted, held by another unit too (${shared.map((r) => r.org_unit_id).join(', ')})`)
  return true
}

/** Tear down every provisioned resource for an org-unit; one that another unit holds too is kept (keepSharedResource,
 *  which `opts` is handed to). `held`: the ledger rows, when the caller has read them on its own transaction
 *  (it holds a pool connection, or has deleted the unit row on it); else they are read here. */
export async function deprovisionOrgUnit(
  unitId: string, adapters: Adapters = defaultAdapters(), held?: readonly ProvisioningResource[],
  opts: { tx?: PgTransaction; ended?: readonly string[] } = {}
): Promise<ProvisioningReport> {
  const resources = held ?? await getResources(unitId)
  const bySubsystem = new Map(resources.map((r) => [r.subsystem, r]))
  const results: SubsystemResult[] = []
  for (const subsystem of TEARDOWN_ORDER) {
    const r = bySubsystem.get(subsystem)
    if (!r) continue
    if (!r.external_id) {
      results.push({ subsystem: r.subsystem, status: 'ok', willRetry: false })
      continue
    }
    try {
      if (await keepSharedResource(unitId, r.subsystem, r.external_id, { ...opts, adapters })) {
        results.push({ subsystem: r.subsystem, status: 'ok', willRetry: false, kept: true })
        continue
      }
      const removed = await adapters[r.subsystem].removeResource(r.external_id)
      results.push({ subsystem: r.subsystem, status: 'ok', willRetry: false, ...(removed?.kept ? { kept: true } : {}) })
    } catch (err) {
      results.push({ subsystem: r.subsystem, status: 'failed', error: errMsg(err), willRetry: false })
    }
  }
  return buildReport(unitId, results)
}

/**
 * Leaves a resource that is not finished in the worker's queue (its pass adds every member of the unit), marking it failed with `reason` first where
 * one is given. False: nothing could be recorded, so nothing repeats by itself.
 */
async function recordRepeat(unitId: string, subsystem: Subsystem, reason?: string): Promise<boolean> {
  try {
    if (reason !== undefined) await markResourceFailed(unitId, subsystem, reason)
    return await keepResourceDue(unitId, subsystem)
  } catch (err) {
    console.error(`[provisioning] unit ${unitId}: ${subsystem}: a repeat could not be recorded (code repeat_not_recorded, ${errorToken(err)})`)
    return false
  }
}

/** The subsystems the unit asks for, as far as that can be told (a level-1 answer that is missing drops nothing); null: it cannot be told. */
async function askedSubsystems(unitId: string): Promise<readonly Subsystem[] | null> {
  try {
    const unit = await getOrgUnit(unitId)
    return unit ? wantedSubsystems(unit, await enqueueModulesForCurrentTenant()) : null
  } catch (err) {
    console.error(`[provisioning] unit ${unitId}: what it asks for could not be read (code unit_unreadable, ${errorToken(err)})`)
    return null
  }
}

/**
 * Apply one membership operation across every ok resource of an org-unit. `placed`: the add of a placement the caller has made itself
 * (addPlacedMember), whose report also names the failed resources: see there.
 */
async function fanOut(
  unitId: string, userId: string, op: 'add' | 'remove', adapters: Adapters, placed = false
): Promise<SubsystemResult[]> {
  // Hoist the infra read out of the loop expression so a DB blip cannot escape the
  // function entirely.  On failure the persisted intent (membership row / member-op)
  // keeps the unit due → the worker re-drives reconcileMembers and converges.
  let resources: readonly ProvisioningResource[] = []
  try {
    resources = await getResources(unitId)
  } catch (err) {
    console.error(`[provisioning] fanOut: failed to read resources for ${unitId}:`, err)
    // Best-effort: mark the unit's keycloak resource failed so it becomes due and the
    // worker re-drives reconcileMembers. Swallowed — the return [] below is the contract.
    const reason = `fanOut: resource read failed: ${String(err)}`
    // a placement is told: the identity row is the one queued, and the worker's pass for it adds the members of every system
    if (placed) return [{ subsystem: 'keycloak', status: 'failed', willRetry: await recordRepeat(unitId, 'keycloak', reason) }]
    try { await markResourceFailed(unitId, 'keycloak', reason) } catch { /* best-effort: leaves the unit due */ }
    return [] // a read failure must not escape: the persisted intent (membership row / member-op)
              // stays, and the unit's non-ok resource keeps it due → worker re-drives.
  }
  const results: SubsystemResult[] = []
  let asked: readonly Subsystem[] | null | undefined
  for (const r of resources) {
    // an ok resource, or one that is only unfinished (a refused folder rename): the resource is there and usable
    const usable = isUsable(r)
    const behind = placed && r.status === 'failed' && !usable
    if (behind) {
      if (asked === undefined) asked = await askedSubsystems(unitId)
      if (asked !== null && !asked.includes(r.subsystem)) continue // switched off: nothing is owed
    }
    if (!r.external_id || !(usable || (behind && !(r.last_error ?? '').startsWith(ENSURE_MARK)))) {
      if (behind) results.push({ subsystem: r.subsystem, status: 'failed', willRetry: await recordRepeat(unitId, r.subsystem) })
      continue
    }
    try {
      if (op === 'add') await adapters[r.subsystem].addMember(r.external_id, userId)
      else await adapters[r.subsystem].removeMember(r.external_id, userId)
      // a failed resource stays to be finished by the worker, although this member is in it now
      if (behind) results.push({ subsystem: r.subsystem, status: 'failed', willRetry: await recordRepeat(unitId, r.subsystem) })
      else results.push({ subsystem: r.subsystem, status: 'ok', willRetry: false })
    } catch (err) {
      const msg = errMsg(err)
      const reason = `member ${op}: ${msg}`
      let willRetry = true
      if (placed) willRetry = await recordRepeat(unitId, r.subsystem, reason)
      else await markResourceFailed(unitId, r.subsystem, reason)
      results.push({ subsystem: r.subsystem, status: 'failed', error: msg, willRetry })
    }
  }
  return results
}

/**
 * Add a member to an org-unit and fan the change out to all subsystems. `opts` (kernel mode needs the vote on purpose, a vote given to an existing
 * member names its basis) go last so the callers that exist (the seed, the import) keep their signature: nothing given = today's call.
 */
export async function addMember(
  unitId: string, userId: string, membershipType: MembershipType,
  termStart: string | null, termEnd: string | null,
  adapters: Adapters = defaultAdapters(),
  opts: Pick<AddOrgUnitMemberData, 'voting' | 'basis' | 'requireExplicit'> = {}
): Promise<ProvisioningReport> {
  await addOrgUnitMember({
    orgUnitId: unitId, userKeycloakId: userId, membershipType, termStart, termEnd,
    ...(opts.voting !== undefined ? { voting: opts.voting } : {}),
    ...(opts.basis ? { basis: opts.basis } : {}),
    ...(opts.requireExplicit ? { requireExplicit: true } : {})
  })
  return buildReport(unitId, await fanOut(unitId, userId, 'add', adapters))
}

/**
 * The external side of a placement the caller has made in the roster itself (the invitation, with its own standing and basis): the fan-out
 * `addMember` runs after its write; a repeat does no harm. A subsystem the ledger holds as failed is `failed` in this report, as is a ledger that
 * cannot be read, and the add is tried where the resource is there in full. `willRetry` says whether the row is in the worker's queue, whose pass
 * adds the members of the unit; false: only a repeat of this call does.
 */
export async function addPlacedMember(unitId: string, userId: string, adapters: Adapters = defaultAdapters()): Promise<ProvisioningReport> {
  return buildReport(unitId, await fanOut(unitId, userId, 'add', adapters, true))
}

/**
 * The kernel branch of `removeMember` for a caller that ends ONE membership itself (the invitation, taken back): the same outbox rows around its
 * write `end`, the same fan-out after it. A person who holds another live membership of the unit keeps the access; where the roster cannot be
 * asked, nothing is taken away here, the worker decides by the roster and the report says that the systems are behind.
 */
export async function endPlacedMember(unitId: string, userId: string, end: () => Promise<void>, adapters: Adapters = defaultAdapters()): Promise<ProvisioningReport> {
  return withUnitLock(unitId, async () => {
    const subs = (await getResources(unitId)).filter((r) => r.external_id != null).map((r) => r.subsystem)
    await removeInKernel(unitId, userId, subs, end)
    // null: the roster could not be asked
    const stays = await isMemberOf(unitId, userId).catch((err: unknown) => {
      console.error(`[provisioning] unit ${unitId}: whether a removed person still belongs to it could not be read; the worker decides (code roster_unreadable, ${errorToken(err)})`)
      return null
    })
    // the roster change is done and the outbox rows are due: what is not taken away here is reported, never thrown
    const queued = (of: readonly Subsystem[]): SubsystemResult[] => of.map((subsystem) => ({ subsystem, status: 'failed', willRetry: true }))
    if (stays === null) return buildReport(unitId, queued(subs))
    return buildReport(unitId, stays ? [] : await fanOut(unitId, userId, 'remove', adapters).catch(() => queued(['keycloak'])))
  })
}

/** Remove a member from an org-unit and fan the change out to all subsystems.
 *  Enqueues a durable remove-op AND hard-deletes the membership in ONE tx before
 *  the fan-out, so an adapter throw can never silently strand the external membership
 *  (fix for #185). The worker drains pending ops idempotently (Task 8).
 *
 *  The unit lock serializes this call against the reconcile worker's add-only
 *  reconcileMembers, closing the gather-vs-worker-flip window where the worker
 *  could re-join a user that was just removed (inverse race).
 *
 *  The returned report reflects the IMMEDIATE propagation outcome: failed/degraded
 *  subsystems mean the durable member-ops outbox will converge them via the worker.
 *  The audit entry written by the caller (members/[userId] DELETE) records this
 *  truthful outcome rather than a constant 'ok'.
 *
 *  This body and its shared transaction are the `app`-mode path. The user-initiated removal in `kernel` mode (the signed-in
 *  person's token, then this outbox row) is a branch of the committee API unit (U10b), not of the system writer. */
export async function removeMember(
  unitId: string, userId: string, adapters: Adapters = defaultAdapters()
): Promise<ProvisioningReport> {
  return withUnitLock(unitId, async () => {
    // any status: a transiently-failed row still holds a live external resource (the drain is 404-tolerant for the rest)
    const subs = (await getResources(unitId))
      .filter((r) => r.external_id != null)
      .map((r) => r.subsystem)
    if ((await getRollout('roster.source')) === 'kernel') {
      await removeInKernel(unitId, userId, subs)
    } else {
      await getDb().begin(async (tx) => {
        await enqueueMemberRemoveOps(tx, unitId, userId, subs)
        await removeOrgUnitMember(tx, unitId, userId)
      })
    }
    // fanOut catches per-adapter throws internally (willRetry entries); the outer
    // .catch only guards infra failures — no throw-on-failure is reintroduced.
    const results = await fanOut(unitId, userId, 'remove', adapters).catch(() => [] as SubsystemResult[])
    return buildReport(unitId, results)
  })
}

/**
 * The kernel branch of a user-initiated removal (user management, U10b): the membership ends THROUGH THE KERNEL as the signed-in person (the
 * kernel's authorizer and actor identity apply; the system writer is never used here), the removal outbox rows follow in the app's own transaction.
 * The rows are written FIRST, dormant (member-remove-guard.ts), so a crash between the two steps cannot leave Matrix or Nextcloud holding a person
 * the roster no longer places: they wake up on their own and the worker decides by the roster. A refusal deletes them again and nothing else
 * happens; an unknown outcome leaves them. A repeat for a person whose membership already ended ends nothing and enqueues the removal again.
 * Lookups happen before any connection is held (the port reads before its lock), and no transaction is open while the kernel is asked.
 */
async function removeInKernel(
  unitId: string, userId: string, subs: readonly Subsystem[],
  end: () => Promise<void> = () => removeOrgUnitMember(unitId, userId),
): Promise<void> {
  const rows = await enqueueDormantRemoveOps(unitId, userId, subs)
  try {
    await end()
  } catch (err) {
    // the rows go only on a PROVEN refusal; a 503, an unrecognised error and an unknown outcome keep them (member-remove-guard.ts)
    if (isProvenRefusal(err)) await dropRemoveOps(rows)
    throw err
  }
  // the removal is done: a failure to make the rows due never turns it into an error, they wake up on their own
  try {
    await activateRemoveOps(rows)
  } catch (err) {
    console.error(`[provisioning] the removal rows could not be made due after the removal (code activate_failed, ${errorToken(err)}); they wake up on their own`)
  }
}

/** What removeUserEverywhere needs from outside: the realm-role projection (Keycloak), replaceable in tests. */
export interface RemoveEverywhereDeps {
  project?: (personId: string, deps?: ProjectionDeps) => Promise<unknown>
}

/** The subsystems of a unit that hold an external resource: any ledger status (a transiently failed row still holds a live
 *  external resource; the drain is 404-tolerant for the rest). Read on the caller's transaction. */
async function externalSubsystems(tx: PgTransaction, unitId: string): Promise<Subsystem[]> {
  const rows = await tx<{ subsystem: Subsystem }[]>`SELECT subsystem FROM provisioning_resources WHERE org_unit_id = ${unitId} AND external_id IS NOT NULL`
  return rows.map((r) => r.subsystem)
}

/**
 * After the roster side is committed: the realm roles follow the kernel model and the person's sessions end. The sessions
 * are always asked to end (`endSessions: true`): a repeat call of removeUserEverywhere finds no role left to remove, and
 * a plain projection would then never end a session whose logout failed the first time. A logout that failed for good after
 * the role was removed (`sessions_not_ended`) is tried once more at once; if that fails too the error is thrown, the
 * caller's job stays open and its retry runs this again (everything before it is idempotent).
 */
async function projectAfterRemoval(personId: string, project: NonNullable<RemoveEverywhereDeps['project']>): Promise<void> {
  try {
    await project(personId, { endSessions: true })
  } catch (err) {
    if (!(err instanceof ProjectionError) || err.code !== 'sessions_not_ended') throw err
    await project(personId, { endSessions: true })
  }
}

/**
 * GDPR right-to-erasure primitive: remove a user from every org-unit's
 * subsystems and delete their membership and role-assignment rows.
 * Enqueues durable remove-ops, hard-deletes all memberships, and pseudonymizes
 * role-assignment history in ONE atomic tx before the fan-out (GDPR-atomic, #185).
 *
 * ONE transaction under the shared roster lock; the roster source is read FRESH behind the lock (never the cache):
 *   - `kernel`: the person's open memberships and tenures end at once through the SYSTEM writer (endAllForUser: this runs in
 *     the worker and in erasure, there is no signed-in person, so removeOrgUnitMember, which uses that person's token in
 *     kernel mode, is not called), and the durable removal outbox is written in the SAME transaction (the model and the
 *     app tables are one database, so the end and the outbox commit together: no crash window between them). The frozen
 *     legacy tables are not written: their scrub belongs to the erasure unit (U13). Afterwards projectRealmRoles.
 *   - `app`: today's body, inside withRosterWriteLock because it writes the legacy roster.
 * The fan-out to the subsystems follows the commit, best effort; a projection error is thrown after it.
 */
export async function removeUserEverywhere(
  userId: string, adapters: Adapters = defaultAdapters(), deps: RemoveEverywhereDeps = {}
): Promise<void> {
  const { source, unitIds, personId } = await kernelWrite(async (tx) =>
    withRosterWriteLock(tx, async (source) => {
      if (source === 'kernel') {
        // every unit the person was ever placed in (live, still to start, lapsed), read before the end, on this transaction: the
        // external add is made at placement time, so the removal must not depend on the term being live today
        const units = await kernelAllOrgUnitIdsForUser(userId, { tx })
        const person = await personIdOf(userId, { tx })
        for (const unitId of units) await enqueueMemberRemoveOps(tx, unitId, userId, await externalSubsystems(tx, unitId))
        if (person !== null) await systemWriter(tx).endAllForUser(person)
        return { source, unitIds: units, personId: person }
      }
      // app branch: the legacy roster tables
      const units = (await tx<{ org_unit_id: string }[]>`SELECT org_unit_id FROM org_unit_members WHERE user_keycloak_id = ${userId}`).map((r) => r.org_unit_id)
      for (const unitId of units) {
        await enqueueMemberRemoveOps(tx, unitId, userId, await externalSubsystems(tx, unitId))
        await removeOrgUnitMember(tx, unitId, userId)
      }
      await tx`DELETE FROM role_assignments WHERE user_keycloak_id = ${userId}`
      // History rows are kept as a governance record (who held which office and when)
      // but pseudonymized — the identifier is blanked so the erased person cannot be
      // re-identified from archived role data (GDPR Art. 17).
      await tx`UPDATE role_assignment_history SET user_keycloak_id = NULL WHERE user_keycloak_id = ${userId}`
      return { source, unitIds: units, personId: null }
    }),
  )
  let projectionError: unknown
  if (source === 'kernel' && personId !== null) {
    try {
      await projectAfterRemoval(personId, deps.project ?? projectRealmRoles)
    } catch (err) {
      projectionError = err
    }
  }
  for (const unitId of unitIds) {
    await fanOut(unitId, userId, 'remove', adapters).catch(() => undefined)
  }
  if (projectionError !== undefined) throw projectionError
}
