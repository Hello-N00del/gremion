// Polls in the chat: the event types of MSC3381 and the parser of a poll start. The app and the messages
// service each hold this file, byte for byte the same, so it imports nothing.
//
// These are the unstable names, the ones used in present room versions. The stable names (m.poll.start and
// so on) belong to a later room version and are not read.

export const POLL_START = 'org.matrix.msc3381.poll.start'
export const POLL_RESPONSE = 'org.matrix.msc3381.poll.response'
export const POLL_END = 'org.matrix.msc3381.poll.end'

const DISCLOSED = 'org.matrix.msc3381.poll.disclosed'
const TEXT = 'org.matrix.msc1767.text'
const MAX_ANSWERS = 20

/** A poll as its start event describes it. */
export interface PollInfo {
  question: string
  answers: { id: string; text: string }[]
  maxSelections: number
  /** The result is shown only after the end. */
  hidden: boolean
}

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? (value as Fields) : {})
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** The poll in the content of a start event; null when it cannot be shown: no question, no answer, or an
 *  answer whose id or text is not a text, is empty, or whose id repeats. */
export function parsePollStart(content: unknown): PollInfo | null {
  const start = fields(fields(content)[POLL_START])
  const question = fields(start.question)[TEXT]
  if (!isText(question) || !Array.isArray(start.answers)) return null

  const answers: PollInfo['answers'] = []
  for (const entry of start.answers.slice(0, MAX_ANSWERS)) {
    const { id, [TEXT]: text } = fields(entry)
    if (!isText(id) || !isText(text) || answers.some((a) => a.id === id)) return null
    answers.push({ id, text })
  }
  if (answers.length === 0) return null

  const max = start.max_selections
  return {
    question,
    answers,
    maxSelections: typeof max === 'number' && max >= 1 ? Math.floor(max) : 1,
    hidden: start.kind !== DISCLOSED,
  }
}
