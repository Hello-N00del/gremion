// Shared dashboard card-section formatting helpers (gremion#22 — G5 kernel
// dashboard split). Moved out of +page.svelte verbatim; the only
// edit is that the three functions that read `$t` (a reactive store
// auto-subscription, only valid inside a .svelte component) now take the
// resolved translate function as a parameter instead — callers pass `$t`
// from their own component. No formatting logic changed.
import type { MyApproval } from './types'
import { currentIntlTag } from '$lib/i18n/format'

// A function of the language of the request, not a constant built when the module loads.
export const eur0 = {
  format: (value: number): string =>
    new Intl.NumberFormat(currentIntlTag(), { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(value),
}

// Days and times are the Berlin ones whatever time zone the process renders in (a server runs in UTC, a browser
// in the person's zone): without the pin, the server-rendered page and the hydrated page name different days
// for an event close to midnight, and "Heute" flips with the zone.
const TIME_ZONE = 'Europe/Berlin'

// Compact "Wo Tag.Monat" agenda date for an event start (e.g. "Mo 06.05").
export function fmtEventWhen(iso: string): string {
  const d = new Date(iso)
  const wd = d.toLocaleDateString(currentIntlTag(), { weekday: 'short', timeZone: TIME_ZONE }).replace('.', '')
  const dm = d.toLocaleDateString(currentIntlTag(), { day: '2-digit', month: '2-digit', timeZone: TIME_ZONE })
  return `${wd} ${dm}`
}

// "Heute 18:00" / "Di 06.05 · 18:00" pill for the featured next meeting.
export function isMeetingToday(iso: string): boolean {
  // en-CA writes the day as YYYY-MM-DD, so two strings are equal exactly when the Berlin days are.
  const berlinDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TIME_ZONE })
  return berlinDay(new Date(iso)) === berlinDay(new Date())
}

// "Heute" comes from the catalogue; the weekday, date and time are written in the language of the request.
export function fmtMeetingPill(iso: string, translate: (key: string) => string): string {
  const d = new Date(iso)
  const sameDay = isMeetingToday(iso)
  const time = d.toLocaleTimeString(currentIntlTag(), { hour: '2-digit', minute: '2-digit', timeZone: TIME_ZONE })
  return sameDay ? `${translate('dashboard.countdown.today')} ${time}` : `${fmtEventWhen(iso)} · ${time}`
}

// Coarse human countdown to the next meeting ("in 7 Std 42 Min" / "in 3 Tagen").
export function fmtCountdown(iso: string, translate: (key: string) => string): string {
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return translate('dashboard.countdown.running')
  const min = Math.round(ms / 60000)
  if (min < 60) return `${min} ${translate('dashboard.unit.min')}`
  const hrs = Math.floor(min / 60)
  if (hrs < 24) return `${hrs} ${translate('dashboard.unit.hrs')} ${min % 60} ${translate('dashboard.unit.min')}`
  const days = Math.round(hrs / 24)
  return days === 1 ? `1 ${translate('dashboard.unit.day')}` : `${days} ${translate('dashboard.unit.days')}`
}

export function greeting(translate: (key: string) => string): string {
  const h = new Date().getHours()
  if (h < 12) return translate('dashboard.morning')
  if (h < 18) return translate('dashboard.afternoon')
  return translate('dashboard.evening')
}

// The label of an approval's type, in the caller's language (pass the `$t` of the component).
export function typeLabel(type: MyApproval['type'], translate: (key: string) => string): string {
  return translate(`dashboard.approval.type.${type}`)
}

export function approvalAmount(cents: number | null): string | null {
  return cents == null ? null : eur0.format(cents / 100)
}

export function relativeTime(iso: string | null, translate: (key: string, params?: Record<string, number>) => string): string {
  if (!iso) return ''
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (min < 1) return translate('dashboard.relative.justNow')
  if (min < 60) return translate('dashboard.relative.minutes', { count: min })
  const hrs = Math.round(min / 60)
  if (hrs < 24) return translate('dashboard.relative.hours', { count: hrs })
  const days = Math.round(hrs / 24)
  return days === 1 ? translate('dashboard.relative.yesterday') : translate('dashboard.relative.days', { count: days })
}

