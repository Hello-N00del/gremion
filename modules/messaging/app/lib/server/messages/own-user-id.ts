// The caller's own chat id, for marking their own messages in the history and the live sync.
import type { MatrixClientPort } from './backend/port'

/** The chat id behind the token a route already holds. Never throws: '' when it cannot be had, with a warning
 *  that names neither the token nor the person, and the messages then go out without the mark. */
export async function ownUserId(mc: MatrixClientPort, userToken: string): Promise<string> {
  const unmarked = '[messages] no chat id for a caller; no message is marked as their own'
  try {
    const userId = await mc.getUserId(userToken)
    if (userId) return userId
    console.warn(unmarked)
  } catch (err) {
    console.warn(unmarked, err instanceof Error ? err.message : String(err))
  }
  return ''
}
