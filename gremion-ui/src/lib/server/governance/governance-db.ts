import { getDb } from '../db'
import { getRollout } from '../rollout'
import {
  kernelGetActiveAssignment,
  kernelGetRoleInUnit,
  kernelListActiveRoleNamesForUser,
  kernelListAllRoleNames,
  kernelListHistory,
  kernelListOfficesEnding,
  kernelListRoles,
  kernelListRolesWithHoldersMany,
  type EndingOffice,
  type RoleWithHolder,
} from '../roster/read'
import { type PgTransaction } from '$lib/server/db/tx'
import { writeAuditEntry } from '$lib/server/audit-db'
import { portCreateAssignment, portCreateRole, portEndAssignment, portReplaceHolder, portScheduleNotifications } from '../roster/kernel-port'

// ── Types ──────────────────────────────────────────────────────────────────

export interface CommitteeRole {
  readonly id: string
  readonly org_unit_id: string
  readonly name: string
  readonly election_method: 'helios' | 'poll' | 'manual'
  readonly is_elected: boolean
  readonly grace_period_days: number
}

export interface RoleAssignment {
  readonly id: string
  readonly role_id: string
  readonly user_keycloak_id: string
  readonly start_date: Date | null
  readonly end_date: Date | null
  readonly status: 'active' | 'grace' | 'expired' | 'vacated'
  readonly assigned_by_keycloak_id: string
  readonly helios_election_id: string | null
  readonly created_at: Date
}

export interface RoleAssignmentHistory {
  readonly id: string
  readonly role_id: string
  readonly user_keycloak_id: string | null // nullable: NULL after GDPR hard erasure (migration 012)
  readonly start_date: Date
  readonly end_date: Date
  readonly ended_reason: ArchiveReason
  readonly created_at: Date
}

/** Why an assignment left the live table. 'recalled' = INV-3 recall act (migration 056). */
export type ArchiveReason = 'expired' | 'resigned' | 'removed' | 'recalled'

export interface ScheduledNotification {
  readonly id: string
  readonly type: 'term_reminder' | 'grace_start' | 'grace_expiry'
  readonly role_assignment_id: string
  readonly recipient_keycloak_id: string
  readonly scheduled_for: Date
  readonly sent_at: Date | null
  readonly failed_at: Date | null
  readonly failure_reason: string | null
}

// ── Roles ────────────────────────────────────────────────────────────────────

// The READ side of the roster is a port (user management, U6): per call `roster.source` selects the legacy
// tables (`app`) or the kernel model (`kernel`, roster/read.ts). Same names, same parameters, same legacy ids.
const rosterFromKernel = async (): Promise<boolean> => (await getRollout('roster.source')) === 'kernel'

export async function listRoles(orgUnitId: string): Promise<readonly CommitteeRole[]> {
  if (await rosterFromKernel()) return kernelListRoles(orgUnitId)
  const sql = getDb()
  return sql<CommitteeRole[]>`
    SELECT * FROM committee_roles WHERE org_unit_id = ${orgUnitId} ORDER BY name
  `
}

export type { RoleWithHolder }

/**
 * The offices of many units with their current holders in ONE read (the committees page asked for the offices of each unit and then for the
 * holder of each office: 1 + N + M statements). Every requested unit has an entry. Same rows as listRoles and getActiveAssignment per office; an
 * erased current holder reads as held (the erasure marker as the subject), never as vacant.
 */
