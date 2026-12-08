// modules/handover/app/lib/handover/format.ts
//
// Client-safe formatting of the dates a handover shows. A term end is a calendar day ('YYYY-MM-DD', the
// leaf's DATE), not an instant: it is printed as that day in every time zone.
import { formatDate } from '$lib/i18n/format'
import type { Locale } from '$lib/i18n/locale'

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a real calendar day written 'YYYY-MM-DD' (2027-02-29 is none). */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = DAY.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const probe = new Date(Date.UTC(y, mo - 1, d))
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d
}

/** A day as '31. März 2027' / '31 March 2027'; '' for a missing or malformed one. */
export function formatDay(day: string | null | undefined, locale: Locale): string {
  if (!isDay(day)) return ''
  // Noon UTC: the same calendar day in Europe/Berlin, whatever the server's own zone.
  return formatDate(new Date(`${day}T12:00:00Z`), locale)
}
