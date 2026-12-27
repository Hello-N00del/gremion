// src/routes/api/governance/committees/[id]/roles/[roleId]/revoke/+server.ts
// #320 Phase 3 / INV-3 recall: the contestability/recall channel. Recalling a
// mandate is a recorded, attributable governance act — revokeMandate archives
// the assignment as 'recalled' and appends the 'mandate.revoked' audit act in
// ONE transaction. Afterwards the revoked holder's flat-Keycloak-group grants
// are reconciled through the SAME role-group-reconcile module the assign route
// uses (audit 420: single reconcile decision, no duplicated add/revoke logic),
// best-effort — a KC hiccup never un-does the committed recall.
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import {
  getActiveAssignment, getRoleInUnit, revokeMandate, UnarchivableAssignmentError
} from '$lib/server/governance/governance-db'
import { reconcileUserRoleGroups } from '$lib/server/governance/role-group-reconcile'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { malformedIdResponse } from '$lib/server/governance/route-ids'
import { forbidden, recordNewAudit, withWarnings, writeFailure } from '$lib/server/governance/committee-route'
import { ASSIGNED_BY_ERASED } from '$lib/server/roster/view'
import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'

// INV-3: a recall is only valid WITH a recorded free-text reason.
const revokeSchema = z.object({
  reason: z.string().trim().min(1, 'reason is required').max(4000, 'reason is too long')
})

export const POST: RequestHandler = async (event) => {
  const { params, request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id, params.roleId)
  if (malformedId) return malformedId
  if (!(await checkRight(event, user, { right: 'idt.membership.manage', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/[id]/roles/[roleId]/revoke/+server.ts#POST:POST:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  const signInAgain = requireRecentSignIn(locals)
  if (signInAgain) return signInAgain
  const body = await request.json()
  const parsed = revokeSchema.safeParse(body)
  if (!parsed.success) {
    return json(
      { success: false, error: parsed.error.issues.map((i) => i.message).join(', ') },
      { status: 400 }
    )
  }

  // The role must belong to the committee in the path, whatever its assignments.
  if (!(await getRoleInUnit(params.id, params.roleId))) {
    return json({ success: false, error: 'Not found' }, { status: 404 })
  }

  const assignment = await getActiveAssignment(params.roleId)
  if (!assignment) {
    return json({ success: false, error: 'No active assignment for this role' }, { status: 404 })
  }

  try {
    await revokeMandate(assignment, parsed.data.reason, user.id, params.id)
  } catch (err) {
    // An assignment with NULL start/end dates cannot be archived (migration
    // 010 vs history NOT NULL) — a data-shape conflict, not a server fault.
    if (err instanceof UnarchivableAssignmentError) {
      return json({ success: false, error: err.message }, { status: 409 })
    }
    // a refusal of the kernel (a fresh login, unit_scope): nothing was ended and nothing happens here either
    const failure = writeFailure(err)
    if (failure) return failure
    throw err
  }

  // Recall committed — now converge the revoked holder's auto-managed flat
  // groups (audit 420). The recorded recall stands either way, but a failed
  // cleanup is REPORTED (TASK-206-A review): a recalled holder usually sees no
  // further mutation, so "the next one converges it" may never happen, and the
  // admin has to know the holder may still carry module groups.
  // The erasure marker of an erased holder is no subject: it is never passed to the reconcile.
  let groupsReconciled = true
  try {
    const kc = getKeycloakAdminClientForCurrentTenant()
    if (assignment.user_keycloak_id !== ASSIGNED_BY_ERASED) await reconcileUserRoleGroups(assignment.user_keycloak_id, kc)
  } catch (err) {
    groupsReconciled = false
    console.error(
      '[governance/roles/revoke] flat-group reconcile failed after the recall was recorded:',
      err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    )
  }

  // `mandate.revoked` (written by revokeMandate) carries the reason; this is the act's own entry: ids and a result code only
  await recordNewAudit({ userId: user.id, field: 'office.end', oldValue: null, newValue: `${params.id}:${params.roleId}:${assignment.user_keycloak_id}:recalled` })
  return json(withWarnings({ success: true, groupsReconciled }), { status: 200 })
}
