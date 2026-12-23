// The backfill's mapping rules (user management, U7; plan "Backfill mapping rules (U7 `roster/mapping.ts`, pinned)").
//
// PURE: no database, no clock (the caller passes `today`, the database's current_date as YYYY-MM-DD, so a plan is
// the same wherever it is made), so every rule is a plain function a unit test can pin. The SQL that reads the
// legacy rows and writes the kernel model is in backfill.ts and system-writer.ts.
//
// DATES are ISO strings (YYYY-MM-DD) and compare as strings. Instants are carried as the text the database gave
// (`created_at::text`) and handed back to it unchanged, so no precision is lost on the way.
//
// This file is also THE ONE PLACE the realm role names of the five admin roles are spelled (the old vocabulary the
// projection reads and writes). The rights coverage scan allow-lists it by path (packages/rights/src/allowlist.ts).

// ---- names ---------------------------------------------------------------------------------------------------------

/** The kind of the customer-wide administration body: the customer-scoped roles are held in it. */
export const ADMINISTRATION_BODY_KIND = 'verwaltung'
/** Its name, and the name it takes when a committee already uses it (body names are unique among the active bodies). */
export const ADMINISTRATION_BODY_NAME = 'Administration'

/** The display name of a person Keycloak no longer knows: a code the catalogue renders, never a literal of a language. */
export const UNKNOWN_MEMBER = 'unknown_member'
/** The shared person that stands for every erased holder of an office in the history. Keyed on this pseudonym. */
export const ERASED_PLACEHOLDER_PSEUDONYM = 'p_erased_placeholder'

/** Note codes of idt.roster_change (basis_note). The recall note is RECALLED_BASIS_NOTE of read.ts: the reader recognises it. */
export const NOTE_TERM_DATES_KEPT = 'term_dates_kept'
export const NOTE_ELECTION_REF_TEXT = 'election_ref_text'
export const NOTE_SUCCESSION_DAY_SHIFT = 'succession_day_shift'

/** The most grace days the kernel accepts for an office (seat.grace_days CHECK 0..90). */
export const SEAT_GRACE_MAX = 90

/**
 * The five admin realm roles and the customer-scoped idt role each becomes (source `migration`, held in the
 * administration body). The order is the order they are reported and projected in.
 */
export const ADMIN_REALM_ROLES = [
  { realmRole: 'council-admin', roleKey: 'council_admin' },
  { realmRole: 'it-admin', roleKey: 'it_admin' },
  { realmRole: 'finance', roleKey: 'finance' },
  { realmRole: 'auditor', roleKey: 'auditor' },
  { realmRole: 'vorstand', roleKey: 'vorstand' },
] as const
export type AdminRoleKey = (typeof ADMIN_REALM_ROLES)[number]['roleKey']

/** The realm role every placed person holds while the old checks still decide. */
export const MEMBER_REALM_ROLE = 'member'

/** The realm roles the projection manages; it never touches (adds or removes) a role outside this set. */
export const MANAGED_REALM_ROLES: readonly string[] = [...ADMIN_REALM_ROLES.map((r) => r.realmRole), MEMBER_REALM_ROLE]

/**
 * The two flat staff groups of the old ladder and the realm role each stands for. The backfill NEVER derives a grant from a
 * group (a grant follows the realm role); it only counts the people who sit in one without the role, so the operator sees them.
 */
export const STAFF_GROUPS = [
  { group: 'admin', realmRole: 'council-admin' },
  { group: 'it-admin', realmRole: 'it-admin' },
] as const

// ---- structure ------------------------------------------------------------------------------------------------------

/** Root committee kind -> the kind of its body. Any other kind is a committee-like body. */
export function bodyKindOf(appKind: string): 'stura' | 'referat' | 'initiative' {
  if (appKind === 'council') return 'stura'
  if (appKind === 'group') return 'initiative'
  return 'referat'
}

/** Committee kind -> the kind of its unit; the display label stays in the anchor (`kind_label`). */
export function unitKindOf(appKind: string): 'council' | 'committee' | 'group' {
  if (appKind === 'council') return 'council'
  if (appKind === 'group') return 'group'
  return 'committee'
}

/** helios and poll are both elected by ballot (poll is folded: a named difference); manual is an appointment. */
export function fillModeOf(electionMethod: string): 'direct_election' | 'appointment' {
  return electionMethod === 'helios' || electionMethod === 'poll' ? 'direct_election' : 'appointment'
}

/** Legacy grace days into the range the kernel accepts (0..90). */
export function graceDaysOf(days: number): { value: number; clamped: boolean } {
  const n = Number.isFinite(days) ? Math.trunc(days) : 14
  const value = Math.min(SEAT_GRACE_MAX, Math.max(0, n))
  return { value, clamped: value !== n }
}

