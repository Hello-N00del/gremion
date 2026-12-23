import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { getDb } from '$lib/server/db'
import {
  getActiveAssignment, getRoleInUnit, replaceAssignment, scheduleNotifications
} from '$lib/server/governance/governance-db'
import { listOrgUnitMembers } from '$lib/server/governance/org-units-db'
import { reconcileUserRoleGroups } from '$lib/server/governance/role-group-reconcile'
import { electionBelongsToUnit, holderRefusal } from '$lib/server/governance/holder-checks'
import { forbidden, recordNewAudit, refuse, rosterSource, sourceUnreadable, withWarnings, writeFailure } from '$lib/server/governance/committee-route'
import { ASSIGNED_BY_ERASED } from '$lib/server/roster/view'
import { errorToken } from '$lib/server/roster/error-token'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { malformedIdResponse } from '$lib/server/governance/route-ids'

/** Is the day after the database's current date (the date the roster judges a start by)? Null when that cannot be read: the act is done either way. */
async function startsLater(day: string): Promise<boolean | null> {
  try {
    const rows = (await getDb()`SELECT ${day}::date > current_date AS later`) as unknown as { later: boolean }[]
    return rows[0]?.later === true
  } catch (err) {
    console.error(`[governance/roles/assign] the start day could not be compared with today (${errorToken(err)})`)
    return null
  }
}

const assignSchema = z.object({
  userKeycloakId: z.string().min(1),
  startDate: z.string().date(),
  endDate: z.string().date(),
  heliosElectionId: z.string().nullable().default(null)
})

