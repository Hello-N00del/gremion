// The choice "show who voted" of a poll start, read by the parser, and the ids of a poll's ends.
import { describe, expect, it, vi } from 'vitest'
import { parsePollStart, readPollEndIds } from './poll-events'

const START = 'org.matrix.msc3381.poll.start'
const TEXT = 'org.matrix.msc1767.text'
const CHOICE = 'org.gremion.poll.show_voters'

const poll = {
  kind: 'org.matrix.msc3381.poll.disclosed',
  max_selections: 1,
  question: { [TEXT]: 'Which day?' },
  answers: [{ id: '1', [TEXT]: 'Monday' }],
}
const PARSED = { question: 'Which day?', answers: [{ id: '1', text: 'Monday' }], maxSelections: 1, hidden: false }

describe('parsePollStart: show who voted', () => {
  it('is set when the content holds the value true beside the poll', () => {
    expect(parsePollStart({ [START]: poll, [CHOICE]: true }, 10)).toStrictEqual({ ...PARSED, showVoters: true })
  })

  it.each([
    ['false', false],
    ['the text "true"', 'true'],
    ['the number 1', 1],
    ['null', null],
    ['an object', {}],
  ])('leaves the field out for %s', (_name, value) => {
    expect(parsePollStart({ [START]: poll, [CHOICE]: value }, 10)).toStrictEqual(PARSED)
  })

  it('leaves the field out when the key is missing', () => {
    expect(parsePollStart({ [START]: poll }, 10)).toStrictEqual(PARSED)
  })

  it('does not take the key from inside the poll object', () => {
    expect(parsePollStart({ [START]: { ...poll, [CHOICE]: true } }, 10)).toStrictEqual(PARSED)
  })
})

describe('readPollEndIds: the ends that go with a deleted poll', () => {
  const END = 'org.matrix.msc3381.poll.end'
  const creator = '@a:matrix.test'
  const moderator = '@mod:matrix.test'
  const start = (more: Record<string, unknown> = {}) => ({
    sender: creator,
    type: START,
    origin_server_ts: 10,
    content: { [START]: poll },
    ...more,
  })
  const redacted = () => start({ content: {}, unsigned: { redacted_because: { type: 'm.room.redaction' } } })
  const end = (id: string, sender: string, more: Record<string, unknown> = {}) => ({
    event_id: id,
    sender,
    type: END,
    origin_server_ts: 12,
    content: {},
    ...more,
  })
  const levels = vi.fn(async () => ({ users: { [moderator]: 50 } }))
  const one = (chunk: unknown[]) => vi.fn(async (_query: string) => ({ chunk }))

  it.each([
    ['open', start()],
    ['redacted', redacted()],
  ])('names the ends of the creator and of a moderator when the start is %s', async (_name, event) => {
    const page = one([end('$mine', creator), end('$moderator', moderator), end('$member', '@b:matrix.test')])

    expect(await readPollEndIds(event, page, levels)).toEqual(['$mine', '$moderator'])
  })

  it('names no vote and no end that is redacted already', async () => {
    const page = one([
      { ...end('$vote', creator), type: 'org.matrix.msc3381.poll.response' },
      end('$gone', creator, { unsigned: { redacted_because: {} } }),
      end('$left', creator),
    ])

    expect(await readPollEndIds(start(), page, levels)).toEqual(['$left'])
  })

  it('reads every page', async () => {
    const page = vi.fn(async (query: string) =>
      query.includes('from=next') ? { chunk: [end('$second', creator)] } : { chunk: [end('$first', creator)], next_batch: 'next' },
    )

    expect(await readPollEndIds(start(), page, levels)).toEqual(['$first', '$second'])
  })

  it.each([
    ['there is no event', null],
    ['it is a message', start({ type: 'm.room.message' })],
  ])('asks for nothing when %s', async (_name, event) => {
    const page = one([end('$mine', creator)])

    expect(await readPollEndIds(event, page, levels)).toEqual([])
    expect(page).not.toHaveBeenCalled()
  })
})
