import { describe, expect, it } from 'vitest'
import { weekWindowEnd } from './week-window'

// "Deine Woche" lists the events of the next seven days. The window ends at the Berlin midnight after the
// seventh day, so a person who opens the overview on 09.12. sees 16.12. (7 days ahead) but not 17.12.
// (8 days ahead), whatever time zone the server process runs in.
describe('weekWindowEnd', () => {
  it('ends at the Berlin midnight that opens the eighth day after today (winter time)', () => {
    // 09.12.2026 13:00 Berlin (12:00 UTC): the window closes at 17.12.2026 00:00 Berlin = 16.12. 23:00 UTC
    expect(weekWindowEnd(new Date('2026-12-09T12:00:00Z')).toISOString()).toBe('2026-12-16T23:00:00.000Z')
  })

  it('uses the Berlin calendar day, not the UTC day, just after Berlin midnight', () => {
    // 10.12.2026 00:30 Berlin is still 09.12. 23:30 UTC; the Berlin day is the 10th, so the window ends 18.12. 00:00 Berlin
    expect(weekWindowEnd(new Date('2026-12-09T23:30:00Z')).toISOString()).toBe('2026-12-17T23:00:00.000Z')
  })

  it('uses the Berlin calendar day late in the evening', () => {
    // 09.12.2026 23:30 Berlin is 22:30 UTC: still the 9th in Berlin
    expect(weekWindowEnd(new Date('2026-12-09T22:30:00Z')).toISOString()).toBe('2026-12-16T23:00:00.000Z')
  })

  it('follows summer time (UTC+2)', () => {
    // 15.07.2026 10:00 Berlin: the window closes 23.07.2026 00:00 Berlin = 22.07. 22:00 UTC
    expect(weekWindowEnd(new Date('2026-07-15T08:00:00Z')).toISOString()).toBe('2026-07-22T22:00:00.000Z')
  })

  it('is exact across the change to summer time', () => {
    // 25.03.2027 12:00 Berlin (UTC+1); 02.04.2027 00:00 Berlin is already UTC+2 = 01.04. 22:00 UTC
    expect(weekWindowEnd(new Date('2027-03-25T11:00:00Z')).toISOString()).toBe('2027-04-01T22:00:00.000Z')
  })

  it('is exact across the change back to winter time', () => {
    // 20.10.2026 12:00 Berlin (UTC+2); 28.10.2026 00:00 Berlin is UTC+1 = 27.10. 23:00 UTC
    expect(weekWindowEnd(new Date('2026-10-20T10:00:00Z')).toISOString()).toBe('2026-10-27T23:00:00.000Z')
  })
})
