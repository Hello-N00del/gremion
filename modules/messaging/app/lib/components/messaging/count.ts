// Count labels for the messages page, in the language of the page: the singular for exactly 1
// ("1 Raum" / "1 room"), the plural for 0 and for several. The nouns come from the catalogue and are read
// when a label is built, never kept in a constant.
import { m } from '$lib/i18n/paraglide/messages.js'

const label = (n: number, singular: string, plural: string): string => `${n} ${n === 1 ? singular : plural}`

export const roomCount = (n: number): string => label(n, m['messaging.roomOne'](), m['messaging.roomMany']())
export const messageCount = (n: number): string => label(n, m['messaging.messageOne'](), m['messaging.messageMany']())
export const unreadMessageCount = (n: number): string => label(n, m['messaging.unreadMessageOne'](), m['messaging.unreadMessageMany']())
