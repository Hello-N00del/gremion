// reconcileRemovals: the bounded SUBTRACTIVE pass of the provisioning worker (user management, U11).
//
// WHY IT EXISTS. In kernel mode a removal is two steps in two places: the roster (idt) and the Keycloak group of the unit.
// removeUserEverywhere writes the end and the durable removal outbox in ONE transaction, but the user-initiated removal
// (the members/[userId] DELETE, the committee API unit U10b) ends the membership through the kernel API and writes the
// outbox row afterwards in the app transaction: a crash between the two leaves a person in the group the roster no longer
// places there. The worker's own sync is additive (reconcileMembers never removes). This pass takes such a person out.
// A membership that ends by its date ends the same way: nothing is called when the day passes.
//
// THE FOLDER IS LOOKED AT TOO. The unit's folder has a group of its own, filled by adds of its own: a person can be in it
// without being in the sign-in group (one of the two adds failed). So the pass also lists the folder's group, under the same
// conditions as below, and writes the removal rows for whom it finds there alone; nothing is called for them here. A folder
// whose group another unit's row holds too is not listed. A file server that hangs answers each list only when the request's
// time limit is up, so after one list that cannot be read a tick reads no other (reconcileRemovalsTick).
//
// CHAT ROOM AND FOLDER FOLLOW. The unit's chat room and folder are not reached through the group, so for each person it takes
// out the pass writes their removal to the outbox (member-remove-guard.ts, drained by the worker). The rows are written
// dormant BEFORE the group is touched: the group membership is what makes the person a candidate again, so a person whose
// rows cannot be written stays in the group. The rows are made due once the person is out (also when the group removal
// failed: the roster does not place them) and deleted when the person has been placed meanwhile and is back in the group.
// The worker asks the same question (placed.ts) before it carries a row out, so a person placed after the pass keeps chat
// room and folder too: a live membership closes the row, an office or a later date makes it wait.
// The drain gives a row up after a day of failures; the tick gives such a row a new window, because a person already out of
// the group is no candidate again and the row is all that is left of their removal.
//
// A SUBTRACTIVE PASS FAILS CLOSED. Taking someone out of a group is the one act here that cannot be undone silently, so it
// removes a person only when every one of these holds, and otherwise removes NOBODY and reports why:
//   * the flag names the kernel model (read fresh, before and after the roster is read: an answer that is not from the
//     source the flag names is not used);
//   * the unit is known to the app (anchor) AND to the kernel model (an unknown unit has empty roster facts, which would
//     read as "everyone in the group is extra");
//   * the group is the one THE LEDGER NAMES for this unit (external_id of its keycloak row, listed from Keycloak; of its
//     nextcloud row, listed from Nextcloud);
//   * the roster could be read;
//   * the person is placed in NONE of the ways the roster records (a live membership, a membership still to start, a live
//     office of this unit), AND the roster holds POSITIVE evidence of the removal: a membership of theirs in this unit that
//     has ended. A person the group
//     holds for a reason the roster does not record (a manual add, a grant of another module, the development seed) has no
//     such trace and stays;
//   * a fresh point read, right before the call, still says they are not placed (a person added since the roster was read
//     stays), and after the call a person who has been placed meanwhile is put back.
// It is bounded (RECONCILE_MAX_REMOVALS per unit and pass, RECONCILE_UNITS_PER_TICK units per worker tick, in turn) and runs
// under the unit lock, like every other writer of the unit's group.
import { getDb } from '$lib/server/db'
import { writeAuditEntry } from '$lib/server/audit-db'
import { requireTenant } from '$lib/server/tenant/context'
import { getKeycloakAdminClientForCurrentTenant, type KeycloakAdminClient } from '$lib/server/keycloak-admin'
import type { SqlRunner } from '$lib/server/db/tx'
import { getRolloutFresh } from '../../rollout'
import { unitIdFor } from '../../roster/ids'
import { kernelRosterFacts } from '../../roster/read'
import { kernelRead } from '../../roster/kernel-read'
import type { RosterFacts } from '../../roster/types'
import { getOrgUnit } from '../org-units-db'
import { getResource, getResources, GIVE_UP_AFTER_SECONDS, markResourceFailed, resourceHeldByAnotherUnit } from './ledger'
import { getMemberOps, reviveGivenUpRemoveOps } from './member-ops'
import { activateRemoveOps, dropRemoveOps, enqueueDormantRemoveOps } from './member-remove-guard'
import { withUnitLock } from './mutex'
import { defaultAdapters } from './orchestrator'
import { isPlacedInKernel, lastPlacementEnd, withOpenMembership } from './placed'
import type { Adapters, MemberOp, Subsystem } from './types'

