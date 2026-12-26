import { describe, expect, it } from 'vitest'
import { decidePoll, type PollActionPlan } from './rule'

const NOW = new Date('2027-01-05T12:00:00Z')

/** Three dates; answer 2 is the earliest, so the answer order and the date order differ. */
const meeting: PollActionPlan = {
  kind: 'meeting',
  title: 'Haushaltsrunde',
  place: '',
  minutes: 60,
  starts: { '1': '2027-01-13T17:00:00Z', '2': '2027-01-12T17:00:00Z', '3': '2027-01-14T17:00:00Z' },
}

/** Answers 1 and 2 create the task, answer 3 ("no") does not. */
const task: PollActionPlan = { kind: 'task', title: 'Raum buchen', creates: ['1', '2'] }

const tally = (voters: number, ...votes: number[]) => ({
  voters,
  answers: votes.map((n, i) => ({ id: String(i + 1), votes: n })),
})

describe('fewer than two people voted', () => {
  it('nobody voted: nothing', () => {
    expect(decidePoll(meeting, tally(0, 0, 0, 0), NOW)).toEqual({ result: 'too_few' })
  })

  it('one person who chose every date is still one person', () => {
    expect(decidePoll(meeting, tally(1, 1, 1, 1), NOW)).toEqual({ result: 'too_few' })
    expect(decidePoll(task, tally(1, 1, 0, 0), NOW)).toEqual({ result: 'too_few' })
  })

  it('two people are enough', () => {
    expect(decidePoll(meeting, tally(2, 0, 0, 2), NOW)).toEqual({ result: 'answer', answerId: '3' })
  })
})

describe('a date poll', () => {
  it('the date with the most votes wins', () => {
    expect(decidePoll(meeting, tally(3, 3, 2, 1), NOW)).toEqual({ result: 'answer', answerId: '1' })
  })

  it('a tie goes to the earlier date, whatever the order of the answers', () => {
    expect(decidePoll(meeting, tally(2, 2, 2, 1), NOW)).toEqual({ result: 'answer', answerId: '2' })
  })

  it('compares the dates as instants, not as text', () => {
    const plan: PollActionPlan = {
      ...meeting,
      starts: { '1': '2027-01-12T17:00:00+02:00', '2': '2027-01-12T16:00:00Z' },
    }
    expect(decidePoll(plan, tally(2, 1, 1), NOW)).toEqual({ result: 'answer', answerId: '1' })
  })

  it('a winning date that has passed enters nothing, also at its start instant', () => {
    expect(decidePoll(meeting, tally(2, 0, 2, 0), new Date('2027-01-12T17:00:00Z'))).toEqual({ result: 'past', answerId: '2' })
    expect(decidePoll(meeting, tally(2, 0, 2, 0), new Date('2027-01-12T16:59:59Z'))).toEqual({ result: 'answer', answerId: '2' })
  })

  it('a tie whose earlier date has passed does not move on to the later one', () => {
    expect(decidePoll(meeting, tally(2, 2, 2, 0), new Date('2027-01-13T00:00:00Z'))).toEqual({ result: 'past', answerId: '2' })
  })
})

describe('a task poll', () => {
  it('a winning answer with the tick creates the task', () => {
    expect(decidePoll(task, tally(3, 1, 2, 0), NOW)).toEqual({ result: 'answer', answerId: '2' })
  })

  it('a winning answer without the tick creates none', () => {
    expect(decidePoll(task, tally(3, 1, 0, 2), NOW)).toEqual({ result: 'no_task' })
  })

  it('a tie with a ticked answer among the tied creates none and is a tie', () => {
    expect(decidePoll(task, tally(2, 1, 0, 1), NOW)).toEqual({ result: 'tie' })
    expect(decidePoll(task, tally(2, 1, 1, 0), NOW)).toEqual({ result: 'tie' })
  })

  it('a tie with no ticked answer among the tied counts as no task', () => {
    const plan: PollActionPlan = { kind: 'task', title: 'Raum buchen', creates: ['1'] }
    expect(decidePoll(plan, tally(2, 0, 1, 1), NOW)).toEqual({ result: 'no_task' })
  })
})

describe('input that cannot be decided on', () => {
  it('refuses hidden counts instead of reading them as zero', () => {
    const hidden = { voters: 2, answers: [{ id: '1', votes: null }, { id: '2', votes: null }] }
    expect(() => decidePoll(meeting, hidden, NOW)).toThrow('hidden')
  })

  it('refuses a date poll whose winning answer has no readable date', () => {
    expect(() => decidePoll({ ...meeting, starts: {} }, tally(2, 2), NOW)).toThrow('no date')
    expect(() => decidePoll({ ...meeting, starts: { '1': 'soon' } }, tally(2, 2), NOW)).toThrow('no date')
  })
})
