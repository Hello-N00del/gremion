// The tree of units and offices that a creation request carries, written into a customer that is not live yet: the
// request becomes a blueprint and seedVertical (member-import-adapters.ts) writes it, as it writes any vertical.
//
// WHAT EXISTS AGAINST WHAT IS WANTED. A customer database may hold a part of the tree (an earlier run stopped) or a
// tree of an earlier request. The rule: write only when, after writing, the customer's units and offices are exactly
// the ones this request asks for. Otherwise write nothing at all and answer `kept`.
//   * The seed fills in what is missing: units, offices, and on the top unit a room, a folder and the label for the
//     units below. So any of these may be absent.
//   * The seed never changes anything else. So everything that exists must be in the request, and be as asked. A unit
//     is found as the seed finds it: the top unit is the first body, any other one is under the same parent by name,
//     without regard to case. An office is found on its unit by title, in the same way.
//   * Found, it must be equal: the spelling of its name, its kind, description (a request has none), visibility,
//     authority, own label, label for the units below, room and folder; an office, whether it is elected or appointed.
//     A room, a folder or a label that the top unit has and the request does not ask for counts as a difference.
//   * The kind catalogue is not part of this: its labels are set from the starting point of the request, and a kind
//     an earlier request added stays, because the seed removes none.
//   * Wording terms already in the configuration stay (mergeTerms): only the kind labels follow the latest starting point.
import {
  effectiveWants,
  labelKey,
  normalizeName,
  type BlueprintUnit,
  type ExistingUnit,
  type SeedModules,
  type Vertical,
  type VerticalBlueprint,
} from '@gremion/member-import'
import { DEFAULT_STRUCTURE_KINDS, type Structure } from '@gremion/provisioning'
import { getDb } from '$lib/server/db'
import type { PgTransaction } from '$lib/server/db/tx'
import { getRolloutFresh } from '$lib/server/rollout'
import { rosterRead } from '$lib/server/roster/ids'
import { seedVertical, type SeedPorts, type SeedReport } from './member-import-adapters'

export interface ExistingStructureUnit extends ExistingUnit {
  description: string | null
  kind: string
  visibility: string
  authority: string
  kindLabel: string | null
}

export interface ExistingOffice {
  unitId: string
  title: string
  /** `other`: a way of filling it that a request cannot ask for */
  by: 'election' | 'appointment' | 'other'
}

export interface ExistingStructure {
  units: ExistingStructureUnit[]
  offices: ExistingOffice[]
}

/** Why a tree is kept. `unit` and `office` are positions in the request; no name is ever part of it. */
interface StructureDifference {
  code: 'top_name' | 'unit_differs' | 'unit_extra' | 'office_differs' | 'office_extra'
  unit?: number
  office?: number
  setting?: 'name' | 'kind' | 'description' | 'visibility' | 'authority' | 'kindLabel' | 'childTerm' | 'room' | 'folder'
}

/** What the starting point of a request brings: its kinds, or the default ones, and its wording. */
export interface StructureSource {
  kinds: NonNullable<VerticalBlueprint['orgSchema']>
  wording: Record<string, string>
}

export function structureSource(start: Vertical | null): StructureSource {
  return { kinds: start?.start.orgSchema ?? DEFAULT_STRUCTURE_KINDS, wording: start?.wording ?? {} }
}

/** The request's tree in the shape of a vertical's blueprint. Keys are positions (`u3`, `o0`). */
export function structureBlueprint(s: Structure, kinds: StructureSource['kinds']): VerticalBlueprint {
  return {
    schema_version: 1,
    orgSchema: kinds,
    orgUnits: s.units.map((u, i) => ({
      key: `u${i}`,
      name: u.name,
      description: null,
      kind: u.kind,
      parentKey: u.parent === null ? null : `u${u.parent}`,
      visibility: u.visibility,
      wantsMatrixRoom: u.room,
      wantsNextcloudFolder: u.folder,
      childTerm: u.childTerm,
      kindLabel: u.kindLabel,
      authority: u.authority,
    })),
    seats: s.offices.map((o, i) => ({
      key: `o${i}`,
      orgUnitKey: `u${o.unit}`,
      name: o.title,
      electionMethod: o.by === 'election' ? 'helios' : 'manual',
      isElected: o.by === 'election',
    })),
  }
}

/** The first setting in which an existing unit is not what the request asks for, or null. */
function differingSetting(have: ExistingStructureUnit, want: BlueprintUnit, modules: SeedModules): StructureDifference['setting'] | null {
  const top = want.parentKey === null
  const wants = effectiveWants(want, modules)
  // on the top unit the seed fills in what is absent; anywhere else, absent stays absent
  const differs = <T>(is: T, asked: T, absent: T) => is !== asked && !(top && is === absent)
  if (normalizeName(have.name) !== want.name) return 'name'
  if (have.kind !== want.kind) return 'kind'
  if (have.description !== null) return 'description'
  if (have.visibility !== want.visibility) return 'visibility'
  if (have.authority !== (want.authority ?? 'deciding')) return 'authority'
  if (have.kindLabel !== (want.kindLabel ?? null)) return 'kindLabel'
  if (differs<string | null>(have.childTerm, want.childTerm ?? null, null)) return 'childTerm'
  if (differs(have.wantsMatrixRoom, wants.wantsMatrixRoom, false)) return 'room'
  if (differs(have.wantsNextcloudFolder, wants.wantsNextcloudFolder, false)) return 'folder'
  return null
}

