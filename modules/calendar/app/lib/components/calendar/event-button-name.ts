// The name of an event button in the month and week views. The button shows only the title; two events of the same
// title on different days would read alike, so the name adds the day and the time (or "Ganztägig"). It starts with
// the visible title, so the name contains what the button shows. The day and the time are the local ones, like the
// cells of the grid.
import { currentIntlTag } from '$lib/i18n/format'

export function eventButtonName(ev: { title: string; dtstart: Date; allDay: boolean }, allDayText: string): string {
  const tag = currentIntlTag()
  const day = new Intl.DateTimeFormat(tag, { dateStyle: 'full' }).format(ev.dtstart)
  const time = ev.allDay
    ? allDayText
    : new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit' }).format(ev.dtstart)
  return `${ev.title}, ${day}, ${time}`
}