const HEX_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(s: unknown): s is string {
  return typeof s === 'string' && HEX_ID.test(s)
}

/**
 * The office bundle role of a seat: `ofc_<first 12 hex of the LEGACY seat id>`. The legacy id is a v4 uuid (random), known before
 * the seat is written (the seat bundle guard needs the role to exist first) and stable, so a re-run finds the same role. (The kernel
 * seat id is a UUIDv7 whose first 12 hex are a millisecond clock: two seats made in one millisecond would share a key.)
 */
export function officeRoleKeyOf(appSeatId: string): string {
  return `ofc_${appSeatId.replace(/-/g, '').slice(0, 12).toLowerCase()}`
}

/** `title` of a seat and `name` of a unit as the kernel takes them (1..200 characters). */
export function clampName(name: string, max = 200): string {
  const t = name.trim()
  return (t === '' ? '-' : t).slice(0, max)
}

// ---- people ---------------------------------------------------------------------------------------------------------

/** The address of a person Keycloak holds no (usable) address for. Counted and reported, never invented from the name. */
export function noEmailAddress(subject: string): string {
  return `noemail+${subject.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase() || 'unknown'}@invalid.example`
}

const EMAIL = /^[^@\s]+@[^@\s]+$/

/** The address as the person table takes it (3..254 characters, one @), or null. */
export function usableEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  const e = raw.trim()
  return e.length >= 3 && e.length <= 254 && EMAIL.test(e) ? e : null
}

/** The display name from Keycloak: first and last name, else the username, else the code constant. 1..200 characters. */
export function displayNameOf(kc: { firstName?: string | null; lastName?: string | null; username?: string | null }): string {
  const full = `${kc.firstName ?? ''} ${kc.lastName ?? ''}`.replace(/\s+/g, ' ').trim()
  const name = full !== '' ? full : (kc.username ?? '').trim()
  return name === '' ? UNKNOWN_MEMBER : name.slice(0, 200)
}

// ---- memberships ----------------------------------------------------------------------------------------------------

export type ParticipationKind = 'elected_member' | 'employee' | 'non_voting_helper' | 'initiative_member'

/**
 * elected -> elected_member, employee -> employee, unelected + not voting -> non_voting_helper, unelected + voting ->
 * initiative_member (the legacy default row; its derived bundle is `member` because the group setting is NULL, A14).
 */
export function participationKindOf(membershipType: string, voting: boolean): { kind: ParticipationKind; remapped: boolean } {
  if (membershipType === 'elected') return { kind: 'elected_member', remapped: false }
  if (membershipType === 'employee') return { kind: 'employee', remapped: false }
  return { kind: voting ? 'initiative_member' : 'non_voting_helper', remapped: true }
}

/** The role the trigger derives for a backfilled membership of this kind (groups keep the default member bundle, A14). */
export function derivedRoleOf(kind: ParticipationKind): 'member' | 'helper' {
  return kind === 'non_voting_helper' ? 'helper' : 'member'
}

export interface LegacyMember {
  org_unit_id: string
  user_keycloak_id: string
  membership_type: string
  voting: boolean
  /** YYYY-MM-DD or null */
  term_start: string | null
  term_end: string | null
  /** the date of joined_at, YYYY-MM-DD */
  joined_on: string
}

export interface MembershipPlan {
  kind: ParticipationKind
  kindRemapped: boolean
  voting: boolean
  /** the legacy term_start (else the join day), capped to today: a future start is not applied */
  validFrom: string
  /** always open: a legacy term_end, past or future, is never applied (no legacy read applied it either) */
  validUntil: null
  /** the legacy term dates that were not applied, kept as a roster_change note; null when there were none */
  keptTermDates: { termStart: string | null; termEnd: string | null } | null
}

export function planMembership(m: LegacyMember, today: string): MembershipPlan {
  const { kind, remapped } = participationKindOf(m.membership_type, m.voting)
  const start = m.term_start ?? m.joined_on
  const kept = m.term_end !== null || (m.term_start !== null && m.term_start > today)
  return {
    kind,
    kindRemapped: remapped,
    voting: m.voting,
    validFrom: start > today ? today : start,
    validUntil: null,
    keptTermDates: kept ? { termStart: m.term_start, termEnd: m.term_end } : null,
  }
}

// ---- offices -------------------------------------------------------------------------------------------------------

export type TenureEndReason = 'term_end' | 'resigned' | 'removed' | 'succeeded' | 'data_correction'

