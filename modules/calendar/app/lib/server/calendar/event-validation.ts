// Order check for the start and end of a calendar event.
//
// An end before the start is refused. An end equal to the start stays valid:
// the create dialog sends exactly that for an all-day event (both are the one
// chosen date), and neither the store nor the CalDAV push treat it as an error.

import { m } from '$lib/i18n/paraglide/messages.js'

/** The refusal text, in the locale of the request that is being answered. */
export function endBeforeStartMessage(): string {
  return m['calendar.endMustNotBe']()
}

/** True when `end` lies strictly before `start`. */
export function endsBeforeStart(start: Date, end: Date): boolean {
  return end.getTime() < start.getTime()
}
