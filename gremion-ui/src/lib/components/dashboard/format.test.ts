import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fmtEventWhen, fmtMeetingPill, isMeetingToday } from './format'

// The agenda date of an event is the Berlin day, whatever time zone the process renders in: a server in UTC
// printed 09.12. for an event that starts at 00:30 on 10.12. in Berlin, and the browser then showed 10.12.
describe('fmtEventWhen', () => {
  const zone = process.env.TZ
  beforeEach(() => {
    process.env.TZ = 'UTC'
  })
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })

  it('names the Berlin day for an event just after Berlin midnight', () => {
    // 2026-12-09T23:30:00Z = 10.12.2026 00:30 in Berlin, a Thursday
    expect(fmtEventWhen('2026-12-09T23:30:00Z')).toBe('Do 10.12.')
  })

  it('names the Berlin day for an event late in the evening', () => {
    // 2026-12-09T22:30:00Z = 09.12.2026 23:30 in Berlin, a Wednesday
    expect(fmtEventWhen('2026-12-09T22:30:00Z')).toBe('Mi 09.12.')
  })

  it('writes the pill time in Berlin time', () => {
    // 2026-12-10T18:00:00Z = 19:00 in Berlin
    expect(fmtMeetingPill('2026-12-10T18:00:00Z', (k) => k)).toBe('Do 10.12. · 19:00')
  })

  describe('"today"', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('is the Berlin day: 00:30 Berlin on the 10th is today for a person who opens the page at 08:00 Berlin', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-10T07:00:00Z')) // 10.12. 08:00 Berlin
      expect(isMeetingToday('2026-12-09T23:30:00Z')).toBe(true) // 10.12. 00:30 Berlin, 09.12. in UTC
    })

    it('is not the next Berlin day: 23:30 Berlin on the 10th is not today on the 9th', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-09T10:00:00Z'))
      expect(isMeetingToday('2026-12-10T22:30:00Z')).toBe(false)
    })
  })
})
