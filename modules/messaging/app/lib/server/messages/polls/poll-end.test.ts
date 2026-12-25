// The end date of a poll: how a start event says it, and when reading the poll says that it is over.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePollStart, pollEndedAt, readPoll } from './poll-events'
import { pollVoters, tallyPoll } from './poll-tally'

const START = 'org.matrix.msc3381.poll.start'
const RESPONSE = 'org.matrix.msc3381.poll.response'
const END = 'org.matrix.msc3381.poll.end'
const TEXT = 'org.matrix.msc1767.text'
const ENDS_AT = 'org.gremion.poll.ends_at'

const DAY = 86_400_000
const SENT = Date.UTC(2027, 0, 10, 12, 0)
const DUE = SENT + 2 * DAY
const CREATOR = '@a:matrix.test'
const VOTER = '@b:matrix.test'

const poll = {
  kind: 'org.matrix.msc3381.poll.disclosed',
  max_selections: 1,
  question: { [TEXT]: 'Which day?' },
  answers: [{ id: '1', [TEXT]: 'Monday' }, { id: '2', [TEXT]: 'Tuesday' }],
}
const PARSED = {
  question: 'Which day?',
  answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }],
  maxSelections: 1,
  hidden: false,
}

const parse = (endsAt: unknown) => parsePollStart({ [START]: poll, [ENDS_AT]: endsAt }, SENT)

describe('parsePollStart: the end date', () => {
  it.each([
    ['two days ahead', DUE],
    ['a year ahead', SENT + 365 * DAY],
    ['366 days ahead, a year with a leap day', SENT + 366 * DAY],
    // The date is checked against the clock of the app, the start is stamped by the chat server.
    ['366 days and a few seconds ahead', SENT + 366 * DAY + 5_000],
    ['a few seconds before the start was stamped', SENT - 5_000],
  ])('reads a date %s', (_name, endsAt) => {
    expect(parse(endsAt)).toStrictEqual({ ...PARSED, endsAt })
  })

  it.each([
    ['text', String(DUE)],
    ['a date text', '2027-01-12T12:00:00Z'],
    ['an object', {}],
    ['null', null],
    ['true', true],
    ['negative', -DUE],
    ['zero', 0],
    ['huge', 1e300],
    ['no whole number', DUE + 0.5],
    ['not a number', Number.NaN],
    ['more than a year ahead', SENT + 400 * DAY],
    ['in the past when the poll was made', SENT - DAY],
    ['a minute or more before the start', SENT - 60_000],
    ['past the slack above a year', SENT + 366 * DAY + 60_001],
  ])('ignores a date that is %s and keeps the poll', (_name, endsAt) => {
    expect(parse(endsAt)).toStrictEqual(PARSED)
  })

  it('leaves the field out without a date', () => {
    expect(parsePollStart({ [START]: poll }, SENT)).toStrictEqual(PARSED)
  })
})

describe('pollEndedAt', () => {
  it.each([
    ['open, without a date', undefined, null, DUE + 1, null],
    ['open, before the date', DUE, null, DUE - 1, null],
    ['over, exactly at the date', DUE, null, DUE, DUE],
    ['over, after the date', DUE, null, DUE + DAY, DUE],
    ['ended by an event, without a date', undefined, SENT + 5, DUE, SENT + 5],
    ['ended by an event before the date is reached', DUE, SENT + 5, SENT + 10, SENT + 5],
    ['ended by an event earlier than the date', DUE, SENT + 5, DUE + DAY, SENT + 5],
    ['ended by the date, earlier than a later event', DUE, DUE + 5, DUE + DAY, DUE],
  ])('says of a poll that is %s', (_name, endsAt, event, now, ended) => {
    expect(pollEndedAt(endsAt, event, now)).toBe(ended)
  })
})

describe('readPoll: a poll with an end date', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const vote = (sender: string, ts: number, answer = '1') => ({
    event_id: `$vote-${sender}-${ts}`,
    sender,
    type: RESPONSE,
    origin_server_ts: ts,
    content: { [RESPONSE]: { answers: [answer] } },
  })
  const end = (ts: number) => ({ event_id: `$end-${ts}`, sender: CREATOR, type: END, origin_server_ts: ts, content: {} })

  async function read(now: number, chunk: unknown[] = [], content: Record<string, unknown> = {}) {
    vi.setSystemTime(now)
    const start = {
      sender: CREATOR,
      type: START,
      origin_server_ts: SENT,
      content: { [START]: poll, [ENDS_AT]: DUE, ...content },
    }
    const data = await readPoll(start, async () => ({ chunk }), async () => ({}))
    if (!data) throw new Error('no poll')
    return data
  }

  it.each([
    ['open a millisecond before the date', DUE - 1, null],
    ['over exactly at the date', DUE, DUE],
    ['over after the date', DUE + DAY, DUE],
  ])('is %s', async (_name, now, endedAt) => {
    expect((await read(now)).endedAt).toBe(endedAt)
  })

  it('takes an end that was sent before the date', async () => {
    expect((await read(DUE + DAY, [end(SENT + 5)])).endedAt).toBe(SENT + 5)
  })

  it('takes the date before an end that was sent after it', async () => {
    expect((await read(DUE + DAY, [end(DUE + 5)])).endedAt).toBe(DUE)
  })

  it('counts a vote at the date and none a millisecond later', async () => {
    const data = await read(DUE + DAY, [vote(CREATOR, DUE), vote(VOTER, DUE + 1)])

    const result = tallyPoll(data, VOTER, false)
    expect(result).toMatchObject({ ended: true, voters: 1, mine: [], canEnd: false })
    expect(result.answers.map((a) => a.votes)).toEqual([1, 0])
  })

  it('opens a hidden result, with its names, once the date has passed', async () => {
    const hidden = {
      [START]: { ...poll, kind: 'org.matrix.msc3381.poll.undisclosed' },
      'org.gremion.poll.show_voters': true,
    }
    const before = await read(DUE - 1, [vote(VOTER, SENT + 1)], hidden)
    expect(tallyPoll(before, CREATOR, false)).toMatchObject({ hidden: true, ended: false, canEnd: true })
    expect(pollVoters(before, false)).toBeNull()

    const after = await read(DUE, [vote(VOTER, SENT + 1)], hidden)
    expect(tallyPoll(after, CREATOR, false)).toMatchObject({ hidden: false, ended: true, canEnd: false })
    expect(pollVoters(after, false)?.get('1')).toEqual([VOTER])
  })

  it('stays open without a date however late it is read', async () => {
    const data = await read(DUE + 400 * DAY, [vote(VOTER, DUE + DAY)], { [ENDS_AT]: undefined })

    expect(data.endedAt).toBeNull()
    expect(tallyPoll(data, VOTER, false)).toMatchObject({ ended: false, voters: 1 })
  })
})
