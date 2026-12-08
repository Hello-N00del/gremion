// Retention of the handover records, as pure decisions (no database, no IO).
//
// Two classes: the track record (RC-HND-TRACK) is kept two years from the end of the office term and
// its free-text content can be erased in place on request; the sealed snapshot (RC-HND-SNAP) holds
// only salted commitments, redactions and checkpoints, and follows the audit window.

export const TRACK_RETENTION = {
  rowId: 'RC-HND-TRACK',
  years: 2,
  from: 'office_term_end',
  contentErasableInPlace: true,
} as const

export const SNAPSHOT_RETENTION = {
  rowId: 'RC-HND-SNAP',
  window: 'audit',
  commitmentsOnly: true,
} as const

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function parseDate(s: string): { y: number; m: number; d: number } {
  const match = DATE_RE.exec(s)
  if (!match) throw new Error('invalid_date')
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) throw new Error('invalid_date')
  return { y, m, d }
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0')
}

/**
 * The first day after the retention span: `anchor` (YYYY-MM-DD) plus `years`. A 29 February anchor
 * lands on 28 February when the target year has no leap day. Throws `invalid_date` for anything
 * that is not a real calendar day and `invalid_years` for a negative or fractional span.
 */
export function retainUntil(anchor: string, years: number = TRACK_RETENTION.years): string {
  const { y, m, d } = parseDate(anchor)
  if (!Number.isInteger(years) || years < 0) throw new Error('invalid_years')
  const ty = y + years
  const td = Math.min(d, daysInMonth(ty, m))
  return `${pad(ty, 4)}-${pad(m, 2)}-${pad(td, 2)}`
}

/**
 * Where the retention clock starts. A track with a term end counts from there; a track without one
 * counts from the UTC calendar day of signing and says so (`anchor: 'signed_at'`).
 */
export function retentionAnchor(
  termEnd: string | null,
  signedAt: string,
): { anchor: 'term_end' | 'signed_at'; date: string } {
  if (termEnd !== null) {
    parseDate(termEnd)
    return { anchor: 'term_end', date: termEnd }
  }
  const t = new Date(signedAt)
  if (Number.isNaN(t.getTime())) throw new Error('invalid_date')
  return { anchor: 'signed_at', date: t.toISOString().slice(0, 10) }
}
