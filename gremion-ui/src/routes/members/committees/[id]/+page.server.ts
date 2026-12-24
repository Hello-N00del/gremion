// src/routes/members/committees/[id]/+page.server.ts
import type { PageServerLoad } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { listOrgUnitMembers, isMemberOf } from '$lib/server/governance/org-units-db'
import { loadOrgSchema } from '$lib/server/governance/org-schema'
import { listRoles, listHistory, getActiveAssignment } from '$lib/server/governance/governance-db'
import { getResources } from '$lib/server/governance/provisioning/ledger'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { m } from '$lib/i18n/paraglide/messages.js'
import { ASSIGNED_BY_ERASED } from '$lib/server/roster/view'
import { rosterControls } from '../roster-controls.server'
import { groupMemberSetting } from '$lib/server/members-admin/terms'
import { markNamesakes } from '$lib/server/members/person-mark'

// The label the customer's kind catalogue gives this unit's kind, for the page's running text
// ("Fachbereich löschen"). Only a name: a catalogue that cannot be read leaves the page with the
// standard names, and the failure is logged as a summary (a database error carries query values).
async function catalogLabelOf(kind: string | null | undefined): Promise<string | null> {
  if (!kind) return null
  try {
    const schema = await loadOrgSchema()
    return schema.kinds[kind]?.label ?? null
  } catch (err) {
    console.warn(`committee page: kind catalogue not read (${err instanceof Error ? err.name : 'error'})`)
    return null
  }
}

export const load: PageServerLoad = async ({ params, locals, parent }) => {
  const { committee } = await parent() // an OrgUnit, supplied by the layout
  const session = await locals.auth()
  const user = session!.user as SessionUser

  const [members, roles, history, resources] = await Promise.all([
    listOrgUnitMembers(params.id),
    listRoles(params.id),
    listHistory(params.id),
    getResources(params.id)
  ])

  const rolesWithAssignment = await Promise.all(
    roles.map(async (r) => ({ ...r, currentAssignment: await getActiveAssignment(r.id) }))
  )

  const isMember = await isMemberOf(params.id, user.id)
  const isAdmin = hasRole(user.roles, Role.CouncilAdmin)
  const kindCatalogLabel = await catalogLabelOf(committee.kind)
  // Set only when the roster is in the kernel: the page then shows its new elements.
  const controls = await rosterControls(user.id, params.id)
  // what the ordinary members of a group may do, for a person who manages this committee's roles
  const groupSetting = controls?.editRoles ? await groupMemberSetting(params.id) : null

  const memberIds = members.map((m) => m.user_keycloak_id)
  const assignedIds = rolesWithAssignment
    .map((r) => r.currentAssignment?.user_keycloak_id)
    .filter((id): id is string => !!id)
  const allIds = [...new Set([...memberIds, ...assignedIds])]

  // Names are resolved live from Keycloak — never cached in the DB (GDPR §7).
  const userMap: Record<string, string> = {}
  // the ids the directory answered: only their names can be namesakes, never a text that stands in for one
  const answered: string[] = []
  await Promise.allSettled(
    allIds.map(async (id) => {
      // an erased person has no account: a marker, never a lookup and never an id
      if (id === ASSIGNED_BY_ERASED) {
        userMap[id] = m['api.deletedMember']()
        return
      }
      try {
        const kcUser = await getKeycloakAdminClient(locals.tenant).getUser(id)
        userMap[id] = [kcUser.firstName, kcUser.lastName].filter(Boolean).join(' ') || kcUser.username
        answered.push(id)
      } catch {
        userMap[id] = controls ? m['members.admin.committee.person_unknown']() : id
      }
    })
  )
  for (const [id, label] of markNamesakes(answered.map((id) => ({ subject: id, name: userMap[id]! })))) userMap[id] = label

  return {
    committee,
    members: members.map((m) => ({ ...m, displayName: userMap[m.user_keycloak_id] ?? m.user_keycloak_id })),
    roles: rolesWithAssignment.map((r) => ({
      ...r,
      currentAssignment: r.currentAssignment
        ? { ...r.currentAssignment, displayName: userMap[r.currentAssignment.user_keycloak_id] ?? r.currentAssignment.user_keycloak_id }
        : null
    })),
    history: history.map((h) => ({
      ...h,
      user_keycloak_id: h.user_keycloak_id === null
        ? m['api.deletedMember']()
        : (isMember || isAdmin) ? (userMap[h.user_keycloak_id] ?? h.user_keycloak_id) : '[redacted]'
    })),
    resources: resources.map((r) => ({
      subsystem: r.subsystem, status: r.status, last_error: r.last_error, updated_at: r.updated_at
    })),
    user, isAdmin, kindCatalogLabel,
    ...(controls ? { roster: 'kernel' as const, rights: controls } : {}),
    ...(groupSetting ? { groupSetting } : {})
  }
}