export async function listRolesWithHoldersForUnits(orgUnitIds: readonly string[]): Promise<ReadonlyMap<string, readonly RoleWithHolder[]>> {
  if (orgUnitIds.length === 0) return new Map()
  if (await rosterFromKernel()) return kernelListRolesWithHoldersMany(orgUnitIds)
  const sql = getDb()
  const byUnit = new Map<string, RoleWithHolder[]>(orgUnitIds.map((id) => [id, []]))
  const roles = await sql<CommitteeRole[]>`
    SELECT * FROM committee_roles WHERE org_unit_id = ANY(${[...orgUnitIds]}::uuid[]) ORDER BY name`
  const held = roles.length === 0
    ? []
    : await sql<RoleAssignment[]>`
        SELECT DISTINCT ON (role_id) * FROM role_assignments
         WHERE role_id = ANY(${roles.map((r) => r.id)}::uuid[]) AND status IN ('active', 'grace')
         ORDER BY role_id, created_at`
  const heldBy = new Map(held.map((a) => [a.role_id, a]))
  for (const r of roles) byUnit.get(r.org_unit_id)?.push({ ...r, currentAssignment: heldBy.get(r.id) ?? null })
  return byUnit
}

/**
 * Every DISTINCT committee-role name defined anywhere (all org units). Used by
 * role-group-reconcile.ts to compute the auto-managed group UNIVERSE — the union
 * of resolveRoleGroupGrants(name) over every role that could EVER grant a flat
 * Keycloak group (audit 420). A group outside that universe (e.g. the manually-
 * assigned -belege receipts-clerk group, which has no governance-role hook) is
 * never touched by reconciliation, no matter what a user's active roles are.
 */
export async function listAllRoleNames(): Promise<readonly string[]> {
  if (await rosterFromKernel()) return kernelListAllRoleNames()
  const sql = getDb()
  const rows = await sql<{ name: string }[]>`SELECT DISTINCT name FROM committee_roles`
  return rows.map((r) => r.name)
}

/**
 * The role `roleId` when it belongs to the org unit `orgUnitId`, else null. A
 * route that acts on a role under /committees/[id]/roles/[roleId] asks this
 * first, so a role id of another committee is "not found" instead of being
 * acted on through the wrong committee's path.
 */
export async function getRoleInUnit(
  orgUnitId: string,
  roleId: string
): Promise<CommitteeRole | null> {
  if (await rosterFromKernel()) return kernelGetRoleInUnit(orgUnitId, roleId)
  const sql = getDb()
  const rows = await sql<CommitteeRole[]>`
    SELECT * FROM committee_roles WHERE id = ${roleId} AND org_unit_id = ${orgUnitId}
  `
  return rows[0] ?? null
}

// The WRITE side of the roster is a port as well (user management, U10a): every write below runs behind the write fence (roster/write-fence.ts,
// roster/kernel-port.ts): the shared roster lock, `roster.source` read fresh inside it. `app` runs the SQL that is written out here, on the transaction
// that holds the lock; `kernel` asks the kernel API as the signed-in person (a call with no signed-in request, as the seed and the import make
// them, throws `no_request_context` in kernel mode and works as before in app mode).
export async function createRole(data: {
  orgUnitId: string
  name: string
  electionMethod: 'helios' | 'poll' | 'manual'
  isElected: boolean
  gracePeriodDays: number
}): Promise<CommitteeRole> {
  return portCreateRole(data, async (sql) => {
    const rows = await sql<CommitteeRole[]>`
      INSERT INTO committee_roles (org_unit_id, name, election_method, is_elected, grace_period_days)
      VALUES (${data.orgUnitId}, ${data.name}, ${data.electionMethod}, ${data.isElected}, ${data.gracePeriodDays})
      RETURNING *
    `
    return rows[0]!
  })
}

// ── Role Assignments ─────────────────────────────────────────────────────────

export async function getActiveAssignment(roleId: string): Promise<RoleAssignment | null> {
  if (await rosterFromKernel()) return kernelGetActiveAssignment(roleId)
  const sql = getDb()
  const rows = await sql<RoleAssignment[]>`
    SELECT * FROM role_assignments
    WHERE role_id = ${roleId} AND status IN ('active', 'grace')
    LIMIT 1
  `
  return rows[0] ?? null
}