/** The audit actor of the worker: a fixed component identifier (audit_log.user_id accepts a uuid or `<token>-service`), never a person. */
export const RECONCILE_ACTOR = 'provisioning-service'
/** Removals per unit and pass. */
export const RECONCILE_MAX_REMOVALS = 25
/** Units visited per worker tick. */
const RECONCILE_UNITS_PER_TICK = 3

type ReconcileSkip = 'not_kernel' | 'unit_unknown' | 'no_group' | 'group_unreadable' | 'roster_unreadable' | 'source_changed'

export interface ReconcileRemovalsReport {
  unitId: string
  /** why nobody was removed, or null when the pass ran */
  skipped: ReconcileSkip | null
  /** the subjects taken out of the group */
  removed: string[]
  /** the subjects found in the folder alone, whose removal is now queued */
  queued: string[]
  /** the subjects taken out and put back because they were placed meanwhile */
  readded: string[]
  /** removals that failed (the next pass tries them again), people whose placement could not be read, put-backs that failed (the group row is marked, the additive sync adds the person), and a folder that could not be listed */
  failed: number
  /** the error behind `skipped` (for the unreadable cases) or behind the last failed removal, as a short message without subject ids; null when there is none */
  reason: string | null
  /** more candidates were left than the pass may remove */
  truncated: boolean
}

export interface ReconcileRemovalsDeps {
  /** the Keycloak adapter removes and re-adds; default: the real adapters of the current tenant */
  adapters?: Adapters
  /** lists the members of the group; default: the current tenant's Keycloak client (through the adapters' own factory) */
  kc?: Pick<KeycloakAdminClient, 'getGroupMembers'>
  /** Test seam: the roster read of the pass. Default: the port's kernel read. */
  readFacts?: (unitId: string) => Promise<RosterFacts>
  /** removals per unit and pass; default RECONCILE_MAX_REMOVALS */
  limit?: number
  /** one object for the passes of a tick: the first unit whose folder cannot be listed is set here, and then no folder is listed */
  folderLists?: { failedFor?: string }
}

/** An error as a short log message: the message only, at most 200 characters, and none of the given subject ids (a failed call may quote the person it was for). */
function reasonOf(err: unknown, subjects: readonly string[] = []): string {
  let msg = err instanceof Error ? err.message : String(err)
  for (const s of subjects) if (s) msg = msg.split(s).join('<subject>')
  return msg.replace(ANY_ID, '<id>').slice(0, 200)
}

/** A uuid in an error text: where the pass does not know whom a failed read was about, no id of it reaches the log. */
const ANY_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

const skip = (unitId: string, skipped: ReconcileSkip, err?: unknown): ReconcileRemovalsReport =>
  ({ unitId, skipped, removed: [], queued: [], readded: [], failed: 0, truncated: false, reason: err === undefined ? null : reasonOf(err) })

/**
 * Subjects among `subjects` with a membership in the unit that HAS ended (ended at once, or its end date has passed): the
 * roster's positive evidence of a removal. A membership that has not started yet is not that: it is no evidence.
 */
async function withEndedMembership(unitId: string, subjects: readonly string[]): Promise<Set<string>> {
  if (subjects.length === 0) return new Set()
  return kernelRead(async (tx) => {
    const rows = await tx<{ subject: string }[]>`
      SELECT DISTINCT p.idp_subject AS subject
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE u.app_unit_id = ${unitId} AND p.idp_subject = ANY(${[...subjects]}::text[])
         AND ((m.ended_at IS NOT NULL AND m.ended_at <= now()) OR (m.valid_until IS NOT NULL AND m.valid_until < current_date))`
    return new Set(rows.map((r) => r.subject))
  })
}

/** Is the person placed in the unit (placed.ts)? A read that fails is neither yes nor no: the answer is its error. */
async function placedNow(unitId: string, subject: string): Promise<boolean | Error> {
  try {
    return await isPlacedInKernel(unitId, subject)
  } catch (err) {
    return err instanceof Error ? err : new Error(String(err))
  }
}

/** `word`: 'reconciled' for a person the pass has taken out of the sign-in group, 'queued' for one found in the folder alone, whose removal is still to run. */
async function audit(unitId: string, subject: string, word: 'reconciled' | 'queued'): Promise<void> {
  try {
    await writeAuditEntry({ userId: RECONCILE_ACTOR, field: 'member.unplace', oldValue: null, newValue: `${unitId}:${subject}:${word}` })
  } catch (err) {
    // the removal is done or queued and is not taken back for a missing audit row; the failure is visible in the log, without ids
    console.error('[provisioning-reconcile] the audit entry of a removal could not be written:', err instanceof Error ? err.message : err)
  }
}