export interface TenurePlan {
  /** the legacy row this plan came from: table and id, for the report */
  table: 'role_assignments' | 'role_assignment_history'
  id: string
  roleId: string
  /** the legacy subject, null for an erased holder (the shared placeholder person) */
  subject: string | null
  startsOn: string
  plannedEndOn: string | null
  endedOn: string | null
  endReason: TenureEndReason | null
  /**
   * When the holder stopped holding the office: `archive` = the instant the legacy row was archived (the history's created_at),
   * `now` = the moment of the backfill (a live row whose status says it ended but whose end is not in the past), null = the end
   * date alone says it (past), or the tenure is open.
   */
  endedAt: 'archive' | 'now' | null
  /** the history row's created_at as the database wrote it, for endedAt = 'archive' */
  archivedAt: string | null
  /** this row's own created_at, kept as the tenure's created_at */
  createdAt: string
  electionRef: string | null
  source: 'election' | 'appointment'
  recalled: boolean
  /** the legacy planned end that the close-at-archive rule cut short (kept as planned_end_on, the person no longer holds it) */
  cutShort: boolean
  /** a succession that shared days: the predecessor's end moved to the day before its successor starts */
  shifted: boolean
  /** shifted by more than the one shared day: the successor was recorded late */
  late: boolean
  /** the end before it was shifted */
  shiftedFrom: string | null
  /** a plan that cannot be written for a reason found here (shiftSuccessions): reported with this code */
  refused: SuccessionConflict | null
  /**
   * An archived record a later one stands in for (a correction with the same start day, or a successor recorded with an earlier start): it is
   * PARKED, not held on any day, its own dates kept in the ledger, and it blocks nothing. Only history rows; the code says which conflict it was.
   */
  superseded: SuccessionConflict | null
}

type SuccessionConflict = 'same_day_restart' | 'successor_starts_first'

export interface LegacyAssignment {
  id: string
  role_id: string
  user_keycloak_id: string
  start_date: string | null
  end_date: string | null
  status: string
  helios_election_id: string | null
  created_at: string
  created_on: string
}

export interface LegacyHistory {
  id: string
  role_id: string
  user_keycloak_id: string | null
  start_date: string
  end_date: string
  ended_reason: string
  created_at: string
  created_on: string
}

const minDate = (a: string, b: string) => (a < b ? a : b)
const maxDate = (a: string, b: string) => (a > b ? a : b)

/** election id -> { source, ref }: a uuid is the reference, any other text is kept as a note by the caller. */
function electionOf(helios: string | null): { source: 'election' | 'appointment'; ref: string | null; text: string | null } {
  if (helios === null || helios.trim() === '') return { source: 'appointment', ref: null, text: null }
  return isUuid(helios) ? { source: 'election', ref: helios.toLowerCase(), text: null } : { source: 'election', ref: null, text: helios }
}

export function electionNoteOf(helios: string | null): string | null {
  return electionOf(helios).text
}

export function planLiveTenure(a: LegacyAssignment, today: string): TenurePlan {
  const startsOn = a.start_date ?? a.created_on
  const e = electionOf(a.helios_election_id)
  const base = {
    table: 'role_assignments' as const,
    id: a.id,
    roleId: a.role_id,
    subject: a.user_keycloak_id,
    startsOn,
    plannedEndOn: a.end_date,
    archivedAt: null,
    createdAt: a.created_at,
    electionRef: e.ref,
    source: e.source,
    recalled: false,
    cutShort: false,
    shifted: false,
    late: false,
    shiftedFrom: null,
    refused: null,
    superseded: null,
  }
  if (a.status === 'active' || a.status === 'grace') {
    // grace is DERIVED in kernel mode (planned end passed, grace days still running), never stored
    return { ...base, endedOn: null, endReason: null, endedAt: null }
  }
  // expired | vacated: the row says the holder no longer holds it. An end that is not yet in the past must not leave the holder
  // holding the office until that date: it closes at the backfill, and the end day never lies in the future.
  const raw = a.end_date ?? startsOn
  const endedOn = maxDate(startsOn, minDate(raw, today))
  const open = a.end_date === null || a.end_date >= today
  return { ...base, endedOn, endReason: a.status === 'vacated' ? 'removed' : 'term_end', endedAt: open ? 'now' : null, plannedEndOn: a.end_date !== null && a.end_date >= startsOn ? a.end_date : null, cutShort: raw > endedOn }
}