export async function createAssignment(data: {
  roleId: string
  userKeycloakId: string
  startDate: Date
  endDate: Date
  assignedByKeycloakId: string
  heliosElectionId: string | null
}): Promise<RoleAssignment> {
  // kernel mode: the office is taken up as a tenure (a retired office is refused with `office_retired`; the fresh login of the kernel for a
  // privileged office surfaces as STEP_UP_REQUIRED and nothing else happens)
  return portCreateAssignment(data, async (sql) => {
    const rows = await sql<RoleAssignment[]>`
      INSERT INTO role_assignments
        (role_id, user_keycloak_id, start_date, end_date, assigned_by_keycloak_id, helios_election_id)
      VALUES
        (${data.roleId}, ${data.userKeycloakId}, ${data.startDate}, ${data.endDate},
         ${data.assignedByKeycloakId}, ${data.heliosElectionId})
      RETURNING *
    `
    return rows[0]!
  })
}

/**
 * Gives an office to another person (or renews the same one) in ONE step. `existing` is the holder the caller read (getActiveAssignment), or null.
 * `app`: today's order and SQL, two steps: archive the holder as `removed`, then create the successor. `kernel`: one kernel write that ends the holder
 * and starts the successor together (roster/kernel-port.ts portReplaceHolder): a refusal leaves the holder as he was.
 */
export async function replaceAssignment(
  existing: RoleAssignment | null,
  data: Parameters<typeof createAssignment>[0],
): Promise<RoleAssignment> {
  return portReplaceHolder(existing, data, async () => {
    if (existing) await archiveAssignment(existing, 'removed')
    return createAssignment(data)
  })
}

/**
 * Names of every committee role a user STILL holds via a live assignment
 * (status active|grace), realm-wide (across all org units). Used by
 * role-group-reconcile.ts to compute a user's DERIVED flat-Keycloak-group set
 * (audit 420): the union of resolveRoleGroupGrants over exactly these role names.
 * The flat groups are realm-global (no per-org-unit namespacing), so this
 * deliberately spans every org unit, not just the one a given role sits in.
 */
export async function listActiveRoleNamesForUser(
  userKeycloakId: string
): Promise<readonly string[]> {
  if (await rosterFromKernel()) return kernelListActiveRoleNamesForUser(userKeycloakId)
  const sql = getDb()
  const rows = await sql<{ name: string }[]>`
    SELECT cr.name
    FROM role_assignments ra
    JOIN committee_roles cr ON cr.id = ra.role_id
    WHERE ra.user_keycloak_id = ${userKeycloakId}
      AND ra.status IN ('active', 'grace')
  `
  return rows.map((r) => r.name)
}

/**
 * archiveAssignment refuses assignments it cannot archive (NULL start/end
 * dates — legal on role_assignments since migration 010, but
 * role_assignment_history requires concrete dates). Typed so route callers can
 * map it to a clean 4xx instead of a generic 500 (see the revoke route).
 */
export class UnarchivableAssignmentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnarchivableAssignmentError'
  }
}

/**
 * Move a live assignment into role_assignment_history. Pass `tx` to run both
 * statements on the caller's transaction (getRunner) — REQUIRED when the
 * archive is one part of a larger atomic act (e.g. revokeMandate pairs it with
 * the 'mandate.revoked' audit act: all writes commit or roll back together).
 * Omitting `tx` keeps the historical pool (auto-commit) behaviour.
 */
export async function archiveAssignment(
  assignment: RoleAssignment,
  reason: ArchiveReason,
  tx?: PgTransaction
): Promise<void> {
  // kernel mode: the tenure `assignment.id` ends NOW (a removal takes effect at once); a tenure without a planned end can be ended too, the
  // refusal for NULL dates is a limit of the legacy table. `tx` is only the legacy transaction.
  await portEndAssignment(tx, assignment, reason, (t) => archiveLegacy(assignment, reason, t))
}

