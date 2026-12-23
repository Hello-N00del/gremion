// Where a term of office stands on a day. The same reading as the roster's: a planned end is followed by the office's grace days, during which the office
// is still held; an end that was set closes it on that day.
export type TermState = 'pending' | 'active' | 'grace' | 'ended'

export interface Term {
  startsOn?: string | Date | null
  /** the planned end of the term */
  plannedEndOn?: string | Date | null
  /** an end that was set */
  endedOn?: string | Date | null
  graceDays: number
  /** the database's verdict where it is known: not held today */
  live?: boolean
  /** an end has taken effect (also one of today, or a term withdrawn before it began) */
  closed?: boolean
}

/** The day of a date or an ISO text, `YYYY-MM-DD`; null for none. */
export function dayOf(value: string | Date | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10)
}

export const todayIso = (): string => new Date().toISOString().slice(0, 10)

const addDays = (day: string, days: number): string => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function termState(term: Term, today: string = todayIso()): TermState {
  if (term.closed) return 'ended'
  const starts = dayOf(term.startsOn)
  if (starts !== null && starts > today) return 'pending'
  if (term.live === false) return 'ended'
  const ended = dayOf(term.endedOn)
  if (ended !== null) return ended < today ? 'ended' : 'active'
  const planned = dayOf(term.plannedEndOn)
  if (planned !== null && planned < today) return today <= addDays(planned, term.graceDays) ? 'grace' : 'ended'
  return 'active'
}
