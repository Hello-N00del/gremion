// The end events of a deleted poll go with it: their text holds the question, the answers and the counts.
// Votes hold only answer numbers and stay. The caller says whose token reads the ends and redacts them.
import { statusOf } from '../files/file-response'

/** Redacts every end that `list` names. Never throws: the poll is deleted already, and a repeated deletion
 *  tries again what is left. */
export async function removePollEnds(
  roomId: string,
  list: () => Promise<string[]>,
  redact: (eventId: string) => Promise<void>,
): Promise<void> {
  // The room, the number and the status, never the chat server's error text: it can name an event or a person.
  const warn = (what: string, cause: unknown) => console.error(`[messages] deleted poll of room ${roomId}: ${what} (${statusOf(cause)})`)
  let ends: string[]
  try {
    ends = await list()
  } catch (cause) {
    warn('the ends could not be read', cause)
    return
  }
  let left = 0
  let last: unknown
  for (const eventId of ends) {
    try {
      await redact(eventId)
    } catch (cause) {
      left++
      last = cause
    }
  }
  if (left > 0) warn(`${left} end(s) could not be redacted`, last)
}
