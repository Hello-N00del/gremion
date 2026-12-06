// A card's due date as the YYYY-MM-DD day it names. The in-process backend reads the DATE column through the
// kernel pool, whose driver parses it to a JS Date (UTC midnight); the service backend sends an ISO string.
// String(Date) would give "Tue Dec 15 ...", so a Date is formatted explicitly. Anything that is no day is null.
export function dayOf(v: unknown): string | null {
  if (!v) return null
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10)
  return typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 10) : null
}
