// modules/handover/app/lib/server/handover/days.ts
//
// Calendar days as YYYY-MM-DD text, computed in UTC so no time zone or daylight saving moves a day.

/** `day` (YYYY-MM-DD) plus `days` whole days. */
export function addDays(day: string, days: number): string {
  const t = new Date(`${day}T00:00:00.000Z`)
  t.setUTCDate(t.getUTCDate() + days)
  return t.toISOString().slice(0, 10)
}