/** What a unit holds outside that its Keycloak group does not decide: the chat room and the folder. */
const OUTBOX_SUBSYSTEMS: readonly Subsystem[] = ['matrix', 'nextcloud']

/** Will the drain still act on this row? Not when it is finished, nor when it has been failing for longer than the drain retries. */
const canStillRun = (op: MemberOp): boolean =>
  op.status !== 'ok' && (op.first_failed_at === null || Date.now() - new Date(op.first_failed_at).getTime() < GIVE_UP_AFTER_SECONDS * 1000)

/**
 * Writes the dormant removal rows of the person for what the unit holds outside, leaving out what already has a row that can
 * run, and what a row has removed already: one that finished after the person's last placement here ended. Without that a
 * group removal that keeps failing would write the same removal again on every visit. `folderDone`: the removal from the
 * folder is one of those left out as done.
 */
async function queueOutsideRemovals(unitId: string, subject: string): Promise<{ rows: string[]; folderDone: boolean }> {
  const held = (await getResources(unitId))
    .filter((r) => r.external_id != null && OUTBOX_SUBSYSTEMS.includes(r.subsystem))
    .map((r) => r.subsystem)
  if (held.length === 0) return { rows: [], folderDone: false }
  const own = (await getMemberOps(unitId)).filter((o) => o.user_keycloak_id === subject)
  const ended = own.some((o) => o.status === 'ok') ? await lastPlacementEnd(unitId, subject) : null
  const done = (o: MemberOp): boolean => o.status === 'ok' && ended !== null && new Date(o.updated_at).getTime() > ended.getTime()
  const queued = new Set(own.filter((o) => canStillRun(o) || done(o)).map((o) => o.subsystem))
  const folder = own.filter((o) => o.subsystem === 'nextcloud')
  return {
    rows: await enqueueDormantRemoveOps(unitId, subject, held.filter((s) => !queued.has(s))),
    folderDone: folder.some(done) && !folder.some(canStillRun),
  }
}

/** Customer, unit and person whose line below has been written: per process and in memory only, so that it is not repeated on every visit. */
const toldPutBack = new Set<string>()

/** The folder holds a person whose removal from it is recorded as done since their membership ended. They are left there: put
 *  back by hand, which is allowed, or the removal did not hold, which only an operator can tell. No account id in the log. */
function tellPutBack(unitId: string, subject: string): void {
  const key = `${requireTenant().id}/${unitId}/${subject}`
  if (toldPutBack.has(key)) return
  toldPutBack.add(key)
  console.warn(`[provisioning-reconcile] ${unitId}: the folder holds a person whose removal is recorded as done after their membership ended; they are left there`)
}

/** Makes the rows due. A failure does not stop the pass: the rows wake on their own. */
async function makeDue(rows: readonly string[]): Promise<void> {
  try {
    await activateRemoveOps(rows)
  } catch (err) {
    console.error('[provisioning-reconcile] removal rows could not be made due, they wake up on their own:', reasonOf(err))
  }
}

/**
 * Who is in the unit's folder now. Nobody where the ledger records no folder, the adapter cannot list one, or another unit's
 * row holds the same folder group: its people are that unit's too, and only this unit's roster is asked.
 */
async function inFolder(unitId: string, externalId: string | null, adapters: Adapters): Promise<readonly string[]> {
  if (externalId === null || !adapters.nextcloud?.listMembers) return []
  if (await resourceHeldByAnotherUnit(unitId, 'nextcloud', externalId)) return []
  return adapters.nextcloud.listMembers(externalId)
}

