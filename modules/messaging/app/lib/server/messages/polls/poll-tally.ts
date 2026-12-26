// The result of a poll, counted as MSC3381 says it. Pure: the caller reads the poll and says whether its
// room is archived. The counts and the voters per answer come from one step, so they cannot differ.
import type { PollOutcome } from '../poll-actions/message'
import type { PollData } from './poll-events'

/** What a poll whose result does something has still to do, or has done. */
export interface PollActionState {
  kind: 'meeting' | 'task'
  /** Only while the job has still to act: the chosen title, '' once its creator is erased. */
  title?: string
  /** Set once it is known what happened. 'not_entered': nothing was entered, and why is not said to the room. */
  outcome?: Exclude<PollOutcome, 'creator_gone'> | 'not_entered'
  /** The winning answer, once it is decided. */
  answerId?: string
  /** YYYY-MM-DD of the entered date, where the link goes. */
  day?: string
}

export interface PollResult {
  /** In the order of the poll. votes is null while the result is hidden. names and unnamed are filled by
   *  the caller, and only for a poll that shows who voted: together they are the votes of the answer. */
  answers: { id: string; votes: number | null; names?: string[]; unnamed?: number }[]
  /** People with at least one counted answer. */
  voters: number
  /** The counted answers of the viewer. */
  mine: string[]
  ended: boolean
  hidden: boolean
  canEnd: boolean
  /** Only for an ended poll with an end date: when it ended. */
  endedAt?: number
  /** Only for an open poll with an end date: milliseconds until then by the clock of the server, filled by
   *  the caller. */
  endsIn?: number
  /** Only for a poll whose result does something, filled by the caller. */
  action?: PollActionState
}

type Vote = PollData['votes'][number]

/** Which answers count for whom: chat id to answer ids, only for people with at least one. */
function countedChoices(data: PollData): Map<string, string[]> {
  // Per person only the newest vote counts, even an invalid one; on equal time the higher event id, so
  // that every reader gets the same count. A vote later than the end is not looked at.
  const newest = new Map<string, Vote>()
  for (const vote of data.votes) {
    if (data.endedAt !== null && vote.ts > data.endedAt) continue
    const held = newest.get(vote.sender)
    if (!held || vote.ts > held.ts || (vote.ts === held.ts && vote.eventId > held.eventId)) {
      newest.set(vote.sender, vote)
    }
  }

  // People who left the room and people whose account was deleted still count.
  const known = new Set(data.poll.answers.map((answer) => answer.id))
  const counted = new Map<string, string[]>()
  for (const [sender, { answers }] of newest) {
    // No list, or an id that is no answer of the poll: no choice, and no older vote comes back.
    if (!answers || !answers.every((id) => known.has(id))) continue
    const chosen = [...new Set(answers.slice(0, data.poll.maxSelections))]
    if (chosen.length > 0) counted.set(sender, chosen)
  }
  return counted
}

// A hidden poll shows no counts until it has an end or its room is archived; in an archived room every vote
// in the room is counted, without a cut at the time of archiving, because nobody can vote there, and the
// poll does not count as ended. If the room is restored later the poll is open again and its counts are
// hidden again.
const isHidden = (data: PollData, archived: boolean): boolean => data.poll.hidden && data.endedAt === null && !archived

export function tallyPoll(data: PollData, viewerId: string, archived: boolean): PollResult {
  const counted = countedChoices(data)
  const hidden = isHidden(data, archived)
  const chosen = [...counted.values()]
  const ended = data.endedAt !== null
  return {
    answers: data.poll.answers.map(({ id }) => ({
      id,
      votes: hidden ? null : chosen.filter((ids) => ids.includes(id)).length,
    })),
    voters: counted.size,
    mine: counted.get(viewerId) ?? [],
    ended,
    hidden,
    canEnd: !ended && data.sender === viewerId,
    ...(data.poll.endsAt !== undefined && data.endedAt !== null ? { endedAt: data.endedAt } : {}),
  }
}

/** The chat ids of the counted voters per answer id; null unless the poll shows who voted and its result
 *  is not hidden. */
export function pollVoters(data: PollData, archived: boolean): Map<string, string[]> | null {
  if (!data.poll.showVoters || isHidden(data, archived)) return null
  const counted = [...countedChoices(data)]
  return new Map(
    data.poll.answers.map(({ id }) => [id, counted.filter(([, ids]) => ids.includes(id)).map(([sender]) => sender)]),
  )
}
