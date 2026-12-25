// Polls in the chat: the event types of MSC3381, the parser of a poll start, and the reading of a poll with
// its votes and its end, which an event or its end date makes. The app and the messages service each hold this file, byte for byte the same, so it
// imports nothing; the requests to the chat server are made by the caller.
//
// These are the unstable names, the ones used in present room versions. The stable names (m.poll.start and
// so on) belong to a later room version and are not read.

export const POLL_START = 'org.matrix.msc3381.poll.start'
export const POLL_RESPONSE = 'org.matrix.msc3381.poll.response'
export const POLL_END = 'org.matrix.msc3381.poll.end'

const DISCLOSED = 'org.matrix.msc3381.poll.disclosed'
const TEXT = 'org.matrix.msc1767.text'
// Our own key in the content of a start event, beside the poll; other clients ignore it.
const SHOW_VOTERS = 'org.gremion.poll.show_voters'
// Our own key for the end date, in milliseconds since 1970; other clients ignore it too.
const ENDS_AT = 'org.gremion.poll.ends_at'
/** How far ahead of its creation a poll may end: a year, with room for a leap day. */
const MAX_AHEAD_MS = 366 * 86_400_000
/** How much the clock of the app, which checks a new date, and the clock of the chat server, which stamps
 *  the start, may differ. */
export const POLL_CLOCK_SLACK_MS = 60_000
const MAX_ANSWERS = 20
// The relations of a poll are read 500 at a time. More than 10 pages is an error: a count over a part of
// the votes would be wrong.
const RELATIONS_PER_PAGE = 500
const MAX_RELATION_PAGES = 10

/** Whether an event of this type belongs to a poll: its start, a vote or an end. */
export const isPollType = (type: string): boolean => type === POLL_START || type === POLL_RESPONSE || type === POLL_END

/** A poll as its start event describes it. */
export interface PollInfo {
  question: string
  answers: { id: string; text: string }[]
  maxSelections: number
  /** The result is shown only after the end. */
  hidden: boolean
  /** The result also shows who voted for what. Chosen by the creator with the start event and never
   *  changed later: edits of a poll are not applied. Absent means counts only. */
  showVoters?: true
  /** The poll ends by itself at this time (milliseconds since 1970). Chosen with the start event and never
   *  changed later. */
  endsAt?: number
}

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields => (typeof value === 'object' && value !== null ? (value as Fields) : {})
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** Whether value is an end date for a poll that is made at `madeAt`: a time after that, at most a year on.
 *  slack widens both limits. */
export function isPollEndDate(value: unknown, madeAt: number, slack = 0): value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return false
  return value > madeAt - slack && value <= madeAt + MAX_AHEAD_MS + slack
}

/** When a poll was over: its first end event or its end date, whichever came first, once that date is
 *  reached; null while it is open. `now` is the time of the server that asks. The one place that says when a
 *  poll ends. */
export function pollEndedAt(endsAt: number | undefined, eventAt: number | null, now: number): number | null {
  if (endsAt === undefined || now < endsAt) return eventAt
  return eventAt === null ? endsAt : Math.min(eventAt, endsAt)
}

/** The poll in the content of a start event, which the chat server stamped `sentAt`; null when it cannot be shown: no question, no answer, or an
 *  answer whose id or text is not a text, is empty, or whose id repeats. */
export function parsePollStart(content: unknown, sentAt: number): PollInfo | null {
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
  const endsAt = fields(content)[ENDS_AT]
  return {
    question,
    answers,
    maxSelections: typeof max === 'number' && max >= 1 ? Math.floor(max) : 1,
    hidden: start.kind !== DISCLOSED,
    ...(fields(content)[SHOW_VOTERS] === true ? { showVoters: true as const } : {}),
    // A date that is no end date is left out; the poll is shown all the same.
    ...(isPollEndDate(endsAt, sentAt, POLL_CLOCK_SLACK_MS) ? { endsAt } : {}),
  }
}

/** A poll as read for its result: the start, when it ended, and every vote on it. */
export interface PollData {
  poll: PollInfo
  /** Who created the poll. */
  sender: string
  /** When the poll ended, by pollEndedAt; null while it is open. */
  endedAt: number | null
  /** Every vote event, also replaced and late ones. answers is null when it holds no list of texts: such a
   *  vote still replaces the older ones of its sender. */
  votes: { eventId: string; sender: string; ts: number; answers: string[] | null }[]
}

