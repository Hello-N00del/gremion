// What the poll routes read and change of the row of a poll with an action. None of it fails a poll request: a
// card whose row cannot be read promises nothing, a row that cannot be woken is found at its end date, and the
// job drops the row of a deleted poll itself.
import type { PollActionState } from '../polls/poll-tally'
import type { PollOutcome } from './message'
import { remove, stateOf, wake } from './store'

const failed = (what: string) => (err: unknown) => console.error(`[messages] ${what} a poll action failed`, err instanceof Error ? err.message : String(err))

// Why nothing was entered for a creator is about that person, and everybody in the room reads this.
const shown = (outcome: PollOutcome) => (outcome === 'creator_gone' ? 'not_entered' : outcome)

export async function actionState(roomId: string, eventId: string): Promise<PollActionState | null> {
  try {
    const row = await stateOf(roomId, eventId)
    if (!row) return null
    if (row.outcome === null) return { kind: row.kind, title: row.title ?? '' }
    return {
      kind: row.kind,
      outcome: shown(row.outcome as PollOutcome),
      ...(row.decision === null ? {} : { answerId: row.decision }),
      ...(row.targetDay === null ? {} : { day: row.targetDay }),
    }
  } catch (err) {
    failed('reading')(err)
    return null
  }
}

/** The poll has ended before its end date: the job looks now. */
export async function wakeAction(roomId: string, eventId: string): Promise<void> {
  try {
    await wake(roomId, eventId)
  } catch (err) {
    failed('waking')(err)
  }
}

/** The poll is deleted: nothing is left to do. */
export async function removeAction(roomId: string, eventId: string): Promise<void> {
  try {
    await remove(roomId, eventId)
  } catch (err) {
    failed('removing')(err)
  }
}
