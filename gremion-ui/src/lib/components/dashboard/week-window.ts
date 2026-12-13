// The span "Deine Woche" lists, as a function of the Berlin calendar, never of the time zone of the server
// process: a container runs in UTC, and the UTC day differs from the Berlin day for the first hour or two after
// Berlin midnight. Pure, so the loader and its test share one definition.

const TIME_ZONE = 'Europe/Berlin'
const WALL_CLOCK = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

/** The Berlin wall clock at an instant, read as if it were UTC: the difference to the instant is the offset. */
function berlinWallClockAsUtc(instant: Date): number {
  const p: Record<string, number> = {}
  for (const part of WALL_CLOCK.formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value)
  }
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!)
}

/** The instant at which the Berlin wall clock of the day `year-month-day` (month 0-based, may overflow) reads 00:00. */
function berlinMidnight(year: number, month: number, day: number): Date {
  const asUtc = Date.UTC(year, month, day)
  // Berlin changes the clock at 01:00 UTC, never between 22:00 UTC and midnight Berlin, so one correction and one
  // check settle the offset on every day, including the two days of a change.
  let instant = asUtc - (berlinWallClockAsUtc(new Date(asUtc)) - asUtc)
  instant = asUtc - (berlinWallClockAsUtc(new Date(instant)) - instant)
  return new Date(instant)
}

/**
 * The end (exclusive) of the window "Deine Woche" lists: the Berlin midnight that opens the eighth day after
 * today, so the seventh day ahead is still in (on 09.12. the 16.12.) and the eighth (17.12.) is out.
 */
export function weekWindowEnd(now: Date): Date {
  const today = new Date(berlinWallClockAsUtc(now))
  return berlinMidnight(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 8)
}
