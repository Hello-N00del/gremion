// The completeness gate as a list of items (no database, no IO). The store layer hands over the
// playbook sections, the materialised module steps, the documented gaps and the stored module
// contributions of one event; this file decides which items are filled, which are covered by a
// documented gap and which are still open. Required items that are open block READY.

import { isFilled } from './event-state.js'
import type { SectionSourceKind } from './section-types.js'

export interface GateSection {
  id: string
  sourceKind: SectionSourceKind
  /** the providing module of a module section; null for guided and free sections. */
  moduleId: string | null
  sectionType: string
  required: boolean
  /** the written content; ignored for module sections, whose content is the module's answer. */
  body: string | null
}

export interface GateStep {
  moduleId: string
  stepId: string
  required: boolean
  completedAt: string | Date | null
}

export interface GateGap {
  /** the section the gap covers, or null for a step gap or an event-level gap. */
  sectionId: string | null
  /** '<moduleId>:<stepId>' for a step gap, otherwise null. */
  stepKey: string | null
}

export interface GateContribution {
  moduleId: string
  sectionType: string
  status: 'ok' | 'inactive' | 'unavailable'
}

export interface GateItem {
  /**
   * section: the section id; step: 'step:<moduleId>:<stepId>'; contribution: the id of the module
   * section it answers, or 'contribution:<moduleId>:<sectionType>' when no section asks for it.
   */
  id: string
  kind: 'section' | 'step' | 'contribution'
  state: 'filled' | 'gap' | 'open'
  required: boolean
  /**
   * Set only on a contribution whose module is not active for this customer. Such an item is
   * shown as "not active", is never required and never blocks.
   */
  inactive?: true
}

/** The ids of required items that are still open. */
export function gateBlocking(items: readonly GateItem[]): string[] {
  return items.filter((i) => i.required && i.state === 'open').map((i) => i.id)
}

function stateOf(filled: boolean, hasGap: boolean): GateItem['state'] {
  if (filled) return 'filled'
  return hasGap ? 'gap' : 'open'
}

/**
 * Items in display order: sections in playbook order (a module section appears once, as a
 * contribution item), then module steps, then contributions no section asks for.
 *
 * - Written section: filled with content, else gap if a gap covers it, else open.
 * - Module section: follows the stored contribution. `ok` is filled; `unavailable` or not yet
 *   fetched is open until a gap is recorded; `inactive` never blocks (required false, inactive).
 * - Step: filled when completed, gap by its '<module>:<step>' key, else open.
 * Content always wins over a stale gap.
 */
export function buildGateItems(input: {
  sections: readonly GateSection[]
  steps: readonly GateStep[]
  gaps: readonly GateGap[]
  contributions: readonly GateContribution[]
}): GateItem[] {
  const sectionGaps = new Set<string>()
  const stepGaps = new Set<string>()
  for (const g of input.gaps) {
    if (g.sectionId !== null) sectionGaps.add(g.sectionId)
    if (g.stepKey !== null) stepGaps.add(g.stepKey)
  }
  const contributionByKey = new Map<string, GateContribution>()
  for (const c of input.contributions) contributionByKey.set(`${c.moduleId}\u0000${c.sectionType}`, c)

  const items: GateItem[] = []
  const answered = new Set<string>()

  for (const s of input.sections) {
    if (s.sourceKind === 'module' && s.moduleId !== null) {
      const key = `${s.moduleId}\u0000${s.sectionType}`
      answered.add(key)
      const c = contributionByKey.get(key)
      if (c?.status === 'inactive') {
        items.push({ id: s.id, kind: 'contribution', state: 'open', required: false, inactive: true })
      } else {
        items.push({
          id: s.id,
          kind: 'contribution',
          state: stateOf(c?.status === 'ok', sectionGaps.has(s.id)),
          required: s.required,
        })
      }
      continue
    }
    items.push({
      id: s.id,
      kind: 'section',
      state: stateOf(isFilled(s.body), sectionGaps.has(s.id)),
      required: s.required,
    })
  }

  for (const st of input.steps) {
    const key = `${st.moduleId}:${st.stepId}`
    items.push({
      id: `step:${key}`,
      kind: 'step',
      state: stateOf(st.completedAt !== null, stepGaps.has(key)),
      required: st.required,
    })
  }

  for (const c of input.contributions) {
    if (answered.has(`${c.moduleId}\u0000${c.sectionType}`)) continue
    const id = `contribution:${c.moduleId}:${c.sectionType}`
    if (c.status === 'inactive') items.push({ id, kind: 'contribution', state: 'open', required: false, inactive: true })
    else items.push({ id, kind: 'contribution', state: c.status === 'ok' ? 'filled' : 'open', required: false })
  }

  return items
}
