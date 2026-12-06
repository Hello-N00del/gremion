// Count label for a poll option: the singular for exactly 1 ("1 Stimme", "1 vote"), the plural for 0
// and for several. The words come from the message catalogue, so they follow the person's language.
import { m } from '$lib/i18n/paraglide/messages.js'

export const voteCount = (n: number): string => (n === 1 ? m['polls.voteCountOne']({ n }) : m['polls.voteCountMany']({ n }))
