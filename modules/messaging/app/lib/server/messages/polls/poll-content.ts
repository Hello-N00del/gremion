// The content of the events the poll routes send (MSC3381, unstable names). What a start event holds is read
// back by the parser in poll-events.ts.
import { POLL_END, POLL_RESPONSE, POLL_START, type PollInfo } from './poll-events'
import type { PollResult } from './poll-tally'

const DISCLOSED = 'org.matrix.msc3381.poll.disclosed'
const UNDISCLOSED = 'org.matrix.msc3381.poll.undisclosed'
// The text of the event for clients that do not know polls.
const TEXT = 'org.matrix.msc1767.text'
// Our own key beside the poll: the result also shows who voted. Absent means counts only.
const SHOW_VOTERS = 'org.gremion.poll.show_voters'
// Our own key too: when the poll ends by itself, in milliseconds since 1970.
const ENDS_AT = 'org.gremion.poll.ends_at'

export function pollStartContent(input: {
  question: string
  answers: string[]
  several: boolean
  hidden: boolean
  showVoters: boolean
  endsAt?: number
}): Record<string, unknown> {
  return {
    [POLL_START]: {
      kind: input.hidden ? UNDISCLOSED : DISCLOSED,
      max_selections: input.several ? input.answers.length : 1,
      question: { [TEXT]: input.question },
      answers: input.answers.map((text, i) => ({ id: String(i + 1), [TEXT]: text })),
    },
    [TEXT]: [input.question, ...input.answers.map((text, i) => `${i + 1}. ${text}`)].join('\n'),
    ...(input.showVoters ? { [SHOW_VOTERS]: true } : {}),
    ...(input.endsAt !== undefined ? { [ENDS_AT]: input.endsAt } : {}),
  }
}

/** How a vote and an end name their poll. */
const relatesTo = (pollId: string) => ({ 'm.relates_to': { rel_type: 'm.reference', event_id: pollId } })

/** A vote; an empty list withdraws it. */
export function pollResponseContent(pollId: string, answers: string[]): Record<string, unknown> {
  return { ...relatesTo(pollId), [POLL_RESPONSE]: { answers } }
}

/** The end of a poll. Its text is the question and "answer: count" per line: no sentence, so no language, and
 *  never a name. */
export function pollEndContent(pollId: string, poll: PollInfo, counts: PollResult['answers']): Record<string, unknown> {
  const texts = new Map(poll.answers.map((answer) => [answer.id, answer.text]))
  return {
    ...relatesTo(pollId),
    [POLL_END]: {},
    [TEXT]: [poll.question, ...counts.map(({ id, votes }) => `${texts.get(id)}: ${votes}`)].join('\n'),
  }
}