/** The legacy archive, on the transaction that holds the roster lock. */
async function archiveLegacy(assignment: RoleAssignment, reason: ArchiveReason, sql: PgTransaction): Promise<void> {
  // role_assignments allows null dates since migration 010; role_assignment_history still requires concrete dates (NOT NULL from migration 001)
  if (assignment.start_date === null || assignment.end_date === null) {
    throw new UnarchivableAssignmentError(
      `Cannot archive assignment ${assignment.id}: start_date or end_date is null`
    )
  }
  await sql`
    INSERT INTO role_assignment_history
      (role_id, user_keycloak_id, start_date, end_date, ended_reason)
    VALUES
      (${assignment.role_id}, ${assignment.user_keycloak_id},
       ${assignment.start_date}, ${assignment.end_date}, ${reason})
  `
  await sql`DELETE FROM role_assignments WHERE id = ${assignment.id}`
}

/**
 * INV-3 recall (#320 Phase 3): ending a mandate is a recorded, attributable
 * governance act — not a passive data edit. In ONE transaction this
 *   1. archives the live assignment with ended_reason 'recalled'
 *      (history INSERT + role_assignments DELETE via archiveAssignment's tx path),
 *   2. appends the tamper-evident 'mandate.revoked' audit act whose payload
 *      carries the assignment id, the free-text reason, the acting revoker and
 *      the org unit whose role was recalled.
 * A failure anywhere rolls back ALL writes — a recall either fully happened
 * (with its record) or did not happen at all.
 *
 * Throws UnarchivableAssignmentError for an assignment with NULL dates
 * (surfaced by the revoke route as a clean 4xx). Keycloak group reconciliation
 * is deliberately NOT part of the transaction — the route runs the shared
 * role-group-reconcile path best-effort after the commit, same as assign.
 */
export async function revokeMandate(
  assignment: RoleAssignment,
  reason: string,
  revokedBy: string,
  orgUnitId: string
): Promise<void> {
  const entry = {
    userId: revokedBy,
    field: 'mandate.revoked',
    oldValue: null,
    newValue: JSON.stringify({ assignmentId: assignment.id, reason, revokedBy, orgUnitId }),
  }
  // app: the archive and the audit act in ONE transaction, under the roster lock (a recall fully happened with its record, or not at all).
  // kernel: the tenure ends now with the recall note as its basis (so the history reads recalled, not removed); the kernel writes no audit
  // entries, so the act is recorded here after the kernel answered, free-text reason included. A failure of that entry is logged by code.
  await portEndAssignment(
    undefined,
    assignment,
    'recalled',
    async (tx) => {
      await archiveLegacy(assignment, 'recalled', tx)
      await writeAuditEntry(entry, tx)
    },
    async () => {
      try {
        await writeAuditEntry(entry)
      } catch {
        console.error('[roster] the audit entry mandate.revoked could not be written after the recall (code audit_failed); the recall stands')
      }
    },
  )
}

export async function listDueNotifications(): Promise<readonly ScheduledNotification[]> {
  const sql = getDb()
  return sql<ScheduledNotification[]>`
    SELECT * FROM scheduled_notifications
    WHERE scheduled_for <= now() AND sent_at IS NULL AND failed_at IS NULL
  `
}

export async function markNotificationSent(id: string): Promise<void> {
  const sql = getDb()
  await sql`UPDATE scheduled_notifications SET sent_at = now() WHERE id = ${id}`
}

export async function markNotificationFailed(id: string, reason: string): Promise<void> {
  const sql = getDb()
  await sql`
    UPDATE scheduled_notifications
    SET failed_at = now(), failure_reason = ${reason}
    WHERE id = ${id}
  `
}

// ── Reminders from the live offices (roster.source = kernel) ──────────────────
// Nothing is queued in advance: the daily job asks for the offices that end soon and computes what
// is due. term_reminder_sent (0073) records each attempt, so that a reminder goes out once.

export type TermReminderKind = 'days_30' | 'days_14' | 'days_7' | 'end_day'

export interface TermReminderKey {
  readonly tenureId: string
  readonly kind: TermReminderKind
  readonly recipientId: string
  /** the end date the mail is about, YYYY-MM-DD: a changed date is a new reminder */
  readonly endsOn: string
}

/** Send attempts per reminder, one per daily run. */
export const TERM_REMINDER_MAX_TRIES = 5

