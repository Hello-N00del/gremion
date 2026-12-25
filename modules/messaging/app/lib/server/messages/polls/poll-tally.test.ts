// The counting of a poll, as MSC3381 says it, and who counts for which answer.
import { describe, expect, it } from 'vitest'
import type { PollData, PollInfo } from './poll-events'
import { pollVoters, tallyPoll } from './poll-tally'

const CREATOR = '@creator:matrix.test'
const A = '@a:matrix.test'
const B = '@b:matrix.test'
const C = '@c:matrix.test'

const POLL: PollInfo = {
  question: 'Which day?',
  answers: [{ id: '1', text: 'Monday' }, { id: '2', text: 'Tuesday' }, { id: '3', text: 'Friday' }],
  maxSelections: 1,
  hidden: false,
}

type Vote = PollData['votes'][number]
const vote = (sender: string, answers: string[] | null, ts = 10, eventId = `$${sender}-${ts}`): Vote => ({
  eventId,
  sender,
  ts,
  answers,
})

interface Case {
  votes?: Vote[]
  poll?: Partial<PollInfo>
  endedAt?: number | null
}
const data = ({ votes = [], poll = {}, endedAt = null }: Case = {}): PollData => ({
  poll: { ...POLL, ...poll },
  sender: CREATOR,
  endedAt,
  votes,
})

/** The counts per answer id, in the order of the poll. */
const counts = (d: PollData, archived = false) => tallyPoll(d, A, archived).answers.map((a) => a.votes)

describe('tallyPoll: which vote counts', () => {
  it.each<[string, Case, number[], number]>([
    ['no vote', {}, [0, 0, 0], 0],
    ['one vote each', { votes: [vote(A, ['1']), vote(B, ['2']), vote(C, ['2'])] }, [1, 2, 0], 3],
    ['only the newest vote of a person', { votes: [vote(A, ['2'], 20), vote(A, ['1'], 10)] }, [0, 1, 0], 1],
    ['a changed vote leaves the old answer', { votes: [vote(A, ['1'], 10), vote(A, ['3'], 11)] }, [0, 0, 1], 1],
    ['a withdrawn vote leaves the old answer', { votes: [vote(A, ['1'], 10), vote(A, [], 11)] }, [0, 0, 0], 0],
    ['on equal time the higher event id', { votes: [vote(A, ['2'], 10, '$b'), vote(A, ['1'], 10, '$a')] }, [0, 1, 0], 1],
    ['on equal time the higher event id, given last', { votes: [vote(A, ['1'], 10, '$a'), vote(A, ['2'], 10, '$b')] }, [0, 1, 0], 1],
    ['a later time before a higher event id', { votes: [vote(A, ['1'], 11, '$a'), vote(A, ['2'], 10, '$b')] }, [1, 0, 0], 1],
    ['a vote at the time of the end', { endedAt: 20, votes: [vote(A, ['1'], 20)] }, [1, 0, 0], 1],
    ['no vote later than the end', { endedAt: 20, votes: [vote(A, ['1'], 21)] }, [0, 0, 0], 0],
    ['the vote before the end when a later one follows', { endedAt: 20, votes: [vote(A, ['1'], 19), vote(A, ['2'], 21)] }, [1, 0, 0], 1],
    ['the vote before the end when a later invalid one follows', { endedAt: 20, votes: [vote(A, ['1'], 19), vote(A, null, 21)] }, [1, 0, 0], 1],
    ['nothing for an invalid vote, and no older one back', { votes: [vote(A, ['1'], 10), vote(A, null, 11)] }, [0, 0, 0], 0],
    ['nothing for an unknown id, and no older one back', { votes: [vote(A, ['1'], 10), vote(A, ['9'], 11)] }, [0, 0, 0], 0],
    ['nothing when an id beyond the allowed number is unknown', { votes: [vote(A, ['1', '9'])] }, [0, 0, 0], 0],
    ['nothing for an empty id', { votes: [vote(A, [''])] }, [0, 0, 0], 0],
    ['several answers where allowed', { poll: { maxSelections: 3 }, votes: [vote(A, ['1', '3']), vote(B, ['3'])] }, [1, 0, 2], 2],
    ['the first answers up to the allowed number', { poll: { maxSelections: 2 }, votes: [vote(A, ['3', '1', '2'])] }, [1, 0, 1], 1],
    ['one answer of several where one is allowed', { votes: [vote(A, ['2', '1'])] }, [0, 1, 0], 1],
    ['a repeated answer once, counted after the cut', { poll: { maxSelections: 2 }, votes: [vote(A, ['1', '1', '2'])] }, [1, 0, 0], 1],
  ])('counts %s', (_name, given, expected, voters) => {
    const result = tallyPoll(data(given), A, false)

    expect(result.answers).toStrictEqual(expected.map((votes, i) => ({ id: String(i + 1), votes })))
    expect(result.voters).toBe(voters)
  })

  it('counts an invalid vote for nobody, also when an answer has an empty id', () => {
    const d = data({ poll: { answers: [{ id: '', text: 'none' }] }, votes: [vote(A, null)] })

    expect(tallyPoll(d, A, false)).toMatchObject({ answers: [{ id: '', votes: 0 }], voters: 0, mine: [] })
  })
})