export async function reconcileRemovals(unitId: string, deps: ReconcileRemovalsDeps = {}): Promise<ReconcileRemovalsReport> {
  return withUnitLock(unitId, async () => {
    let flagError: unknown
    const sourceIsKernel = async (): Promise<boolean | null> => {
      try {
        return (await getRolloutFresh('roster.source', getDb() as unknown as SqlRunner)) === 'kernel'
      } catch (err) {
        flagError = err
        return null
      }
    }
    const first = await sourceIsKernel()
    if (first === null) return skip(unitId, 'roster_unreadable', flagError)
    if (!first) return skip(unitId, 'not_kernel')

    let known: boolean
    try {
      known = (await getOrgUnit(unitId)) !== null && (await unitIdFor(unitId)) !== null
    } catch (err) {
      return skip(unitId, 'roster_unreadable', err)
    }
    if (!known) return skip(unitId, 'unit_unknown')

    const group = (await getResource(unitId, 'keycloak'))?.external_id ?? null
    const folder = (await getResource(unitId, 'nextcloud'))?.external_id ?? null
    if (!group && !folder) return skip(unitId, 'no_group')
    const adapters = deps.adapters ?? defaultAdapters()

    // the groups first, the roster after: whoever is placed by the time the roster is read is in it
    let inGroup: string[] = []
    if (group) {
      const kc = deps.kc ?? getKeycloakAdminClientForCurrentTenant()
      try {
        inGroup = (await kc.getGroupMembers(group)).map((m) => m.id)
      } catch (err) {
        return skip(unitId, 'group_unreadable', err)
      }
    }
    // a folder that cannot be listed takes nobody out of it and does not hold up the sign-in group
    let folderMembers: readonly string[] = []
    let folderError: unknown
    if (deps.folderLists?.failedFor === undefined) {
      try {
        folderMembers = await inFolder(unitId, folder, adapters)
      } catch (err) {
        folderError = err
        if (deps.folderLists) deps.folderLists.failedFor = unitId
      }
    }
    let facts: RosterFacts
    try {
      facts = await (deps.readFacts ?? kernelRosterFacts)(unitId)
    } catch (err) {
      return skip(unitId, 'roster_unreadable', err)
    }
    if ((await sourceIsKernel()) !== true) return skip(unitId, 'source_changed')

    const placed = new Set([...facts.members.map((m) => m.userId), ...facts.holders.map((h) => h.userId)])
    const extras = inGroup.filter((id) => !placed.has(id))
    const signsIn = new Set(inGroup)
    const folderOnly = folderMembers.filter((id) => !placed.has(id) && !signsIn.has(id))
    let evidence: Set<string>
    try {
      const unplaced = [...extras, ...folderOnly]
      const scheduled = await withOpenMembership(unitId, unplaced)
      evidence = new Set([...(await withEndedMembership(unitId, unplaced))].filter((id) => !scheduled.has(id)))
    } catch (err) {
      return skip(unitId, 'roster_unreadable', err)
    }
    const candidates = extras.filter((id) => evidence.has(id)).sort()
    const limit = deps.limit ?? RECONCILE_MAX_REMOVALS

    const report: ReconcileRemovalsReport = { unitId, skipped: null, removed: [], queued: [], readded: [], failed: 0, truncated: candidates.length > limit, reason: null }
    if (folderError !== undefined) {
      report.failed++
      report.reason = `the folder could not be read: ${reasonOf(folderError)}`
    }
    for (const subject of candidates.slice(0, limit)) {
      const before = await placedNow(unitId, subject)
      if (before === true) continue // added since the roster was read
      if (before !== false) {
        report.failed++
        report.reason = reasonOf(before, [subject])
        continue // nobody is removed on a guess
      }
      let rows: string[]
      try {
        ;({ rows } = await queueOutsideRemovals(unitId, subject))
      } catch (err) {
        report.failed++
        report.reason = reasonOf(err, [subject])
        continue
      }
      try {
        // there are candidates only where there is a sign-in group
        await adapters.keycloak.removeMember(group!, subject)
      } catch (err) {
        report.failed++
        report.reason = reasonOf(err, [subject])
        await makeDue(rows)
        continue
      }
      const after = await placedNow(unitId, subject)
      if (after !== false) {
        // placed between the check and the call, or that cannot be told: the group takes them back and no unplacement is
        // recorded. The rows are deleted only on a positive answer AND with the person back in the group, where the next
        // pass finds them when that placement ends. Otherwise they stay dormant and the worker decides by the roster.
        let failure: unknown = after === true ? null : after
        try {
          await adapters.keycloak.addMember(group!, subject)
          if (after === true) {
            await dropRemoveOps(rows)
            report.readded.push(subject)
          }
        } catch (err) {
          failure = err
          // this pass only removes, so the next one would not add the person back: the row is marked failed, and the additive sync runs
          await markResourceFailed(unitId, 'keycloak', `member add: ${reasonOf(err, [subject])}`)
        }
        if (failure !== null) {
          report.failed++
          report.reason = reasonOf(failure, [subject])
        }
        continue
      }
      await makeDue(rows)
      report.removed.push(subject)
      await audit(unitId, subject, 'reconciled')
    }

    // in the folder and not in the sign-in group: the rows are all there is to do, and the drain asks the roster again
    let room = limit - Math.min(candidates.length, limit)
    for (const subject of folderOnly.filter((id) => evidence.has(id)).sort()) {
      const now = await placedNow(unitId, subject)
      if (now === true) continue
      if (now !== false) {
        report.failed++
        report.reason = reasonOf(now, [subject])
        continue
      }
      if (room <= 0) {
        report.truncated = true
        break
      }
      let outside: Awaited<ReturnType<typeof queueOutsideRemovals>>
      try {
        outside = await queueOutsideRemovals(unitId, subject)
      } catch (err) {
        report.failed++
        report.reason = reasonOf(err, [subject])
        continue
      }
      if (outside.folderDone) tellPutBack(unitId, subject)
      const { rows } = outside
      // a row is on its way, or one has run since the membership ended (whoever is there again was put back by hand)
      if (rows.length === 0) continue
      room--
      await makeDue(rows)
      report.queued.push(subject)
      await audit(unitId, subject, 'queued')
    }
    return report
  })
}

