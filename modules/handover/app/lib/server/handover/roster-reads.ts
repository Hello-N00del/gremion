// modules/handover/app/lib/server/handover/roster-reads.ts
//
// The offices and the people of the roster as the handover module reads them: ONLY through the roster port
// (governance/org-units-db.ts and governance/governance-db.ts), which answers the legacy shapes and ids from the
// legacy tables or from the kernel model by the customer's roster flag. The module reads no roster table itself here.
//
// An office is known by the id the port returns: the legacy id of an office that existed at the cutover, the seat id of
// one created after it. A binding stores that id and it keeps resolving in both modes; nothing here treats it as a
// kernel row id, and no membership or tenure id of the kernel model ever reaches a caller or the leaf.
//
// A failing read is thrown: an empty list would be a wrong answer that looks like a right one.
import { listRoles } from '$lib/server/governance/governance-db'
import { listOrgUnitMembers, listOrgUnits } from '$lib/server/governance/org-units-db'

export interface OfficeRow {
  /** The id the port returns for the office. */
  id: string
  name: string
  /** The org unit (the legacy unit id) the office sits in. */
  orgUnitId: string
}

// How many units are asked at once: every ask of the kernel mode is a transaction of its own.
const PARALLEL = 6

async function inChunks<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += PARALLEL) out.push(...(await Promise.all(items.slice(i, i + PARALLEL).map(fn))))
  return out
}

/** Every office of every unit, unit by unit in the order of the roster. */
export async function allOffices(): Promise<OfficeRow[]> {
  const units = await listOrgUnits()
  const perUnit = await inChunks(units, async (u) => (await listRoles(u.id)).map((r) => ({ id: r.id, name: r.name, orgUnitId: u.id })))
  return perUnit.flat()
}

export interface KnownPerson {
  userId: string
  /** The org units the person belongs to. */
  unitIds: string[]
}

/** Everybody the roster knows (a member of at least one unit) with their units, ordered by person, at most `limit`. */
export async function knownPeopleOf(limit: number): Promise<KnownPerson[]> {
  const units = await listOrgUnits()
  const perUnit = await inChunks(units, async (u) => ({ unitId: u.id, members: await listOrgUnitMembers(u.id) }))
  const byPerson = new Map<string, Set<string>>()
  for (const { unitId, members } of perUnit) {
    for (const m of members) {
      const set = byPerson.get(m.user_keycloak_id) ?? new Set<string>()
      set.add(unitId)
      byPerson.set(m.user_keycloak_id, set)
    }
  }
  return [...byPerson.keys()]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, limit)
    .map((userId) => ({ userId, unitIds: [...byPerson.get(userId)!].sort() }))
}
