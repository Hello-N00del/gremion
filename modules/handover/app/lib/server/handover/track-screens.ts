// modules/handover/app/lib/server/handover/track-screens.ts
//
// What the track screens' loads share: the gate on the person with refusals turned into page errors, and the
// narrowing of the leaf's tracks and sections to what a screen shows (handover/track-card.ts), with the
// kernel's CURRENT names for the offices a track is bound to. The leaf stores ids only; the names are read here
// at load time, so a renamed office shows its new name and a deleted one shows as gone.
import { error, isHttpError } from '@sveltejs/kit'
import { Role, hasRole } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { errorLabel } from '$lib/handover/meta'
import { getDb } from '$lib/server/db'
import { listOrgUnits } from '$lib/server/governance/org-units-db'
import type { RoleOption, SectionCard, TrackCard, UnitOption } from '$lib/handover/track-card'
import type { SectionView, TrackView } from './backend/tracks-client'
import { failure } from './tracks-route'
import type { TracksUser } from './tracks-service'

/**
 * Runs a screen load for the signed-in member in `locals`. 403 for anyone else, nothing read. A refusal of the
 * service or the leaf becomes the page error of the same status (an outage is a 503, never a 500); an error the
 * load raised itself (error(404)) passes through; anything else is a bug and is not swallowed.
 */
export async function screenLoad<T>(locals: App.Locals, run: (user: TracksUser) => Promise<T>): Promise<T> {
  const session = await locals.auth()
  const user = session?.user as SessionUser
  if (!user || !hasRole(user.roles, Role.Member)) throw error(403, 'Forbidden')
  try {
    return await run({ id: user.id, roles: user.roles })
  } catch (err) {
    if (isHttpError(err)) throw err
    const answer = failure(err)
    if (answer) {
      const body = (await answer.json().catch(() => ({}))) as { error?: unknown }
      // the page shows this message as it is: the catalogue text of the code (in the person's language), never the code
      throw error(answer.status as 403 | 404 | 422 | 502 | 503, errorLabel(typeof body.error === 'string' ? body.error : 'handover_unavailable'))
    }
    throw err
  }
}

interface KernelNames {
  /** role id -> its current name and the unit it sits in */
  roles: ReadonlyMap<string, { name: string; orgUnitId: string }>
  /** unit id -> its current name */
  units: ReadonlyMap<string, string>
}

async function kernelNames(tracks: readonly TrackView[]): Promise<KernelNames> {
  const roleIds = [...new Set(tracks.flatMap((t) => t.bindings.flatMap((b) => (b.kind === 'role' && b.roleId ? [b.roleId] : []))))]
  const roles = new Map<string, { name: string; orgUnitId: string }>()
  if (roleIds.length > 0) {
    const sql = getDb()
    const rows = await sql<{ id: string; name: string; org_unit_id: string }[]>`SELECT id, name, org_unit_id FROM committee_roles WHERE id IN ${sql(roleIds)}`
    for (const r of rows) roles.set(r.id, { name: r.name, orgUnitId: r.org_unit_id })
  }
  const units = new Map<string, string>()
  if (tracks.some((t) => t.bindings.length > 0)) for (const u of await listOrgUnits()) units.set(u.id, u.name)
  return { roles, units }
}

/** The tracks as cards, each binding with the kernel's current names. */
export async function toTrackCards(tracks: readonly TrackView[]): Promise<TrackCard[]> {
  const names = await kernelNames(tracks)
  return tracks.map((t) => ({
    id: t.id,
    key: t.key,
    name: t.name,
    description: t.description,
    countersignRequired: t.countersignRequired,
    archived: t.archivedAt !== null,
    modules: [...t.modules],
    bindings: t.bindings.map((b) => {
      const role = b.kind === 'role' && b.roleId ? names.roles.get(b.roleId) : undefined
      const unitId = b.kind === 'role' ? (role?.orgUnitId ?? null) : b.orgUnitId
      return {
        id: b.id,
        kind: b.kind,
        roleId: b.roleId,
        orgUnitId: b.orgUnitId,
        roleName: role?.name ?? null,
        unitName: unitId ? (names.units.get(unitId) ?? null) : null,
      }
    }),
  }))
}

export function toSectionCards(sections: readonly SectionView[]): SectionCard[] {
  return sections.map((s) => ({
    id: s.id,
    sectionType: s.sectionType,
    sourceKind: s.sourceKind,
    moduleId: s.moduleId,
    title: s.title,
    body: s.body,
    required: s.required,
    sortOrder: s.sortOrder,
  }))
}

/** The kernel's org units and offices, for the admin's pickers: id and name only. */
export async function pickerOptions(): Promise<{ units: UnitOption[]; roles: RoleOption[] }> {
  const sql = getDb()
  const [units, roles] = await Promise.all([
    listOrgUnits(),
    sql<{ id: string; name: string; org_unit_id: string }[]>`SELECT id, name, org_unit_id FROM committee_roles ORDER BY name`,
  ])
  return {
    units: units.map((u) => ({ id: u.id, name: u.name })),
    roles: roles.map((r) => ({ id: r.id, name: r.name, orgUnitId: r.org_unit_id })),
  }
}
