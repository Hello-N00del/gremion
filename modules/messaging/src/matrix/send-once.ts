// Whether a message was sent before. The chat server remembers a transaction id for one token or device only and
// partly in memory, so a repeat after a new token would be a second message. The key therefore stands in the
// message itself, and the caller's own newest messages of the room are read before a send.
export const SEND_ID = 'org.gremion.send_id'

// A repeat needs a receipt, which is valid for 60 minutes; five more for clocks that differ.
const WINDOW_MS = 65 * 60 * 1000
const MAX_PAGES = 10

interface Page {
  chunk: { event_id: string; sender: string; origin_server_ts: number; content?: Record<string, unknown> }[]
  end?: string
}

/** The event id of the message of this person that carries the key, or null. A failed read is thrown, so that
 *  nothing is sent without having looked. */
export async function findSent(read: (query: string) => Promise<unknown>, userId: string, key: string): Promise<string | null> {
  if (!userId) throw new Error('No chat id to look for an earlier send')
  const filter = JSON.stringify({ types: ['m.room.message'], senders: [userId] })
  let from: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ dir: 'b', limit: '100', filter })
    if (from) query.set('from', from)
    const { chunk, end } = (await read(query.toString())) as Page
    const sent = chunk.find((event) => event.sender === userId && event.content?.[SEND_ID] === key)
    if (sent) return sent.event_id
    const oldest = chunk.at(-1)
    if (!end || (oldest && oldest.origin_server_ts < Date.now() - WINDOW_MS)) return null
    from = end
  }
  throw new Error('Too many messages to look for an earlier send')
}