/** The rule at the head of this file: null when seeding `want` onto `have` gives exactly `want`. */
function keptBecause(want: VerticalBlueprint, have: ExistingStructure, modules: SeedModules): StructureDifference | null {
  const placed = new Map<string, ExistingStructureUnit>() // blueprint key -> the existing unit that is it
  const taken = new Set<string>() // ids of those units
  // a parent comes before its units in a request, so it is placed before they are looked for
  for (const [i, w] of want.orgUnits.entries()) {
    const parent = w.parentKey === null ? null : placed.get(w.parentKey)
    if (parent === undefined) continue // its parent is not there yet, so it is not there either
    const found =
      parent === null
        ? have.units.find((u) => u.parentId === null)
        : have.units.find((u) => u.parentId === parent.id && !taken.has(u.id) && labelKey(u.name) === labelKey(w.name))
    if (!found) continue
    if (parent === null && labelKey(found.name) !== labelKey(w.name)) return { code: 'top_name', unit: i }
    const setting = differingSetting(found, w, modules)
    if (setting) return { code: 'unit_differs', unit: i, setting }
    placed.set(w.key, found)
    taken.add(found.id)
  }
  if (have.units.some((u) => !taken.has(u.id))) return { code: 'unit_extra' }

  const keyOf = new Map([...placed].map(([key, u]) => [u.id, key]))
  const found = new Set<string>()
  for (const o of have.offices) {
    const unitKey = keyOf.get(o.unitId)
    const i = want.seats.findIndex((s) => !found.has(s.key) && s.orgUnitKey === unitKey && labelKey(s.name) === labelKey(o.title))
    const seat = want.seats[i]
    if (!seat) return { code: 'office_extra', unit: want.orgUnits.findIndex((u) => u.key === unitKey) }
    if (normalizeName(o.title) !== seat.name || o.by !== (seat.isElected ? 'election' : 'appointment')) return { code: 'office_differs', office: i }
    found.add(seat.key)
  }
  return null
}

export interface StructurePorts {
  /** what the customer holds now */
  read(): Promise<ExistingStructure>
  seed: SeedPorts
}

export type StructureOutcome = SeedReport | { status: 'kept'; difference: StructureDifference }

/**
 * Writes a checked structure (checkStructure), or keeps what is there. Running it again with the same request
 * completes what a stop left and otherwise changes nothing. The caller runs it only on a customer that is not live.
 */
export async function applyStructureTree(structure: Structure, source: StructureSource, ports: StructurePorts): Promise<StructureOutcome> {
  const blueprint = structureBlueprint(structure, source.kinds)
  const difference = keptBecause(blueprint, await ports.read(), ports.seed.modules)
  if (difference) return { status: 'kept', difference }
  // the seed reads a vertical's blueprint and wording and nothing else of it
  const vertical: Vertical = {
    manifest: { schema_version: 1, id: 'request', name: 'request', blueprint: 'blueprint.json', start: 'blueprint.json', wording: 'wording.de.json', roles: 'roles.json' },
    blueprint,
    start: blueprint,
    wording: source.wording,
    roles: { schema_version: 1, roles: [] },
  }
  return seedVertical(vertical, ports.seed)
}

const officeBy = (elected: boolean, appointed: boolean): ExistingOffice['by'] => (elected ? 'election' : appointed ? 'appointment' : 'other')

/**
 * What the customer of the current tenant context holds: the units from the anchor rows (mirrored there in both
 * roster modes), the offices from wherever the roster lives now.
 */
export async function readExistingStructure(): Promise<ExistingStructure> {
  const units = await getDb()<ExistingStructureUnit[]>`
    SELECT id::text AS id, parent_id::text AS "parentId", name, description, kind, visibility, authority,
           kind_label AS "kindLabel", child_term AS "childTerm",
           wants_matrix_room AS "wantsMatrixRoom", wants_nextcloud_folder AS "wantsNextcloudFolder"
      FROM org_units ORDER BY created_at, id`
  if ((await getRolloutFresh('roster.source', getDb() as unknown as PgTransaction)) === 'app') {
    const rows = await getDb()<Array<{ unit_id: string; title: string; election_method: string; is_elected: boolean }>>`
      SELECT org_unit_id::text AS unit_id, name AS title, election_method, is_elected FROM committee_roles ORDER BY name, id`
    // poll and helios are both elections, as the move to the kernel roster reads them
    const offices = rows.map((r) => ({ unitId: r.unit_id, title: r.title, by: officeBy(r.is_elected && r.election_method !== 'manual', !r.is_elected && r.election_method === 'manual') }))
    return { units: [...units], offices }
  }
  const rows = await rosterRead({}, async (tx) =>
    (await tx`
      SELECT u.app_unit_id::text AS unit_id, s.title, s.fill_mode FROM idt.seat s
        JOIN idt.org_unit u ON u.org_unit_id = s.org_unit_id
       WHERE s.seat_kind = 'office' AND s.state = 'active' AND u.app_unit_id IS NOT NULL
       ORDER BY s.created_at, s.seat_id`) as unknown as { unit_id: string; title: string; fill_mode: string }[],
  )
  return { units: [...units], offices: rows.map((r) => ({ unitId: r.unit_id, title: r.title, by: officeBy(r.fill_mode === 'direct_election', r.fill_mode === 'appointment') })) }
}
