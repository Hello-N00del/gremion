import { error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { listOrgUnitMembers } from '$lib/server/governance/org-units-db'
import { requireCommitteeId, requireProtocolId } from '$lib/server/governance/route-ids'
import { getKeycloakAdminClient, KcAdminError } from '$lib/server/keycloak-admin'
import { hasRole, Role } from '$lib/auth'
import { evaluateApprover, listOtherEligible } from '$lib/governance/protocol-approval'
import { canDeleteDraft, canWithdrawSubmission } from '$lib/governance/protocol-lifecycle'
import { m } from '$lib/i18n/paraglide/messages.js'
import { seesAllGovernance } from '$lib/server/governance/visibility'
import { administersMembersOf, nameFor } from '$lib/server/members/address'

type AttendanceStatus = 'present' | 'absent' | 'excused'

/** What a member sees for a person whose name cannot be read: never the raw Keycloak id. */
const unknownName = (): string => m['status.unknown']()
type NameLookup = 'roster' | 'submitter' | 'approver'

interface RosterAttendance {
  user_id: string
  status: AttendanceStatus
  displayName: string
}

export const load: PageServerLoad = async ({ params, fetch, locals, parent }) => {
  const user = locals.user
  if (!user) throw error(401, 'Unauthenticated')
  // R29-F104-KTWIN (D-3): the committee layout holds the visibility gate for the
  // URL unit. Await it BEFORE any read: on a __data.json request that skips the
  // layout, only parent() makes its 404 abort this load before the roster read.
  await parent()
  // Malformed ids name nothing: 404 here, not the API's 400 and never a driver 500.
  requireCommitteeId(params.id)
  requireProtocolId(params.protocolId)

  const res = await fetch(`/api/protocols/${params.protocolId}`)
  if (!res.ok) throw error(res.status, m['api.minutesNotFound']())
  const answer = await res.json()
  const { protocol, attendance, resolutions, actionItems } = answer
  // R29-F104-KTWIN (D-3): the roster below is read by the URL's committee id,
  // so the protocol must belong to that committee. Otherwise a readable protocol
  // of one unit would carry another unit's roster (the layout gate judges the
  // URL unit, the /api/protocols/[id] gate judges the protocol's).
  if (protocol?.committee_id !== params.id) throw error(404, m['api.minutesNotFound']())

  // INV-5 attendance capture: merge the committee ROSTER (org_unit_members) with
  // whatever attendance has been recorded so far, so every member appears as a
  // chip — even before anyone touched their status (left join: roster ⟕
  // protocol_attendance, default 'absent'). Voting members feed the quorum count;
  // non-voting members (sachkundige Bürger, §3.5(d)) are listed separately as
  // 'beratend (nicht stimmberechtigt)' and never count toward quorum.
  const members = await listOrgUnitMembers(params.id)

  const recorded = new Map<string, AttendanceStatus>(
    (attendance as { user_keycloak_id: string; status: AttendanceStatus }[]).map((a) => [
      a.user_keycloak_id,
      a.status,
    ]),
  )

  // Names are resolved live from Keycloak — never cached in the DB (GDPR §7).
  // One resolver serves the roster and the submitter / approver record: a name, or
  // the catalogue's unknown-name when it cannot be read (never the raw id). A failed lookup is logged
  // once per person with its kind and status, never a message body or a token.
  const kc = getKeycloakAdminClient(locals.tenant)
  // A user name that is an address is a name only for who may read the address (lib/server/members/address.ts).
  // A committee's administrator administers its people only: who submitted or approved can be somebody else.
  const administers = await administersMembersOf(user, params.id)
  const administersAll = seesAllGovernance(user)
  const roster = new Set(members.map((m) => m.user_keycloak_id))
  const nameMap: Record<string, string> = {}
  const unresolved = new Set<string>()
  const resolveName = async (id: string, lookup: NameLookup): Promise<string> => {
    if (nameMap[id]) return nameMap[id]
    if (unresolved.has(id)) return unknownName()
    try {
      const u = await kc.getUser(id)
      const name = nameFor(u, id, administersAll || id === user.id || (administers && roster.has(id)))
      if (!name) throw new Error('empty name')
      nameMap[id] = name
      return name
    } catch (e) {
      unresolved.add(id)
      const kind = e instanceof KcAdminError ? `status ${e.status}` : e instanceof Error ? e.name : 'unknown'
      console.warn(`[protocol-page] name lookup failed (${lookup}) for user ${id}: ${kind}`)
      return unknownName()
    }
  }
  await Promise.allSettled(members.map((m) => resolveName(m.user_keycloak_id, 'roster')))

  const toEntry = (m: (typeof members)[number]): RosterAttendance => ({
    user_id: m.user_keycloak_id,
    status: recorded.get(m.user_keycloak_id) ?? 'absent',
    displayName: nameMap[m.user_keycloak_id] ?? unknownName(),
  })

  const votingAttendance = members.filter((m) => m.voting).map(toEntry)
  const advisoryAttendance = members.filter((m) => !m.voting).map(toEntry)

  // INV-5 quorum (preset rule): a strict majority of eligible VOTING members must
  // be present. Mirrors getQuorumContext's `present*2 > eligible`; surfaced before
  // publish as the quorum pill.
  const eligibleVotingCount = votingAttendance.length
  const presentVotingCount = votingAttendance.filter((e) => e.status === 'present').length
  const quorum = {
    eligibleVotingCount,
    presentVotingCount,
    quorate: eligibleVotingCount > 0 && presentVotingCount * 2 > eligibleVotingCount,
  }

  // Two-person publish: who submitted and who approved (names live from Keycloak, never
  // stored), whether THIS viewer may approve, and whether anybody else could. The publish
  // route decides with the same function; the page only reflects the answer.
  const nameOf = (id: string | null | undefined, lookup: NameLookup): Promise<string | null> =>
    id ? resolveName(id, lookup) : Promise.resolve(null)
  const isAdmin = hasRole(user.roles, Role.CouncilAdmin)
  const votingMemberIds = members.filter((m) => m.voting).map((m) => m.user_keycloak_id)
  const verdict = evaluateApprover(protocol, {
    userId: user.id,
    isAdmin,
    isVotingMember: votingMemberIds.includes(user.id),
  })
  let otherEligibleCount: number | null = null
  let eligibleApprovers: { name: string; roles: ('admin' | 'voting')[] }[] | null = null
  let unnamedApprovers = 0
  if (protocol.status === 'submitted') {
    try {
      // hasRole() counts an IT admin as a council admin too, so both roles' holders may approve.
      const [council, it] = await Promise.all([
        kc.listRealmRoleMembers(Role.CouncilAdmin),
        kc.listRealmRoleMembers(Role.ITAdmin),
      ])
      const admins = [...council, ...it].filter((a) => a.enabled)
      const others = listOtherEligible(
        protocol,
        admins.map((a) => a.id),
        votingMemberIds,
      )
      otherEligibleCount = others.length
      // Who they are, for the page: a real name (first and last name) or nothing. The roster's
      // names are already shown to this viewer; for an admin outside the roster only the
      // first and last name of the role list is used, never the account name, which can be an
      // e-mail address. A person without a usable name is only counted.
      const realName = (u: { firstName?: string; lastName?: string } | undefined): string | null => {
        const name = [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim()
        return name && !name.includes('@') ? name : null
      }
      const adminById = new Map(admins.map((a) => [a.id, a]))
      const named: { name: string; roles: ('admin' | 'voting')[] }[] = []
      for (const o of others) {
        const rosterName = nameMap[o.id]
        const name = rosterName && !rosterName.includes('@') ? rosterName : realName(adminById.get(o.id))
        if (name) named.push({ name, roles: [...o.roles] })
        else unnamedApprovers++
      }
      eligibleApprovers = named
    } catch {
      // Keycloak unreachable: the page makes no claim about other approvers.
      otherEligibleCount = null
      eligibleApprovers = null
      unnamedApprovers = 0
    }
  }
  // Delete a draft / take a submission back: the routes decide with the same functions.
  const lifecycleActor = { userId: user.id, isAdmin }
  const approval = {
    canApprove: protocol.status === 'submitted' && verdict.ok,
    refusal: verdict.ok ? null : verdict.reason,
    otherEligibleCount,
    eligibleApprovers,
    unnamedApprovers,
    canWithdraw: canWithdrawSubmission(protocol, lifecycleActor).ok,
    canDelete: canDeleteDraft(protocol, lifecycleActor).ok,
    submitted: protocol.submitted_by
      ? { name: await nameOf(protocol.submitted_by, 'submitter'), at: protocol.submitted_at as string | null }
      : null,
    approved: protocol.approved_by
      ? { name: await nameOf(protocol.approved_by, 'approver'), at: protocol.approved_at as string | null }
      : null,
  }

  let wopiToken: { editorUrl: string; tokenTtl: number } | null = null
  if (protocol.status === 'draft') {
    const tokenRes = await fetch(`/api/protocols/${params.protocolId}/wopi-token`)
    if (tokenRes.ok) wopiToken = await tokenRes.json()
  }

  const pendingRes = await fetch(`/api/protocols?committeeId=${params.id}&status=submitted`)
  const pendingRaw = pendingRes.ok ? (await pendingRes.json()).protocols : []
  const pendingApprovals = pendingRaw.filter((p: { id: string }) => p.id !== params.protocolId)

  return {
    protocol,
    attendance: votingAttendance,
    advisoryAttendance,
    quorum,
    resolutions,
    actionItems,
    wopiToken,
    approval,
    pendingApprovals,
    committeeId: params.id,
    // only for a reader of the internal part: the answer has no such field for anybody else
    ...('internalPart' in answer ? { internalPart: answer.internalPart as string | null } : {}),
    ...(answer.internalPartUnavailable === true && { internalPartUnavailable: true }),
  }
}
