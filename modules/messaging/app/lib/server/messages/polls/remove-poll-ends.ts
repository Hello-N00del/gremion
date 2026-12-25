// The end events of a deleted poll go with it: their text holds the question, the answers and the counts.
// Votes hold only answer numbers and stay. The caller says whose token reads the ends and redacts them.

/** Redacts every end that `list` names. Never throws: the poll is deleted already, and a repeated deletion
 *  tries again what is left. */
export async function removePollEnds(
  roomId: string,
  list: () => Promise<string[]>,
  redact: (eventId: string) => Promise<void>,
): Promise<void> {
  let left = false
  try {
    for (const eventId of await list()) {
      try {
        await redact(eventId)
      } catch {
        left = true
      }
    }
  } catch {
    left = true
  }
  // The room alone: the chat server's error text can name an event or a person.
  if (left) console.error(`[messages] the end of a deleted poll of room ${roomId} could not be removed`)
}
