// The form of a date poll whose winning date is entered into the calendar: its limits, what is missing before
// it can be sent, and what it sends. The server checks all of it again. Pure, so that the job's rule reads the
// same margin as the form.

export const MIN_DATES = 2
export const MAX_DATES = 20
export const MAX_TITLE = 200
export const MAX_PLACE = 200
export const MAX_MINUTES = 1440
/** How long before the first date a poll must end at the latest: the delay until the job takes its row, the
 *  minute until the job looks and room to spare. With less, the winning date would be past when it is entered. */
export const END_BEFORE_START_MS = 2 * 60_000
const GERMAN_ZONE = 'Europe/Berlin'

export interface MeetingDraft {
  title: string
  /** One per row, as the field holds it: day and start in the viewer's own zone, '' while not chosen. */
  dates: string[]
  /** Text or number, as a number field gives it. */
  minutes: string | number
  place: string
}

export const emptyMeeting = (): MeetingDraft => ({ title: '', dates: ['', ''], minutes: 60, place: '' })

export type DatesProblem = 'missing' | 'unfit' | 'repeated'

/** What is wrong with the date of one row by itself. 'unfit': not in the future, or no date at all to the
 *  program, as with a year of more than four digits, which the field of a browser takes. */
export function rowProblem(date: string): 'missing' | 'unfit' | null {
  if (!date) return 'missing'
  return new Date(date).getTime() > Date.now() ? null : 'unfit'
}

export function meetingProblems({ title, dates, minutes }: MeetingDraft): {
  title: boolean
  dates: DatesProblem | null
  minutes: boolean
} {
  const length = Number(minutes)
  return {
    title: !title.trim(),
    dates:
      dates.length < MIN_DATES || dates.some((date) => !date)
        ? 'missing'
        : dates.some((date) => rowProblem(date) === 'unfit')
          ? 'unfit'
          : new Set(dates.map((date) => new Date(date).getTime())).size < dates.length
            ? 'repeated'
            : null,
    minutes: !Number.isInteger(length) || length < 1 || length > MAX_MINUTES,
  }
}

/** Whether a poll that ends then ends too late for one of the dates. */
export const endTooClose = (endsAt: number, dates: string[]): boolean =>
  dates.some((date) => endsAt > new Date(date).getTime() - END_BEFORE_START_MS)

/** The `action` of the create request, for a form without a problem. */
export function meetingAction({ title, dates, minutes, place }: MeetingDraft) {
  return {
    kind: 'meeting' as const,
    title: title.trim(),
    place: place.trim(),
    minutes: Number(minutes),
    starts: dates.map((date) => new Date(date).toISOString()),
  }
}

/** Whether the viewer's clock shows another time than the German one at one of the instants; without one, today
 *  or in half a year, so that a zone that agrees only in winter or in summer counts too. */
export function differsFromGermanTime(instants: number[]): boolean {
  const german = new Intl.DateTimeFormat('en-US', {
    timeZone: GERMAN_ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  })
  const now = Date.now()
  return (instants.length > 0 ? instants : [now, now + 182 * 86_400_000]).some((instant) => {
    const own = new Date(instant)
    const there = Object.fromEntries(german.formatToParts(own).map((part) => [part.type, Number(part.value)]))
    return (
      there.year !== own.getFullYear() ||
      there.month !== own.getMonth() + 1 ||
      there.day !== own.getDate() ||
      there.hour !== own.getHours() ||
      there.minute !== own.getMinutes()
    )
  })
}
