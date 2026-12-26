// The rules of the date poll as the form applies them before it sends, and what it sends.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { differsFromGermanTime, emptyMeeting, endTooClose, meetingAction, meetingProblems, rowProblem, type MeetingDraft } from './poll-meeting'
import { END_BEFORE_START_MS } from '$lib/server/messages/poll-actions/rule'

const FIRST = '2027-01-12T18:00'
const SECOND = '2027-01-14T18:00'
const draft = (more: Partial<MeetingDraft> = {}): MeetingDraft => ({ title: 'Haushaltsrunde', dates: [FIRST, SECOND], minutes: 60, place: '', ...more })
const at = (field: string) => new Date(field).getTime()

// the dates of these tests lie ahead of this day
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-25T12:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('date poll: the empty form', () => {
  it('has two rows without a date, an hour and no title', () => {
    expect(emptyMeeting()).toStrictEqual({ title: '', dates: ['', ''], minutes: 60, place: '' })
  })
})

describe('date poll: what is missing', () => {
  it('finds nothing wrong with a full form', () => {
    expect(meetingProblems(draft())).toStrictEqual({ title: false, dates: null, minutes: false })
  })

  it.each(['', '   '])('wants a title: %j', (title) => {
    expect(meetingProblems(draft({ title })).title).toBe(true)
  })

  it('wants a date in every row', () => {
    expect(meetingProblems(draft({ dates: [FIRST, ''] })).dates).toBe('missing')
  })

  it('wants two rows', () => {
    expect(meetingProblems(draft({ dates: [FIRST] })).dates).toBe('missing')
  })

  it.each([
    // no date at all to the program: more than four digits for the year
    '202718-01-12T00:00',
    '20270-01-12T18:00',
    // a date, but long past
    '0027-01-12T18:00',
    '2026-12-24T18:00',
  ])('wants every date in the future: %s', (date) => {
    expect(meetingProblems(draft({ dates: [FIRST, date] })).dates).toBe('unfit')
    expect(rowProblem(date)).toBe('unfit')
  })

  it('does not read two unreadable dates as the same date twice', () => {
    expect(meetingProblems(draft({ dates: ['20270-01-12T18:00', '20271-01-12T18:00'] })).dates).toBe('unfit')
  })

  it('names what is wrong with one row', () => {
    expect([rowProblem(''), rowProblem(FIRST)]).toStrictEqual(['missing', null])
  })

  it('takes a date only once', () => {
    expect(meetingProblems(draft({ dates: [FIRST, SECOND, FIRST] })).dates).toBe('repeated')
  })

  it.each<[string | number, boolean]>([
    [1, false],
    [1440, false],
    ['90', false],
    [0, true],
    [1441, true],
    [1.5, true],
    ['', true],
  ])('takes a whole number of minutes up to a day: %j', (minutes, wrong) => {
    expect(meetingProblems(draft({ minutes })).minutes).toBe(wrong)
  })
})

describe('date poll: how early the poll must end', () => {
  it('is the margin of the server', () => {
    expect(END_BEFORE_START_MS).toBe(2 * 60_000)
  })

  it('takes an end that lies the margin before the first date, however the rows are ordered', () => {
    expect(endTooClose(at(FIRST) - END_BEFORE_START_MS, [SECOND, FIRST])).toBe(false)
  })

  it('does not take a later one', () => {
    expect(endTooClose(at(FIRST) - END_BEFORE_START_MS + 1, [SECOND, FIRST])).toBe(true)
  })
})

describe('date poll: what is sent', () => {
  it('is the trimmed title and place, the minutes as a number and the dates as instants', () => {
    expect(meetingAction(draft({ title: '  Haushaltsrunde ', place: ' Raum 1 ', minutes: '90' }))).toStrictEqual({
      kind: 'meeting',
      title: 'Haushaltsrunde',
      place: 'Raum 1',
      minutes: 90,
      starts: [new Date(FIRST).toISOString(), new Date(SECOND).toISOString()],
    })
  })
})

describe('date poll: a time zone that is not the German one', () => {
  const instants = [Date.parse('2027-01-12T17:00:00Z'), Date.parse('2027-07-13T16:00:00Z')]

  it.each([
    ['Europe/Berlin', false],
    // another name for the same clock
    ['Europe/Vienna', false],
    ['Europe/London', true],
    ['America/New_York', true],
    // the same clock in winter only
    ['Africa/Algiers', true],
  ])('%s', (zone, differs) => {
    vi.stubEnv('TZ', zone)

    expect(differsFromGermanTime(instants)).toBe(differs)
  })

  it('is told before a date is chosen, from the clock of today and in half a year', () => {
    vi.stubEnv('TZ', 'Africa/Algiers')

    expect(differsFromGermanTime([])).toBe(true)
  })
})