/** An event as the chat server serves it. */
interface ServedEvent {
  event_id?: string
  sender: string
  type: string
  content?: unknown
  origin_server_ts: number
  unsigned?: { redacted_because?: unknown }
}

/** One page of the relations of an event. */
interface RelationsPage {
  chunk: (ServedEvent & { event_id: string })[]
  next_batch?: string
}

/** Who may end the poll of somebody else: the level that may redact, the moderator of MSC3381. The levels
 *  are the ones of the room as it is now. */
function mayModerate(powerLevels: unknown, userId: string): boolean {
  const levels = fields(powerLevels)
  const level = (value: unknown, fallback: number) => (typeof value === 'number' ? value : fallback)
  return level(fields(levels.users)[userId], level(levels.users_default, 0)) >= level(levels.redact, 50)
}

function toVote(event: RelationsPage['chunk'][number]): PollData['votes'][number] {
  const answers = fields(fields(event.content)[POLL_RESPONSE]).answers
  return {
    eventId: event.event_id,
    sender: event.sender,
    ts: event.origin_server_ts,
    answers: Array.isArray(answers) && answers.every((a) => typeof a === 'string') ? answers : null,
  }
}

/** Every relation that relationsPage gives, page by page. */
async function readRelations(relationsPage: (query: string) => Promise<unknown>): Promise<RelationsPage['chunk']> {
  const relations: RelationsPage['chunk'] = []
  let from: string | undefined
  for (let pages = 0; pages === 0 || from; pages++) {
    if (pages === MAX_RELATION_PAGES) throw new Error(`Poll relations exceed ${MAX_RELATION_PAGES} pages`)
    const query = new URLSearchParams({ limit: String(RELATIONS_PER_PAGE) })
    if (from) query.set('from', from)
    const page = (await relationsPage(query.toString())) as RelationsPage
    relations.push(...page.chunk)
    from = page.next_batch
  }
  return relations
}

/** The ends that count: sent by the creator of the poll, or by somebody who may moderate the room. */
async function endsThatCount(
  relations: RelationsPage['chunk'],
  creator: string,
  powerLevels: () => Promise<unknown>,
): Promise<RelationsPage['chunk']> {
  const ends = relations.filter((e) => e.type === POLL_END)
  if (ends.every((e) => e.sender === creator)) return ends
  const levels = await powerLevels()
  return ends.filter((e) => e.sender === creator || mayModerate(levels, e.sender))
}

/** The poll that `start` opens, with all its votes. null when there is no poll to show: no event, not a poll
 *  start, redacted, malformed, or an edit of a poll. relationsPage reads one page of the m.reference
 *  relations of the event; powerLevels reads the power levels of the room and is only called when somebody
 *  other than the creator sent an end. Both throw when the chat server refuses or fails. */
export async function readPoll(
  start: ServedEvent | null,
  relationsPage: (query: string) => Promise<unknown>,
  powerLevels: () => Promise<unknown>,
): Promise<PollData | null> {
  if (start?.type !== POLL_START || start.unsigned?.redacted_because) return null
  if (fields(fields(start.content)['m.relates_to']).rel_type === 'm.replace') return null
  const poll = parsePollStart(start.content, start.origin_server_ts)
  if (!poll) return null

  const relations = await readRelations(relationsPage)
  const ends = await endsThatCount(relations, start.sender, powerLevels)
  const eventAt = ends.length > 0 ? Math.min(...ends.map((e) => e.origin_server_ts)) : null
  return {
    poll,
    sender: start.sender,
    endedAt: pollEndedAt(poll.endsAt, eventAt, Date.now()),
    votes: relations.filter((e) => e.type === POLL_RESPONSE).map(toVote),
  }
}

/** The ids of the ends that count on the poll that `start` opens. The start may be redacted: the text of an
 *  end holds the question, the answers and the counts, so a deleted poll takes its ends along. relationsPage
 *  and powerLevels are as for readPoll. */
export async function readPollEndIds(
  start: ServedEvent | null,
  relationsPage: (query: string) => Promise<unknown>,
  powerLevels: () => Promise<unknown>,
): Promise<string[]> {
  if (start?.type !== POLL_START) return []
  const relations = await readRelations(relationsPage)
  const ends = await endsThatCount(relations, start.sender, powerLevels)
  return ends.filter((e) => !e.unsigned?.redacted_because).map((e) => e.event_id)
}