export function planHistoryTenure(h: LegacyHistory): TenurePlan {
  const recalled = h.ended_reason === 'recalled'
  const reason: TenureEndReason = h.ended_reason === 'expired' ? 'term_end' : h.ended_reason === 'resigned' ? 'resigned' : 'removed'
  // archiveAt closes the tenure: a recall or a replacement archives a row whose PLANNED end lies in the future, and that holder
  // must not read as holding the office until then (nor keep a live seat_tenure grant). The end day never lies after the archive day.
  const endedOn = maxDate(h.start_date, minDate(h.end_date, h.created_on))
  return {
    table: 'role_assignment_history',
    id: h.id,
    roleId: h.role_id,
    subject: h.user_keycloak_id,
    startsOn: h.start_date,
    plannedEndOn: h.end_date >= h.start_date ? h.end_date : null,
    endedOn,
    endReason: reason,
    endedAt: 'archive',
    archivedAt: h.created_at,
    createdAt: h.created_at,
    electionRef: null,
    source: 'appointment',
    recalled,
    cutShort: h.end_date > endedOn,
    shifted: false,
    late: false,
    shiftedFrom: null,
    refused: null,
    superseded: null,
  }
}

function dayBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/**
 * The successions of ONE office, in place. The inclusive ranges of the seat's EXCLUDE constraint take no shared day, and the legacy roster allows three things
 * that share days. `plans` come in the order the legacy roster recorded them: the archived rows by the instant they were archived, then the live ones.
 *
 *   1. A LATE SUCCESSOR. The office was handed over earlier than it was recorded: a row that was recorded AFTER another one was archived starts before that
 *      day. The archived one ends the day before that start (`shifted` and `late`). Where that day lies before its own start it has no day left: it
 *      is superseded, as `same_day_restart` when both start on the same day, else as `successor_starts_first`. Only an ARCHIVED row gives way, and only to one recorded
 *      after it: two live rows are no succession, the database refuses them.
 *   2. SAME-DAY SUCCESSION. A tenure that ends on the day another one starts ends the day before, exactly as startTenure does; a predecessor that itself
 *      started on that day has no day left (`same_day_restart`).
 *   3. ONE PERSON, ONE START DAY, TWICE (revoked and assigned again). The kernel model finds a tenure by seat, person and start day, so two such rows would be
 *      written as one. The earlier one has no day of its own (`same_day_restart`), never merged.
 *
 * A row with no day left is `superseded` when it is an archived (history) row: the caller parks it, it takes no days and blocks nothing. A row of the
 * live table may still be held: it is `refused`, not written, and the caller reports it (the run is blocked). Any other overlap is left to the database,
 * which refuses it.
 */
export function shiftSuccessions(plans: TenurePlan[]): void {
  const FOREVER = '9999-12-31'
  const standing = (p: TenurePlan) => p.refused === null && p.superseded === null
  const giveUp = (p: TenurePlan, code: SuccessionConflict) => {
    if (p.table === 'role_assignment_history') p.superseded = code
    else p.refused = code
  }
  // the latest record first: the end of a later row is final before an earlier one is measured against it
  for (let i = plans.length - 1; i >= 0; i--) {
    const prev = plans[i]!
    if (prev.table !== 'role_assignment_history' || prev.endedOn === null) continue
    const inTheWay = plans.slice(i + 1).filter((next) => standing(next) && next.startsOn <= prev.endedOn! && (next.endedOn ?? FOREVER) >= prev.startsOn)
    if (inTheWay.length === 0) continue
    const start = inTheWay.map((next) => next.startsOn).sort()[0]!
    if (start <= prev.startsOn) {
      giveUp(prev, start === prev.startsOn ? 'same_day_restart' : 'successor_starts_first')
      continue
    }
    endTheDayBefore(prev, start)
  }

  const sorted = plans.filter(standing).sort((p, q) => (p.startsOn === q.startsOn ? (p.endedOn ?? FOREVER).localeCompare(q.endedOn ?? FOREVER) : p.startsOn.localeCompare(q.startsOn)))
  for (let i = 0; i + 1 < sorted.length; i++) {
    const prev = sorted[i]!
    if (prev.endedOn === null || !sorted.slice(i + 1).some((next) => next.startsOn === prev.endedOn)) continue
    if (dayBefore(prev.endedOn) < prev.startsOn) giveUp(prev, 'same_day_restart')
    else endTheDayBefore(prev, prev.endedOn)
  }

  const seen = new Set<string>()
  for (const p of [...plans].reverse()) {
    if (!standing(p)) continue
    const key = `${p.subject ?? ''}|${p.startsOn}`
    if (seen.has(key)) giveUp(p, 'same_day_restart')
    seen.add(key)
  }
}

function endTheDayBefore(p: TenurePlan, start: string): void {
  p.late = start < p.endedOn!
  p.shiftedFrom = p.endedOn
  p.endedOn = dayBefore(start)
  p.shifted = true
}
