// What the result of an ended poll with an action leads to. Pure: the caller counts with tallyPoll, the
// same count as the card shows, and says what time it is.
import { END_BEFORE_START_MS } from '$lib/components/messaging/poll-meeting'
import type { PollResult } from '../polls/poll-tally'

// The form says the same margin before it sends, so it is kept with the form.
export { END_BEFORE_START_MS }

/** What the creator of the poll chose, by answer id. A date is an instant with its offset or Z. */
export type PollActionPlan =
  | { kind: 'meeting'; title: string; place: string; minutes: number; starts: Record<string, string> }
  | { kind: 'task'; title: string; creates: string[] }

export type PollDecision =
  /** Carry out what the plan says for this answer. */
  | { result: 'answer'; answerId: string }
  /** The winning date is not in the future. */
  | { result: 'past'; answerId: string }
  /** too_few: under two people voted. tie: of a task poll. no_task: what won creates none. */
  | { result: 'too_few' | 'tie' | 'no_task' }

const MIN_VOTERS = 2

/** A row falls due this long after the end of its poll, so that votes of the last second are in. */
export const RUN_DELAY_SECONDS = 30

function startOf(plan: Extract<PollActionPlan, { kind: 'meeting' }>, answerId: string): number {
  const at = Date.parse(plan.starts[answerId] ?? '')
  if (Number.isNaN(at)) throw new Error(`poll action: no date for answer ${answerId}`)
  return at
}

export function decidePoll(plan: PollActionPlan, tally: Pick<PollResult, 'answers' | 'voters'>, now: Date): PollDecision {
  if (tally.answers.some((answer) => answer.votes === null)) throw new Error('poll action: the counts are hidden')
  if (tally.voters < MIN_VOTERS) return { result: 'too_few' }
  const most = Math.max(...tally.answers.map((answer) => answer.votes!))
  const top = tally.answers.filter((answer) => answer.votes === most).map((answer) => answer.id)

  if (plan.kind === 'task') {
    if (!top.some((id) => plan.creates.includes(id))) return { result: 'no_task' }
    return top.length > 1 ? { result: 'tie' } : { result: 'answer', answerId: top[0]! }
  }

  // of tied dates the earlier one
  const [winner] = top.map((id) => ({ id, at: startOf(plan, id) })).toSorted((a, b) => a.at - b.at)
  return { result: winner!.at > now.getTime() ? 'answer' : 'past', answerId: winner!.id }
}
