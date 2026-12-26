// src/routes/members/committees/[id]/+page.server.ts
import type { PageServerLoad } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { listOrgUnitMembers, listOrgUnits, isMemberOf } from '$lib/server/governance/org-units-db'
import { loadOrgSchema } from '$lib/server/governance/org-schema'
import { listRoles, listHistory, getActiveAssignment } from '$lib/server/governance/governance-db'
import { getResources } from '$lib/server/governance/provisioning/ledger'
import { countPublishedProtocols } from '$lib/server/protocols/protocol-db'
import { folderOffer } from '$lib/server/governance/committee-folder'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { m } from '$lib/i18n/paraglide/messages.js'
import { ASSIGNED_BY_ERASED } from '$lib/server/roster/view'
import { rosterControls, structureManaged } from '../roster-controls.server'
import { moveTargets } from '$lib/governance/move-targets'
import { groupMemberSetting } from '$lib/server/members-admin/terms'
import { markNamesakes } from '$lib/server/members/person-mark'
import { administersMembersOf, nameFor } from '$lib/server/members/address'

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

// Where this committee can be moved, for a person who manages its structure. The server asks for that right over the new parent too, so only such
// units are offered, beside the parent it has, and no other unit's name is sent. null: that parent is the only choice, or the units or the kind
// catalogue cannot be read (logged by the error's name only).
async function moveParentsOf(userId: string, unit: { id: string; parent_id: string }): Promise<Array<{ id: string; name: string }> | null> {
  try {
    const [units, rules] = await Promise.all([listOrgUnits(), loadOrgSchema()])
    const others = moveTargets(units, rules, unit.id).filter((u) => u.id !== unit.parent_id)
    const managed = new Set((await structureManaged(userId, others)).map((u) => u.id))
    if (managed.size === 0) return null
    return units.filter((u) => u.id === unit.parent_id || managed.has(u.id)).map(({ id, name }) => ({ id, name }))
  } catch (err) {
    console.warn(`committee page: move choices not read (${err instanceof Error ? err.name : 'error'})`)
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
  const moveParents = controls?.editStructure && committee.parent_id
    ? await moveParentsOf(user.id, { id: params.id, parent_id: committee.parent_id })
    : null

  // for who may edit the committee: how many published minutes a change of its visibility reaches
  const mayEdit = controls ? controls.editStructure : isAdmin
  const publishedMinutes = mayEdit ? await countPublishedProtocols(params.id) : undefined

  // a button for the files folder, where the committee has none and the person may manage its structure
  const folder = await folderOffer(locals, committee, resources, mayEdit)

  const memberIds = members.map((m) => m.user_keycloak_id)
  const assignedIds = rolesWithAssignment
    .map((r) => r.currentAssignment?.user_keycloak_id)
    .filter((id): id is string => !!id)
  const allIds = [...new Set([...memberIds, ...assignedIds])]

  // Names are resolved live from Keycloak — never cached in the DB (GDPR §7).
  // A user name that is an address is a name only for who may read the address (lib/server/members/address.ts).
  const administers = await administersMembersOf(user, params.id)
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
        userMap[id] = nameFor(kcUser, id, administers || id === user.id)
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
      subsystem: r.subsystem, status: r.status, updated_at: r.updated_at,
      // the error text can name a person's account: only for who is shown it
      last_error: isAdmin ? r.last_error : null,
      // whether the room, folder or group exists; its id stays on the server
      made: r.external_id !== null
    })),
    user, isAdmin, kindCatalogLabel,
    ...(controls ? { roster: 'kernel' as const, rights: controls } : {}),
    ...(groupSetting ? { groupSetting } : {}),
    ...(moveParents ? { moveParents } : {}),
    ...(folder ? { folder } : {}),
    ...(publishedMinutes === undefined ? {} : { publishedMinutes })
  }
}
