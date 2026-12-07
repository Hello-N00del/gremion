// Count labels for the board header: the singular for exactly 1 ("1 Karte", "1 card"), the plural
// for 0 and for several. The words come from the message catalogue, so they follow the person's language.
import { m } from '$lib/i18n/paraglide/messages.js'

export const cardCount = (n: number): string => (n === 1 ? m['board.cardCountOne']({ n }) : m['board.cardCountMany']({ n }))
export const stackCount = (n: number): string => (n === 1 ? m['board.stackCountOne']({ n }) : m['board.stackCountMany']({ n }))

// The header's second number: the cards assigned to the member. One text for one and for several
// ("1 dir zugewiesen", "4 dir zugewiesen"; "1 assigned to you", "4 assigned to you").
export const assignedToYouCount = (n: number): string => m['board.assignedToYouCount']({ n })