// Giving an office is ONE step (replaceAssignment): in kernel mode the holder before and the holder after change in one kernel write, so a refusal
// (same_day_restart, a fresh login, self_grant) leaves the old holder exactly as he was. After a refusal NOTHING app-side happens: no group
// reconcile, no notification, no audit entry of success. In kernel mode the holder must be an active member of the committee (holder_not_member),
// an elected office takes an elected member only (holder_not_elected) and a Helios election must be an election of this committee
// (election_unknown). App mode takes any Keycloak id and any election text.
export const POST: RequestHandler = async (event) => {
  const { params, request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id, params.roleId)
  if (malformedId) return malformedId
  if (!(await checkRight(event, user, { right: 'idt.membership.manage', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/[id]/roles/[roleId]/assign/+server.ts#POST:POST:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const body = await request.json()
  const parsed = assignSchema.safeParse(body)
  if (!parsed.success) {
    return json(
      { success: false, error: parsed.error.issues.map((i) => i.message).join(', ') },
      { status: 400 }
    )
  }

  // The role must belong to the committee in the path: that is the committee
  // whose members are notified below.
  const role = await getRoleInUnit(params.id, params.roleId)
  if (!role) {
    return json({ success: false, error: 'Not found' }, { status: 404 })
  }

  const source = await rosterSource()
  if (source === null) return sourceUnreadable()

  // Who may hold the office, in kernel mode (before anything is written)
  const members = await listOrgUnitMembers(params.id)
  if (source === 'kernel') {
    const refusal = holderRefusal(role, parsed.data.userKeycloakId, members)
    if (refusal) return refuse(refusal, 422)
    if (parsed.data.heliosElectionId !== null && !(await electionBelongsToUnit(parsed.data.heliosElectionId, params.id))) {
      return refuse('election_unknown', 422)
    }
  }

  const existing = await getActiveAssignment(params.roleId)
  let assignment
  try {
    assignment = await replaceAssignment(existing, {
      roleId: params.roleId,
      userKeycloakId: parsed.data.userKeycloakId,
      startDate: new Date(parsed.data.startDate),
      endDate: new Date(parsed.data.endDate),
      assignedByKeycloakId: user.id,
      heliosElectionId: parsed.data.heliosElectionId
    })
  } catch (err) {
    const failure = writeFailure(err)
    if (failure) return failure
    throw err
  }

  // Per design decision D4: roles and membership are independent.
  // Assigning a role no longer silently joins the user to the Keycloak group.
  // Membership is managed explicitly through the member panel / orchestrator.

  // #410 FIN-2 (B2): module-declared FLAT-group grants for this role (e.g. the
  // finance officer roles → ref-finanzen*). Distinct from D4 above — these are
  // module AUTHZ function groups, not the org-unit membership group. Best-effort
  // (idempotent KC PUT/DELETE): a KC hiccup must not fail the created assignment;
  // the next mutation (or a seed re-run) converges it.
  //
  // Audit 420 (item 1): the grant used to be ADD-ONLY, so when a role changed
  // hands the OUTGOING holder kept ref-finanzen* — hence finance authz — forever
  // (authz is derived at request time from the KC `groups` claim: scope.ts
  // hasFinanceGroup / group-helpers.ts). reconcileUserRoleGroups (role-group-
  // reconcile.ts) now sets each affected user's auto-managed groups to exactly
  // what their remaining active assignments derive — reconciling the incoming
  // holder covers assign/re-assign; reconciling a DIFFERENT outgoing holder
  // covers unassign (a user who still holds the group via another live
  // assignment keeps it — no over-revoke — and a manually-assigned group like
  // -belege, outside the auto-managed universe, is never touched).
  // TASK-206-A review round 2: a failed cleanup is REPORTED in the response
  // (groupsReconciled: false), like revoke — the outgoing holder's removal is
  // the security-relevant half and must not end in a silent 201.
  //
  // A start in the FUTURE (kernel mode): the old holder holds until the day before, the new one is not held yet, and the reconcile below reads the
  // tenures held NOW: the groups of neither person change today. Nothing reconciles on the start day (a named residual).
  // The erasure marker of a holder whose person was erased is no subject: it is never passed to the reconcile.
  let groupsReconciled = true
  const summary = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))
  try {
    const kc = getKeycloakAdminClientForCurrentTenant()
    const groupIdByName = new Map((await kc.listGroups()).map((g) => [g.name, g.id]))
    // Outgoing holder FIRST, in its own guard: the revoke is the security-
    // relevant half, so a failure reconciling the incoming holder (e.g. a KC
    // 404 on a never-validated user id) must never skip it.
    // The just-archived assignment is already gone, so reconciling a different
    // outgoing holder sees only what they still hold. A renewal of the SAME user
    // needs no second reconcile — the incoming call below covers them.
    if (existing && existing.user_keycloak_id !== ASSIGNED_BY_ERASED && existing.user_keycloak_id !== parsed.data.userKeycloakId) {
      try {
        await reconcileUserRoleGroups(existing.user_keycloak_id, kc, groupIdByName)
      } catch (err) {
        groupsReconciled = false
        console.error('[governance/roles/assign] outgoing-holder reconcile failed:', summary(err))
      }
    }
    await reconcileUserRoleGroups(parsed.data.userKeycloakId, kc, groupIdByName)
  } catch (err) {
    groupsReconciled = false
    console.error('[governance/roles/assign] flat-group reconcile failed:', summary(err))
  }

  const memberIds = members.map((m) => m.user_keycloak_id)
  await scheduleNotifications(assignment, [parsed.data.userKeycloakId, ...memberIds])

  // The acts: the holder before ends (only when somebody held it), the office is given. Ids and a result code only. In kernel mode a start on a
  // later day leaves the holder in office until then: the end is recorded as `scheduled`, and as `start_unread` when the day could not be
  // compared. In app mode the holder is archived at once.
  if (existing) {
    const later = source === 'kernel' ? await startsLater(parsed.data.startDate) : false
    const ended = later === null ? 'start_unread' : later ? 'scheduled' : 'replaced'
    await recordNewAudit({ userId: user.id, field: 'office.end', oldValue: null, newValue: `${params.id}:${params.roleId}:${existing.user_keycloak_id}:${ended}` })
  }
  await recordNewAudit({ userId: user.id, field: 'office.assign', oldValue: null, newValue: `${params.id}:${params.roleId}:${parsed.data.userKeycloakId}:ok` })

  return json(withWarnings({ success: true, data: assignment, groupsReconciled }), { status: 201 })
}
