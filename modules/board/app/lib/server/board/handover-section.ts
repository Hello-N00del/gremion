// 'board:handover-section': what the board contributes to a handover. The open cards of the boards of the units
// the handover is bound to, read through the routed backend, so the answer comes from where the boards really
// are (the kernel tables or the board module's own database). A card is open while it is not in a finished
// column; which columns are finished is decided by name, exactly as the board page does it (BoardColumn.svelte,
// tasks/+page.svelte). Archived boards are left out, as the board page leaves them out.
//
// The answer is for the units in the request and no others: the backend is asked for those units, and a board of
// any other unit that is handed over anyway is dropped. A failing backend rejects; the caller records the
// section as unavailable and never reads a failure as "no open cards".
import type { HandoverSectionItem, HandoverSectionRequest, HandoverSectionResult } from '$lib/server/modules/runtime-registry'
import { capHandoverSection } from '$lib/server/modules/handover-section'
import { getBoardBackend } from './backend'

/** The finished columns, by name: the same two names the board page treats as done. */
const DONE_STACK_NAMES: ReadonlySet<string> = new Set(['Erledigt', 'Veröffentlicht'])

/** A due date as the YYYY-MM-DD day it names, or null when the card has none (or none that reads as a day). */
function dueDay(value: string | null): string | null {
  const match = value === null ? null : /^\d{4}-\d{2}-\d{2}/.exec(value)
  return match ? match[0] : null
}

export async function boardHandoverSection(req: HandoverSectionRequest): Promise<HandoverSectionResult[]> {
  const unitIds = [...new Set(req.orgUnitIds)]
  if (unitIds.length === 0) return [capHandoverSection('board', 'open_cards', [])]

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
        dueDate: dueDay(card.due_date),
        assignee: card.assignee_keycloak_id,
      })
    }
  }
  return [capHandoverSection('board', 'open_cards', items)]
}