// ---- the worker tick ----------------------------------------------------------------------------------------------

/** Where the round stopped, per customer: the next tick starts after this unit id. Per process; a restart starts the round again. */
const cursors = new Map<string, string>()

export interface ReconcileTickDeps extends ReconcileRemovalsDeps {
  /** units visited per tick; default RECONCILE_UNITS_PER_TICK */
  unitsPerTick?: number
}

/**
 * What an operator must see of a report: a pass that could not run for a reason that is not "this customer is not on the kernel
 * model" or "this unit has no group", a pass with failed removals, and a pass that left candidates for the next round. The unit
 * id and the error message only, never a subject id. A quiet pass (nothing skipped, failed or left over) logs nothing.
 */
function logReport(r: ReconcileRemovalsReport): void {
  const worrying = r.skipped !== null && r.skipped !== 'not_kernel' && r.skipped !== 'no_group'
  if (!worrying && r.failed === 0 && !r.truncated) return
  const what = [r.skipped !== null ? `skipped (${r.skipped})` : null, r.failed > 0 ? `${r.failed} removal(s) failed` : null, r.truncated ? 'more candidates than one pass removes' : null].filter(Boolean).join(', ')
  console.error(`[provisioning-reconcile] ${r.unitId}: ${what}${r.reason ? `: ${r.reason}` : ''}`)
}

/**
 * One worker tick of the pass: at most `unitsPerTick` units that have a recorded sign-in group or folder, in turn (ordered by id, the
 * round goes on after the last unit of the previous tick), only when the flag names the kernel model. One unit's failure
 * never stops the others.
 */
export async function reconcileRemovalsTick(deps: ReconcileTickDeps = {}): Promise<ReconcileRemovalsReport[]> {
  if ((await getRolloutFresh('roster.source', getDb() as unknown as SqlRunner)) !== 'kernel') return []
  // whoever this pass has taken out of a group is no candidate again: a removal row the drain gave up would be the last of it
  try {
    const revived = await reviveGivenUpRemoveOps(RECONCILE_MAX_REMOVALS)
    if (revived.length > 0) {
      const which = [...new Set(revived.map((r) => `${r.org_unit_id}/${r.subsystem}`))].join(', ')
      console.error(`[provisioning-reconcile] ${revived.length} removal row(s) had given up and are tried again: ${which}`)
    }
  } catch (err) {
    console.error('[provisioning-reconcile] given-up removals could not be taken up again:', reasonOf(err))
  }
  const tenantId = requireTenant().id
  const ids = (await getDb()<{ org_unit_id: string }[]>`
    SELECT DISTINCT org_unit_id FROM provisioning_resources
    WHERE subsystem IN ('keycloak', 'nextcloud') AND external_id IS NOT NULL ORDER BY org_unit_id`).map((r) => r.org_unit_id)
  if (ids.length === 0) return []
  const after = cursors.get(tenantId)
  const start = after === undefined ? 0 : Math.max(0, ids.findIndex((id) => id > after))
  const n = Math.min(deps.unitsPerTick ?? RECONCILE_UNITS_PER_TICK, ids.length)
  const picked: string[] = []
  for (let i = 0; i < n; i++) picked.push(ids[(start + i) % ids.length]!)
  cursors.set(tenantId, picked[picked.length - 1]!)
  const reports: ReconcileRemovalsReport[] = []
  const folderLists: NonNullable<ReconcileRemovalsDeps['folderLists']> = {}
  for (const unitId of picked) {
    try {
      const report = await reconcileRemovals(unitId, { ...deps, folderLists })
      logReport(report)
      reports.push(report)
    } catch (err) {
      console.error(`[provisioning-reconcile] ${unitId} failed:`, reasonOf(err))
    }
  }
  // the next tick starts after the unit whose list failed: the units whose folder was not looked at come first, and one
  // folder that can never be listed does not keep the same others from being looked at round after round
  if (folderLists.failedFor !== undefined) cursors.set(tenantId, folderLists.failedFor)
  return reports
}
