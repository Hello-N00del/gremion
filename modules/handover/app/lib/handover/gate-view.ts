// modules/handover/app/lib/handover/gate-view.ts
//
// What the event screens need to know about the completeness gate and the signatories, as pure functions (client-safe).
//
// A gate item has only an id (the leaf's buildGateItems): a section id for a written section and for a module section,
// 'step:<moduleId>:<stepId>' for a step, 'contribution:<moduleId>:<sectionType>' for an answer no section asks for. A
// documented gap covers one of them, and the leaf takes the target in two shapes (sectionId, stepKey), so the screen has
// to turn the id back into the target. An item that is not a section and not a step has no gap to record: it clears by
// asking the module again.
import type { GateItem } from '$lib/server/handover/backend/events-client'

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The reasons a person can give for a gap. 'no_successor' is the event's own gap and has no target (see NO_SUCCESSOR). */
export const GAP_CODES = ['not_applicable', 'not_known', 'to_follow'] as const
export type GapCode = (typeof GAP_CODES)[number]
export const NO_SUCCESSOR = 'no_successor'

/** The floor requirement a witness plus the 'no successor' gap fulfils. */
export const FLOOR_INCOMING = 'incoming_acknowledgement_or_witness_with_no_successor_gap'

export type GapTarget = { sectionId: string } | { stepKey: string }

/** The gap target of a gate item, or null when a gap cannot cover it. */
export function gapTargetOf(itemId: string): GapTarget | null {
  if (GUID.test(itemId)) return { sectionId: itemId.toLowerCase() }
  if (itemId.startsWith('step:') && itemId.length > 5) return { stepKey: itemId.slice(5) }
  return null
}

/** The items that still hold the event back: required and open. */
export function openItems(items: readonly GateItem[]): GateItem[] {
  return items.filter((i) => i.required && i.state === 'open')
}

/** The user id the erasure writes in place of a person (modules/handover/src/store/people.ts): nobody signs with it. */
export function isErasedUserId(userId: string): boolean {
  return userId.startsWith('erased-')
}
