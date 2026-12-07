// 'calendar:handover-section': what the calendar contributes to a handover. The events tied to the units the
// handover is bound to, from the handover's date to six months after it, a recurring series expanded into its
// occurrences, read through the routed calendar backend (the kernel tables or the calendar leaf).
//
// The answer is for the units in the request and no others: the backend is asked per unit, and an event that
// carries none of those units is dropped. Unlike 'calendar:upcoming-events' a failure is NOT turned into an empty
// answer: it rejects, and the caller records the section as unavailable instead of reading "nothing planned".
// No description and no creator leave this file; the declared data categories are titles and places.
import type { HandoverSectionItem, HandoverSectionRequest, HandoverSectionResult } from '$lib/server/modules/runtime-registry'
import { capHandoverSection, emptyHandoverSection } from '$lib/server/modules/handover-section'
import { getCalendarBackend } from './backend'
import type { DbEvent } from './backend/port'
import { expandRecurringEvents } from './recurrence-expand'

/** How far ahead of the handover's date the section looks. */
const WINDOW_MONTHS = 6

const BERLIN_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' })
const BERLIN_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** The day of an instant in Europe/Berlin, as YYYY-MM-DD (the calendar page counts days the same way). */
function berlinDay(at: Date): string {
  const parts = BERLIN_DAY.formatToParts(at)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** `from` moved forward by whole months in UTC; the day is kept, or is the last day of a shorter month. */
function addMonthsUtc(from: Date, months: number): Date {
  const target = from.getUTCMonth() + months
  const lastDay = new Date(Date.UTC(from.getUTCFullYear(), target + 1, 0)).getUTCDate()
  return new Date(Date.UTC(
    from.getUTCFullYear(), target, Math.min(from.getUTCDate(), lastDay),
    from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds(), from.getUTCMilliseconds(),
  ))
}

export async function calendarHandoverSection(req: HandoverSectionRequest): Promise<HandoverSectionResult[]> {
  const unitIds = [...new Set(req.orgUnitIds)]
  if (unitIds.length === 0) return [emptyHandoverSection('calendar', 'upcoming_events')]

  const from = new Date(req.at)
  if (Number.isNaN(from.getTime())) throw new Error(`calendar handover section: 'at' is not a date: ${req.at}`)
  const to = addMonthsUtc(from, WINDOW_MONTHS)

  const backend = getCalendarBackend()
  const wanted = new Set(unitIds)
  // One event is found once per unit it belongs to; the series is expanded after the merge.
  const masters = new Map<string, DbEvent>()
  for (const committeeId of unitIds) {
    for (const event of await backend.listEvents({ committeeId, from, to })) {
      if (event.committeeIds.some((id) => wanted.has(id))) masters.set(event.id, event)
    }
  }

  const items: HandoverSectionItem[] = expandRecurringEvents([...masters.values()], from, to).map((e) => {
    const place = e.location ? `, ${e.location}` : ''
    return {
      // every occurrence of a series carries the series id, so an occurrence is told apart by its start
      id: e.recurrence ? `${e.id}@${e.startAt.toISOString()}` : e.id,
      title: e.title,
      detail: e.allDay ? `ganztägig${place}` : `${BERLIN_TIME.format(e.startAt)} Uhr${place}`,
      dueDate: berlinDay(e.startAt),
      assignee: null,
    }
  })
  return [capHandoverSection('calendar', 'upcoming_events', items)]
}
