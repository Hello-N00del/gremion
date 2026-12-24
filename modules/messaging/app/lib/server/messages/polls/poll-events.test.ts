// The choice "show who voted" of a poll start, read by the parser.
import { describe, expect, it } from 'vitest'
import { parsePollStart } from './poll-events'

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
    expect(parsePollStart({ [START]: poll, [CHOICE]: true })).toStrictEqual({ ...PARSED, showVoters: true })
  })

  it.each([
    ['false', false],
    ['the text "true"', 'true'],
    ['the number 1', 1],
    ['null', null],
    ['an object', {}],
  ])('leaves the field out for %s', (_name, value) => {
    expect(parsePollStart({ [START]: poll, [CHOICE]: value })).toStrictEqual(PARSED)
  })

  it('leaves the field out when the key is missing', () => {
    expect(parsePollStart({ [START]: poll })).toStrictEqual(PARSED)
  })

  it('does not take the key from inside the poll object', () => {
    expect(parsePollStart({ [START]: { ...poll, [CHOICE]: true } })).toStrictEqual(PARSED)
  })
})
