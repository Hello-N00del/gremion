// reconcileRemovals: the bounded SUBTRACTIVE pass of the provisioning worker (user management, U11).
//
// WHY IT EXISTS. In kernel mode a removal is two steps in two places: the roster (idt) and the Keycloak group of the unit.
// removeUserEverywhere writes the end and the durable removal outbox in ONE transaction, but the user-initiated removal
// (the members/[userId] DELETE, the committee API unit U10b) ends the membership through the kernel API and writes the
// outbox row afterwards in the app transaction: a crash between the two leaves a person in the group the roster no longer
// places there. The worker's own sync is additive (reconcileMembers never removes). This pass takes such a person out.
//
// A SUBTRACTIVE PASS FAILS CLOSED. Taking someone out of a group is the one act here that cannot be undone silently, so it
// removes a person only when every one of these holds, and otherwise removes NOBODY and reports why:
//   * the flag names the kernel model (read fresh, before and after the roster is read: an answer that is not from the
//     source the flag names is not used);
//   * the unit is known to the app (anchor) AND to the kernel model (an unknown unit has empty roster facts, which would
//     read as "everyone in the group is extra");
//   * the group is the Keycloak group THE LEDGER NAMES for this unit (external_id of its keycloak row), listed from Keycloak;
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
import { kernelOrgUnitIdsWithOfficesForUser, kernelRosterFacts } from '../../roster/read'
import { kernelRead } from '../../roster/kernel-read'
import type { RosterFacts } from '../../roster/types'
import { getOrgUnit } from '../org-units-db'
import { getResource, markResourceFailed } from './ledger'
import { withUnitLock } from './mutex'
import { defaultAdapters } from './orchestrator'
import type { Adapters } from './types'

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
  /** the subjects taken out and put back because they were placed meanwhile */
  readded: string[]
  /** removals that failed (the next pass tries them again) and put-backs that failed (the group row is marked, the additive sync adds the person) */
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
  ({ unitId, skipped, removed: [], readded: [], failed: 0, truncated: false, reason: err === undefined ? null : reasonOf(err) })

/**
 * Subjects among `subjects` with a membership in the unit that is NOT ended (live, or still to start: the Keycloak add is made
 * at placement time, whatever the start date, so a person placed for next week is rightly in the group).
 */
async function withOpenMembership(unitId: string, subjects: readonly string[]): Promise<Set<string>> {
  if (subjects.length === 0) return new Set()
  return kernelRead(async (tx) => {
    const rows = await tx<{ subject: string }[]>`
      SELECT DISTINCT p.idp_subject AS subject
        FROM idt.membership m
        JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
        JOIN idt.person p ON p.person_id = m.person_id
       WHERE u.app_unit_id = ${unitId} AND p.idp_subject = ANY(${[...subjects]}::text[])
         AND (m.ended_at IS NULL OR m.ended_at > now()) AND (m.valid_until IS NULL OR m.valid_until >= current_date)`
    return new Set(rows.map((r) => r.subject))
  })
}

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

/**
 * Is the person placed in the unit: a live membership, a live office, or a membership still to start? A read that fails
 * answers "placed": nobody is removed on a guess.
 */
async function placedNow(unitId: string, subject: string): Promise<boolean> {
  try {
    if ((await kernelOrgUnitIdsWithOfficesForUser(subject)).includes(unitId)) return true
    return (await withOpenMembership(unitId, [subject])).has(subject)
  } catch {
    return true
  }
}

async function audit(unitId: string, subject: string): Promise<void> {
  try {
    await writeAuditEntry({ userId: RECONCILE_ACTOR, field: 'member.unplace', oldValue: null, newValue: `${unitId}:${subject}:reconciled` })
  } catch (err) {
    // the removal is done and is not taken back for a missing audit row; the failure is visible in the log, without ids
    console.error('[provisioning-reconcile] the audit entry of a reconciled removal could not be written:', err instanceof Error ? err.message : err)
  }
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
    if (!group) return skip(unitId, 'no_group')
    const adapters = deps.adapters ?? defaultAdapters()
    const kc = deps.kc ?? getKeycloakAdminClientForCurrentTenant()

    // the group first, the roster after: whoever is placed by the time the roster is read is in it
    let inGroup: string[]
    try {
      inGroup = (await kc.getGroupMembers(group)).map((m) => m.id)
    } catch (err) {
      return skip(unitId, 'group_unreadable', err)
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
    let evidence: Set<string>
    try {
      const scheduled = await withOpenMembership(unitId, extras)
      evidence = new Set([...(await withEndedMembership(unitId, extras))].filter((id) => !scheduled.has(id)))
    } catch (err) {
      return skip(unitId, 'roster_unreadable', err)
    }
    const candidates = extras.filter((id) => evidence.has(id)).sort()
    const limit = deps.limit ?? RECONCILE_MAX_REMOVALS

    const report: ReconcileRemovalsReport = { unitId, skipped: null, removed: [], readded: [], failed: 0, truncated: candidates.length > limit, reason: null }
    for (const subject of candidates.slice(0, limit)) {
      if (await placedNow(unitId, subject)) continue // added since the roster was read
      try {
        await adapters.keycloak.removeMember(group, subject)
      } catch (err) {
        report.failed++
        report.reason = reasonOf(err, [subject])
        continue
      }
      if (await placedNow(unitId, subject)) {
        // placed between the check and the call: the group must hold them, and no unplacement is recorded
        try {
          await adapters.keycloak.addMember(group, subject)
          report.readded.push(subject)
        } catch (err) {
          report.failed++
          report.reason = reasonOf(err, [subject])
          // this pass only removes, so the next one would not add the person back: the row is marked failed, and the additive sync runs
          await markResourceFailed(unitId, 'keycloak', `member add: ${report.reason}`)
        }
        continue
      }
      report.removed.push(subject)
      await audit(unitId, subject)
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
 * One worker tick of the pass: at most `unitsPerTick` units that have a recorded Keycloak group, in turn (ordered by id, the
 * round goes on after the last unit of the previous tick), only when the flag names the kernel model. One unit's failure
 * never stops the others.
 */
export async function reconcileRemovalsTick(deps: ReconcileTickDeps = {}): Promise<ReconcileRemovalsReport[]> {
  if ((await getRolloutFresh('roster.source', getDb() as unknown as SqlRunner)) !== 'kernel') return []
  const tenantId = requireTenant().id
  const ids = (await getDb()<{ org_unit_id: string }[]>`
    SELECT org_unit_id FROM provisioning_resources WHERE subsystem = 'keycloak' AND external_id IS NOT NULL ORDER BY org_unit_id`).map((r) => r.org_unit_id)
  if (ids.length === 0) return []
  const after = cursors.get(tenantId)
  const start = after === undefined ? 0 : Math.max(0, ids.findIndex((id) => id > after))
  const n = Math.min(deps.unitsPerTick ?? RECONCILE_UNITS_PER_TICK, ids.length)
  const picked: string[] = []
  for (let i = 0; i < n; i++) picked.push(ids[(start + i) % ids.length]!)
  cursors.set(tenantId, picked[picked.length - 1]!)
  const reports: ReconcileRemovalsReport[] = []
  for (const unitId of picked) {
    try {
      const report = await reconcileRemovals(unitId, deps)
      logReport(report)
      reports.push(report)
    } catch (err) {
      console.error(`[provisioning-reconcile] ${unitId} failed:`, reasonOf(err))
    }
  }
  return reports
}
