// modules/handover/app/lib/handover/track-card.ts
//
// What the track screens receive from their loads, narrowed to what a screen shows: no creator id, no
// timestamps, no leaf internals. Client-safe (no server import). The binding names are the kernel's names AT
// THE TIME OF THE LOAD: what the leaf stores is the id, so a renamed office shows its new name here and the
// stored binding does not change.
import { ALL_SECTION_TYPES, FREE_SECTION_TYPE, sectionLabel, type SectionType } from './meta'

/** The modules whose `<module>:handover-section` providers can contribute to a handover. */
export const CONTRIBUTION_MODULES = ['board', 'minutes', 'calendar', 'files'] as const
export type ContributionModule = (typeof CONTRIBUTION_MODULES)[number]

export interface BindingCard {
  id: string
  kind: 'role' | 'org_unit'
  roleId: string | null
  orgUnitId: string | null
  /** The kernel's current name of the role; null when the role is gone (or the binding is of a unit). */
  roleName: string | null
  /** The kernel's current name of the unit the binding stands for; null when it is gone. */
  unitName: string | null
}

export interface TrackCard {
  id: string
  key: string
  name: string
  description: string | null
  countersignRequired: boolean
  archived: boolean
  bindings: BindingCard[]
  modules: string[]
}

export interface SectionCard {
  id: string
  sectionType: string
  sourceKind: 'module' | 'guided' | 'free'
  moduleId: string | null
  title: string
  body: string | null
  required: boolean
  sortOrder: number
}

export interface UnitOption {
  id: string
  name: string
}

export interface RoleOption {
  id: string
  name: string
  orgUnitId: string
}

/** A binding as the screens send it: ids only, never a name. */
export type BindingSelection = { kind: 'role'; roleId: string } | { kind: 'org_unit'; orgUnitId: string }

/** The selection a track's bindings stand for. */
export function selectionOf(bindings: readonly BindingCard[]): BindingSelection[] {
  return bindings.flatMap((b): BindingSelection[] => {
    if (b.kind === 'role' && b.roleId) return [{ kind: 'role', roleId: b.roleId }]
    if (b.kind === 'org_unit' && b.orgUnitId) return [{ kind: 'org_unit', orgUnitId: b.orgUnitId }]
    return []
  })
}

const KNOWN_TYPES: readonly string[] = ALL_SECTION_TYPES

/**
 * The heading of a section: a guided or module section reads its type from the catalogue (so it follows the
 * language); a free section, and a type this build does not know, keep the title that was saved with it.
 */
export function sectionHeading(section: Pick<SectionCard, 'sourceKind' | 'sectionType' | 'title'>): string {
  if (section.sourceKind === 'free' || section.sectionType === FREE_SECTION_TYPE) return section.title
  return KNOWN_TYPES.includes(section.sectionType) ? sectionLabel(section.sectionType as SectionType) : section.title
}

type Translate = (key: string, vars?: Record<string, string | number>) => string

/**
 * What one binding reads as: a role as 'Role (Body)', a whole body as its name, and a binding whose office is
 * gone from the kernel as the "no longer exists" text. Names are the kernel's current ones.
 */
export function bindingLabel(b: BindingCard, tr: Translate): string {
  if (b.kind === 'role') {
    if (!b.roleName) return tr('handover.track.bindingGone')
    return b.unitName ? tr('handover.admin.bindingRole', { role: b.roleName, unit: b.unitName }) : b.roleName
  }
  return b.unitName ?? tr('handover.track.bindingGone')
}

