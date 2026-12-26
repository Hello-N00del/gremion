// The result of a poll as one member gets it: the counts of poll-tally.ts, the room's archive for a hidden
// poll without an end, and the names of voters where the creator chose to show who voted.
import { getRoomArchiveMarker } from '../admin/room-admin'
import { isRefused } from '../admin/message-moderation'
import { actionState, wakeAction } from '../poll-actions/state'
import { voterNames } from '../sender-names'
import type { PollData } from './poll-events'
import { pollVoters, tallyPoll, type PollResult } from './poll-tally'

/** Archived as the room list calls it. When the marker cannot be read the room counts as not archived, so
 *  the counts stay hidden. */
async function isArchived(roomId: string): Promise<boolean> {
  try {
    return (await getRoomArchiveMarker(roomId)) !== null
  } catch (err) {
    // Refused: the service account is not in the room, so the platform did not create it.
    if (!isRefused(err)) {
      console.error('[messages] reading the archive marker for a poll failed; its counts stay hidden', err instanceof Error ? err.message : String(err))
    }
    return false
  }
}

export async function buildPollResult(data: PollData, viewerId: string, roomId: string, eventId: string): Promise<PollResult> {
  // Only a hidden poll without an end depends on the archive.
  const archived = data.poll.hidden && data.endedAt === null && (await isArchived(roomId))
  const { endsAt } = data.poll
  const action = await actionState(roomId, eventId)
  // An early end by another chat app is noticed here, so the job looks now and not only at the end date.
  if (action && !action.outcome && data.endedAt !== null && endsAt !== undefined && data.endedAt < endsAt) {
    await wakeAction(roomId, eventId)
  }
  const result: PollResult = {
    ...tallyPoll(data, viewerId, archived),
    ...(action ? { action } : {}),
    // A time span and not the date, so that the clock of the viewer decides nothing.
    ...(endsAt !== undefined && data.endedAt === null ? { endsIn: Math.max(0, endsAt - Date.now()) } : {}),
  }
  const voters = pollVoters(data, archived)
  if (!voters) return result

  const names = await voterNames([...new Set([...voters.values()].flat())])
  return {
    ...result,
    answers: result.answers.map((answer) => {
      const ids = voters.get(answer.id) ?? []
      // In the order of the names, never of the votes.
      const named = ids.flatMap((id) => names.get(id) ?? []).sort((a, b) => a.localeCompare(b, 'de'))
      return { ...answer, names: named, unnamed: ids.length - named.length }
    }),
  }
}
