// 'board:handover-section': what the board contributes to a handover. The open cards of the boards of the units
// the handover is bound to, read through the routed backend, so the answer comes from where the boards really
// are (the kernel tables or the board module's own database). A card is open while it is not in a finished
// column; which columns are finished is decided by name, exactly as the board page does it (BoardColumn.svelte,
// tasks/+page.svelte). Archived boards are left out, as the board page leaves them out.
//
// The answer is for the units in the request, and the actor must be allowed to see every one of them: a unit
// outside the actor's scope rejects the whole call, because the result has no way to say "withheld" and a zero
// count would read as "nothing is open". A board of a unit that was not asked for, handed over by the backend
// anyway, is dropped. A failing backend rejects; the caller records the section as unavailable and never reads
// a failure as "no open cards".
import type { HandoverSectionItem, HandoverSectionRequest, HandoverSectionResult } from '$lib/server/modules/runtime-registry'
import { capHandoverSection, emptyHandoverSection } from '$lib/server/modules/handover-section'
import { getBoardBackend } from './backend'
import { dayOf } from './due-day'
import { resolveBoardOrgUnitScope } from './scope'

/** The finished columns, by name: the same two names the board page treats as done. */
const DONE_STACK_NAMES: ReadonlySet<string> = new Set(['Erledigt', 'Veröffentlicht'])

export async function boardHandoverSection(req: HandoverSectionRequest): Promise<HandoverSectionResult[]> {
  const requested = [...new Set(req.orgUnitIds)]
  if (requested.length === 0) return [emptyHandoverSection('board', 'open_cards')]

  // The units the actor may see on the board page: a card promoted from a non-public protocol must not reach
  // someone who could not read it in the minutes. No roles in the request = none, which only narrows. An actor
  // who may not see a requested unit, or could not be checked, gets no answer at all, never an empty one.
  const inScope = new Set(await resolveBoardOrgUnitScope({ userId: req.actorUserId, roles: req.actorRoles ?? [] }))
  for (const unitId of requested) {
    if (!inScope.has(unitId)) throw new Error('board handover section: the actor may not read the boards of unit ' + unitId)
  }
  const unitIds = requested

  const backend = getBoardBackend()
  const wanted = new Set(unitIds)
  const boards = (await backend.listBoardsForOrgUnits(unitIds)).filter((b) => !b.archived && wanted.has(b.org_unit_id))

  const items: HandoverSectionItem[] = []
  for (const board of boards) {
    const deck = await backend.deckFor(board.id)
    const stackNames = new Map(deck.stacks.map((s) => [s.id, s.name]))
    for (const card of deck.cards) {
      const stackName = stackNames.get(card.stack_id)
      if (stackName === undefined || DONE_STACK_NAMES.has(stackName)) continue
      items.push({
        id: card.id,
        title: card.title,
        detail: `${board.name}: ${stackName}`,
        dueDate: dayOf(card.due_date),
        assignee: card.assignee_keycloak_id,
      })
    }
  }
  return [capHandoverSection('board', 'open_cards', items)]
}
