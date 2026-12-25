// A poll start is written by poll-content.ts and read by poll-events.ts, each with its own copy of the names on the
// wire (poll-events.ts is shared with the messages service). What is written must read back as it was meant.
import { describe, expect, it } from 'vitest'
import { pollStartContent } from './poll-content'
import { parsePollStart } from './poll-events'

const poll = { question: 'Which day?', answers: ['Monday', 'Tuesday', 'Friday'], several: false, hidden: false, showVoters: false }

describe('a poll start reads back as it was written', () => {
  it.each([
    ['an open poll with one choice', {}, { maxSelections: 1, hidden: false }],
    ['a poll with a hidden result', { hidden: true }, { maxSelections: 1, hidden: true }],
    ['a poll that shows who voted', { showVoters: true }, { maxSelections: 1, hidden: false, showVoters: true }],
    ['a poll with several choices', { several: true }, { maxSelections: 3, hidden: false }],
  ])('%s', (_name, input, read) => {
    expect(parsePollStart(pollStartContent({ ...poll, ...input }), Date.now())).toEqual({
      question: 'Which day?',
      answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }, { id: '3', text: 'Friday' }],
      ...read,
    })
  })
})

describe('the end date of a written poll', () => {
  const now = Date.now()

  it('reads back', () => {
    expect(parsePollStart(pollStartContent({ ...poll, endsAt: now + 3_600_000 }), now)?.endsAt).toBe(now + 3_600_000)
  })

  it('leaves the content without its key when there is none', () => {
    expect(Object.keys(pollStartContent(poll))).not.toContain('org.gremion.poll.ends_at')
  })
})
