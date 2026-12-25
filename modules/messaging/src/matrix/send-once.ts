// Whether a message was sent before. The chat server remembers a transaction id for one token or device only and
// partly in memory, so a repeat after a new token would be a second message. The key therefore stands in the
// message itself, and the caller's own newest messages of the room are read before a send, except before the first
// try of a new send id. The same read tells whether a message holds an upload, before the upload is removed.
export const SEND_ID = 'org.gremion.send_id'

// A message that holds an upload with a valid receipt is at most 60 minutes old; five more for clocks that
// differ. A repeat of a text or a poll has no receipt: it is found while the read gets that far.
const WINDOW_MS = 65 * 60 * 1000
const MAX_PAGES = 10

interface Page {
  chunk: { event_id: string; sender: string; origin_server_ts: number; content?: Record<string, unknown> }[]
  end?: string
}

// The log gets the name of an error and not its words, so each way of giving up has a name of its own.
const gaveUp = (name: string, message: string) => Object.assign(new Error(message), { name })

/** The event id of the newest event of this type and person in that time whose content is wanted, or null. A failed
 *  read is thrown, so that nothing is done without having looked. */
export async function findOwn(
  read: (query: string) => Promise<unknown>,
  userId: string,
  wanted: (content: Record<string, unknown> | undefined) => unknown,
  type = 'm.room.message'
): Promise<string | null> {
  if (!userId) throw gaveUp('NoChatIdForLookup', 'No chat id to look through the messages of')
  const filter = JSON.stringify({ types: [type], senders: [userId] })
  let from: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ dir: 'b', limit: '100', filter })
    if (from) query.set('from', from)
    const { chunk, end } = (await read(query.toString())) as Page
    const found = chunk.find((event) => event.sender === userId && wanted(event.content))
    if (found) return found.event_id
    const oldest = chunk.at(-1)
    if (!end || (oldest && oldest.origin_server_ts < Date.now() - WINDOW_MS)) return null
    from = end
  }
  throw gaveUp('TooManyToLookThrough', 'Too many messages to look through')
}

/** The event id of the message (or poll, by its type) of this person that carries the key, or null. */
export function findSent(
  read: (query: string) => Promise<unknown>,
  userId: string,
  key: string,
  type?: string
): Promise<string | null> {
  return findOwn(read, userId, (content) => content?.[SEND_ID] === key, type)
}
