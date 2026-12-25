// src/routes/api/governance/committees/[id]/members/+server.ts
import { json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { listOrgUnitMembers, getOrgUnit, isMemberOf } from '$lib/server/governance/org-units-db'
import { canSeeOrgUnit, seesAllGovernance } from '$lib/server/governance/visibility'
import { administersMembersOf, nameFor } from '$lib/server/members/address'
import { addMember } from '$lib/server/governance/provisioning/orchestrator'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { malformedIdResponse } from '$lib/server/governance/route-ids'
import { forbidden, recordAudit, recordNewAudit, rosterSource, sourceUnreadable, withWarnings, writeFailure } from '$lib/server/governance/committee-route'
import { participationKindOf } from '$lib/server/roster/mapping'
import { actorSubject } from '$lib/server/roster/write-fence'
import { m } from '$lib/i18n/paraglide/messages.js'

const addMemberSchema = z.object({
  userKeycloakId: z.string().min(1),
  membershipType: z.enum(['elected', 'unelected', 'employee']).default('unelected'),
  termStart: z.string().date().nullable().default(null),
  termEnd: z.string().date().nullable().default(null),
  // the vote is given or withheld on purpose: kernel mode requires it (the page sends none yet, see POST), and a vote given to an existing member names its basis
  voting: z.boolean().optional(),
  basis: z.object({
    kind: z.enum(['election', 'decision', 'paper']),
    ref: z.string().uuid().optional(),
    note: z.string().max(500).optional()
  }).optional()
})

export const GET: RequestHandler = async (event) => {
  const { params, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  // legacy-or-can, not with-roster: a person who reads today still reads in both modes (an unplaced realm member would lose the read under can() alone)
  if (!(await checkRight(event, user, { right: 'idt.members.view', scope: { unit: params.id }, legacy: Role.Member, site: 'gremion-ui/src/routes/api/governance/committees/[id]/members/+server.ts#GET:GET:1', module: 'kernel', mode: 'legacy-or-can' }))) {
    return forbidden()
  }
  // R29-F104-KTWIN (kernel twin of F1-FIX-04 / S3#33, operator decision D-3):
  // the unit must be visible to the caller (a committee_only unit only to its
  // members and CouncilAdmins), and an email address goes only to the person
  // themself and to whoever administers this committee's people (data
  // minimisation, DSGVO Art. 5(1)(c); lib/server/members/address.ts). The 404
  // for a hidden unit matches the one for a missing unit, so its existence does
  // not leak.
  const unit = await getOrgUnit(params.id)
  if (!unit) return json({ success: false, error: 'Not found' }, { status: 404 })
  const isUnitMember = seesAllGovernance(user) ? false : await isMemberOf(params.id, user.id)
  if (!canSeeOrgUnit(user, unit, isUnitMember)) {
    return json({ success: false, error: 'Not found' }, { status: 404 })
  }
  const administers = await administersMembersOf(user, params.id)
  const members = await listOrgUnitMembers(params.id)
  const kc = getKeycloakAdminClient(locals.tenant)
  const enriched = await Promise.all(
    members.map(async (m) => {
      try {
        const u = await kc.getUser(m.user_keycloak_id)
        // a reader who is not told the address is not told a user name that is one either
        const mayRead = administers || m.user_keycloak_id === user.id
        const name = nameFor(u, m.user_keycloak_id, mayRead)
        return { ...m, email: mayRead ? u.email : null, name }
      } catch {
        return { ...m, email: null, name: null }
      }
    })
  )
  return json({ success: true, data: enriched })
}

export const POST: RequestHandler = async (event) => {
  const { params, request, locals } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  if (!user) return forbidden()
  const malformedId = malformedIdResponse(params.id)
  if (malformedId) return malformedId
  if (!(await checkRight(event, user, { right: 'idt.membership.manage', scope: { unit: params.id }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/api/governance/committees/[id]/members/+server.ts#POST:POST:1', module: 'kernel', mode: 'with-roster' }))) {
    return forbidden()
  }
  if (!(await getOrgUnit(params.id))) {
    return json({ success: false, error: 'Not found' }, { status: 404 })
  }
  const parsed = addMemberSchema.safeParse(await request.json())
  if (!parsed.success) {
    return json({ success: false, error: parsed.error.issues.map((i) => i.message).join(', ') }, { status: 400 })
  }
  const { userKeycloakId, membershipType, termStart, termEnd, voting, basis } = parsed.data
  if ((await rosterSource()) === null) return sourceUnreadable()
  // what the act changes: read before it
  const before = (await listOrgUnitMembers(params.id)).find((x) => x.user_keycloak_id === userKeycloakId)
  let report
  try {
    // `requireExplicit`: in kernel mode the vote is given on purpose (voting_required) and a term that ended before today is refused (term_end_past),
    // both decided behind the roster lock on the source read fresh there. In app mode a missing flag keeps today's meaning (a new member votes, an
    // existing one keeps the stored flag).
    report = await addMember(params.id, userKeycloakId, membershipType, termStart, termEnd, undefined, {
      requireExplicit: true,
      ...(voting !== undefined ? { voting } : {}),
      ...(basis ? { basis } : {})
    })
  } catch (err) {
    const failure = writeFailure(err)
    if (failure) return failure
    throw err
  }
  // The audit of the act (ids and a result code, never an address): the placement, and the vote where it is given or changed. The placement of
  // oneself as a non-voting helper is audited by the roster port (`member.place`, result `self`) in kernel mode: no second entry here.
  const source = await rosterSource()
  const selfPlacedByPort = source === 'kernel' && !before && voting === false && actorSubject() === userKeycloakId && participationKindOf(membershipType, false).kind === 'non_voting_helper'
  if (!selfPlacedByPort) {
    await recordAudit(source, { userId: user.id, field: 'member.place', oldValue: null, newValue: `${params.id}:${userKeycloakId}:${report.overall}` })
  }
  if (voting !== undefined && (before ? before.voting !== voting : voting)) {
    await recordNewAudit({ userId: user.id, field: 'member.voting.set', oldValue: null, newValue: `${params.id}:${userKeycloakId}:${voting ? 'granted' : 'withdrawn'}` })
  }
  // K2#7: the member row exists, but a subsystem (Keycloak group, Matrix room, ...)
  // failed to follow. That is not a success; answer 207 success:false like the
  // committee DELETE does, with the report so the UI can say what is missing.
  if (report.overall !== 'ok') {
    return json(
      withWarnings({
        success: false,
        error: m['api.memberCreatedButProvisioning'](),
        data: { report },
      }),
      { status: 207 },
    )
  }
  return json(withWarnings({ success: true, data: { report } }), { status: 201 })
}