describe('tallyPoll: the viewer and the end', () => {
  const votes = [vote(A, ['1'], 10), vote(B, ['2'], 10)]

  it('names the counted answers of the viewer only', () => {
    expect(tallyPoll(data({ votes }), B, false).mine).toEqual(['2'])
    expect(tallyPoll(data({ votes }), C, false).mine).toEqual([])
  })

  it.each([
    ['the creator of an open poll', CREATOR, null, true, false],
    ['somebody else on an open poll', A, null, false, false],
    ['the creator of an ended poll', CREATOR, 30, false, true],
  ])('says for %s whether it can be ended', (_name, viewer, endedAt, canEnd, ended) => {
    expect(tallyPoll(data({ endedAt }), viewer, false)).toMatchObject({ canEnd, ended })
  })
})

describe('tallyPoll: a hidden result', () => {
  const votes = [vote(A, ['1'], 10), vote(B, ['2'], 10)]
  const hidden = (endedAt: number | null = null) => data({ poll: { hidden: true }, votes, endedAt })

  it('holds no counts while open, but the number of voters and the own choice', () => {
    expect(tallyPoll(hidden(), A, false)).toStrictEqual({
      answers: [{ id: '1', votes: null }, { id: '2', votes: null }, { id: '3', votes: null }],
      voters: 2,
      mine: ['1'],
      ended: false,
      hidden: true,
      canEnd: false,
    })
  })

  it('shows the counts after the end', () => {
    expect(counts(hidden(30))).toEqual([1, 1, 0])
    expect(tallyPoll(hidden(30), A, false)).toMatchObject({ hidden: false, ended: true })
  })

  it('shows the counts of an archived room, with the poll still not ended', () => {
    const late = data({ poll: { hidden: true }, votes: [...votes, vote(C, ['2'], 999_999)] })

    expect(counts(late, true)).toEqual([1, 2, 0])
    expect(tallyPoll(late, CREATOR, true)).toMatchObject({ hidden: false, ended: false, canEnd: true })
  })

  it('leaves the result of a poll that was never hidden as it is in an archived room', () => {
    expect(tallyPoll(data({ votes }), A, true)).toStrictEqual(tallyPoll(data({ votes }), A, false))
  })
})

describe('pollVoters', () => {
  const votes = [vote(A, ['1'], 10), vote(A, ['2', '1'], 11), vote(B, ['2'], 10), vote(C, null, 10)]
  const shown = (poll: Partial<PollInfo> = {}, endedAt: number | null = null) =>
    data({ poll: { showVoters: true, maxSelections: 2, ...poll }, votes, endedAt })

  it('gives the counted voters per answer, by the same rules as the counts', () => {
    expect(pollVoters(shown(), false)).toStrictEqual(new Map([['1', [A]], ['2', [A, B]], ['3', []]]))
    expect(counts(shown())).toEqual([1, 2, 0])
  })

  it('is null for a poll without the choice', () => {
    expect(pollVoters(data({ votes }), false)).toBeNull()
  })

  it('is null while the result is hidden', () => {
    expect(pollVoters(shown({ hidden: true }), false)).toBeNull()
  })

  it.each([
    ['after the end', 30, false],
    ['in an archived room', null, true],
  ])('gives the voters of a hidden poll %s', (_name, endedAt, archived) => {
    expect(pollVoters(shown({ hidden: true }, endedAt), archived)?.get('2')).toEqual([A, B])
  })

  it('never fills names into the counts', () => {
    expect(Object.keys(tallyPoll(shown(), A, false).answers[0]!)).toEqual(['id', 'votes'])
  })
})