export async function remindersFromLiveOffices(): Promise<boolean> {
  return rosterFromKernel()
}

export async function listEndingOffices(range: { from: string; today: string; to: string }): Promise<readonly EndingOffice[]> {
  return kernelListOfficesEnding(range)
}

/**
 * Counts an attempt and says whether the mail may go out: not when it was sent already, nor after the last try. It does not reserve
 * the reminder: a second run that started while the first was still sending would send it too. That is unlikely, not excluded:
 * each process makes one pass per customer at a time.
 */
export async function claimTermReminder(key: TermReminderKey): Promise<boolean> {
  const rows = await getDb()`
    INSERT INTO term_reminder_sent AS r (tenure_id, kind, recipient_keycloak_id, ends_on, tries)
    VALUES (${key.tenureId}, ${key.kind}, ${key.recipientId}, ${key.endsOn}, 1)
    ON CONFLICT (tenure_id, kind, recipient_keycloak_id, ends_on)
    DO UPDATE SET tries = r.tries + 1 WHERE r.sent_at IS NULL AND r.tries < ${TERM_REMINDER_MAX_TRIES}
    RETURNING tries`
  return rows.length > 0
}

export async function markTermReminderSent(key: TermReminderKey): Promise<void> {
  await getDb()`
    UPDATE term_reminder_sent SET sent_at = now(), last_error = NULL
    WHERE tenure_id = ${key.tenureId} AND kind = ${key.kind} AND recipient_keycloak_id = ${key.recipientId} AND ends_on = ${key.endsOn}`
}

/** `errorClass` is a code or a fixed text, never a message: a message can repeat a name or an address. */
export async function markTermReminderFailed(key: TermReminderKey, errorClass: string): Promise<void> {
  await getDb()`
    UPDATE term_reminder_sent SET last_error = ${errorClass}
    WHERE tenure_id = ${key.tenureId} AND kind = ${key.kind} AND recipient_keycloak_id = ${key.recipientId} AND ends_on = ${key.endsOn}`
}

export async function scheduleNotifications(
  assignment: RoleAssignment,
  recipientIds: readonly string[]
): Promise<void> {
  if (assignment.end_date === null) return
  // kernel mode: nothing is queued, the daily job computes the reminders from the live offices (above).
  await portScheduleNotifications((sql) => scheduleLegacy(sql, assignment, recipientIds))
}

async function scheduleLegacy(sql: PgTransaction, assignment: RoleAssignment, recipientIds: readonly string[]): Promise<void> {
  if (assignment.end_date === null) return
  const endDate = new Date(assignment.end_date)

  const entries: Array<{
    type: string
    role_assignment_id: string
    recipient_keycloak_id: string
    scheduled_for: Date
  }> = []

  for (const recipientId of recipientIds) {
    for (const daysBeforeEnd of [30, 14, 7]) {
      const scheduledFor = new Date(endDate)
      scheduledFor.setDate(scheduledFor.getDate() - daysBeforeEnd)
      entries.push({
        type: 'term_reminder',
        role_assignment_id: assignment.id,
        recipient_keycloak_id: recipientId,
        scheduled_for: scheduledFor
      })
    }
    entries.push({
      type: 'grace_expiry',
      role_assignment_id: assignment.id,
      recipient_keycloak_id: recipientId,
      scheduled_for: endDate
    })
  }

  if (entries.length === 0) return
  await sql`INSERT INTO scheduled_notifications ${sql(entries)}`
}

// ── History ───────────────────────────────────────────────────────────────────

export async function listHistory(orgUnitId: string): Promise<readonly RoleAssignmentHistory[]> {
  if (await rosterFromKernel()) return kernelListHistory(orgUnitId)
  const sql = getDb()
  return sql<RoleAssignmentHistory[]>`
    SELECT rah.* FROM role_assignment_history rah
    JOIN committee_roles cr ON cr.id = rah.role_id
    WHERE cr.org_unit_id = ${orgUnitId}
    ORDER BY rah.created_at DESC
  `
}
