// services/kernel-api/src/bodies/roster.ts -- what the roster operations (people.ts, structure.ts) share: the "based on" reference,
// the append-only roster_change ledger for the statute-bound changes (the vote, an office taken up or ended, a day shift), the
// self-grant fence, the database's own calendar day and the one way a membership or a tenure ends (a removal, an end of term and the
// archive of a committee write the same rows, events and ledger entries).
import type { Sql } from '@gremion/db'
import { GrantError } from '../authz/errors.ts'
import { by, one, type Core, type OpCtx } from './core.ts'
import { BodiesError } from './errors.ts'

/** The reference a voting or office change is based on (an election result, a decision, a paper decision). */
export interface Basis {
  kind: 'election' | 'decision' | 'paper'
  ref?: string | null
  note?: string | null
}

type RosterChangeKind = 'voting' | 'office_assign' | 'office_end' | 'term_shift' | 'note'

export interface RosterChangeInput {
  bodyId: string
  orgUnitId: string | null
  kind: RosterChangeKind
  personId: string | null
  membershipId?: string | null
  tenureId?: string | null
  before?: Record<string, unknown> | null
  after?: Record<string, unknown> | null
  basis?: Basis | null
  /** a stable code (succession_day_shift): kept in basis_note when no basis note is given */
  noteCode?: string
}

const BASIS_KINDS: ReadonlySet<string> = new Set(['election', 'decision', 'paper'])

/** The basis as the ledger holds it; a malformed one is the caller's input error. */
export function checkBasis(basis: Basis | null | undefined): Basis | null {
  if (basis === undefined || basis === null) return null
  if (!BASIS_KINDS.has(basis.kind)) throw new BodiesError('INVALID', 'basis.kind is election, decision or paper')
  if (basis.note != null && (typeof basis.note !== 'string' || basis.note.length > 500)) throw new BodiesError('INVALID', 'basis.note is at most 500 characters')
  return basis
}

/** Writes one idt.roster_change row inside the operation's transaction and returns its id. */
export async function recordChange(tx: Sql, ctx: OpCtx, c: RosterChangeInput): Promise<string> {
  const a = by(ctx.actor)
  const basis = checkBasis(c.basis)
  const rows = await tx<{ change_id: string }[]>`
    INSERT INTO idt.roster_change (customer_id, body_id, org_unit_id, kind, person_id, membership_id, tenure_id, before, after, basis_kind, basis_ref, basis_note, actor_kind, actor_id)
    VALUES (${ctx.customerId}::uuid, ${c.bodyId}::uuid, ${c.orgUnitId}::uuid, ${c.kind}, ${c.personId}::uuid, ${c.membershipId ?? null}::uuid, ${c.tenureId ?? null}::uuid,
            ${c.before ? tx.json(c.before as never) : null}, ${c.after ? tx.json(c.after as never) : null},
            ${basis?.kind ?? null}, ${basis?.ref ?? null}::uuid, ${basis?.note ?? c.noteCode ?? null}, ${a.kind}, ${a.id}::uuid)
    RETURNING change_id::text`
  return rows[0]!.change_id
}

/**
 * Where a row is parked that was withdrawn before it started. The exclusion constraints of the tables still count its (one-day) range, and
 * no day in the real roster may carry it, so it takes a distinct day in this window, far before any date of a real roster. A parked row is
 * recognised by its stamp (ended_at) and a start before PARKED_BEFORE; no dated read shows it and no real date meets it.
 */
const PARKED_FROM = '1900-01-01'
export const PARKED_BEFORE = '1911-01-01'
/** How many distinct parking days the window holds (days from PARKED_FROM). */
const PARKED_DAYS = 3650

/** A real calendar day written as YYYY-MM-DD; in that one spelling the order of the strings is the order of the days. */
export function isCalendarDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v.startsWith('0000')) return false
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v)
}

/** The database's calendar day (one clock, one fixed time zone: the clock idt.is_live and the derived-grant triggers read). */
export async function today(tx: Sql): Promise<string> {
  const r = await tx<{ d: string }[]>`SELECT current_date::text AS d`
  return r[0]!.d
}

/**
 * The self-grant fence of the roster writes (derived grants have the granter `system`, so the grant-level self_grant never fires on
 * them): a person never gives themselves an office, the vote, a role or admin reach through a placement. `allow` names the one narrow
 * case the caller has already established (a placement as non-voting helper without an office).
 */
export function refuseSelf(ctx: OpCtx, subjectPersonId: string, what: string, allow = false): void {
  if (!allow && ctx.actor.kind === 'person' && ctx.actor.id === subjectPersonId) {
    throw new GrantError('self_grant', `a person never ${what} themselves`)
  }
}

/**
 * Holds the committee against its archive until the transaction ends (FOR SHARE: placements run beside each other) and answers its state as
 * committed. The archive locks the committee FOR UPDATE first: it either waits for the placement and then ends it, or the placement waits and
 * reads `archived`. Take it before any row of the committee is locked, the order the archive takes them in.
 */
export async function lockCommittee(tx: Sql, customerId: string, orgUnitId: string): Promise<string> {
  return one(await tx<{ state: string }[]>`SELECT state FROM idt.org_unit WHERE customer_id = ${customerId}::uuid AND org_unit_id = ${orgUnitId}::uuid FOR SHARE`, `org unit ${orgUnitId}`).state
}

/** A voting membership and an office always name a committee: the vote and an office are decided and held per committee. */
export function requireUnit(orgUnitId: string | null | undefined, what: string): void {
  if (!orgUnitId) throw new GrantError('unit_required', `${what} names a committee`)
}

/**
 * An UPDATE of exactly the named columns: a column that is not in the list is not in the statement, so a trigger that fires on the
 * columns of the SET list (the derived grants) fires only for a column that really changes. `cast` is the column's own type.
 */
export async function updateColumns(
  tx: Sql,
  table: 'idt.membership' | 'idt.tenure' | 'idt.seat' | 'idt.org_unit',
  keyColumn: string,
  key: string,
  customerId: string,
  cols: readonly { column: string; value?: unknown; cast?: string; raw?: string }[],
  actor: { kind: string; id: string | null },
): Promise<number> {
  const params: unknown[] = []
  const sets = cols.map((c) => {
    // `raw` is a fixed SQL expression of this module's callers (now()): the instant of an "end now" is the DATABASE's, the clock the derived grants read
    if (c.raw) return `${c.column} = ${c.raw}`
    params.push(c.value)
    return `${c.column} = $${params.length}::${c.cast}`
  })
  params.push(actor.kind, actor.id, customerId, key)
  const n = params.length
  const rows = await tx.unsafe<{ row_version: number }[]>(
    `UPDATE ${table} SET ${[...sets, `updated_by_kind = $${n - 3}`, `updated_by = $${n - 2}::uuid`].join(', ')}
      WHERE customer_id = $${n - 1}::uuid AND ${keyColumn} = $${n}::uuid RETURNING row_version::int AS row_version`,
    params as never[],
  )
  return rows[0]!.row_version
}

export type MembershipEndReason = 'term_end' | 'resigned' | 'removed' | 'data_correction'
export type TenureEndReason = 'term_end' | 'resigned' | 'removed' | 'succeeded' | 'data_correction'

export interface EndInput {
  /** The last day of the membership or tenure (a planned end); absent with `now`. */
  endedOn?: string
  /** End now: today's date AND the instant, so every right ends on the very next request. */
  now?: boolean
  basis?: Basis | null
}

export function endMode(i: EndInput, what: string): 'now' | 'planned' {
  if (i.now === true) {
    if (i.endedOn !== undefined) throw new BodiesError('INVALID', `${what}: give endedOn or now, not both`)
    return 'now'
  }
  if (i.endedOn === undefined) throw new BodiesError('INVALID', `${what}: endedOn is required unless now is set`)
  return 'planned'
}

/**
 * The first free day of the parking window on which no other holder of a single-holder seat has a tenure: where a tenure that never started
 * is parked when it is withdrawn (its one-day range still counts for the seat's exclusion constraint).
 */
async function freeTenureDay(tx: Sql, tenureId: string, seatId: string): Promise<string> {
  return one(
    await tx<{ d: string }[]>`
      SELECT (${PARKED_FROM}::date + g.n)::text AS d FROM generate_series(0, ${PARKED_DAYS}::int) AS g(n)
       WHERE NOT EXISTS (SELECT 1 FROM idt.tenure o WHERE o.seat_id = ${seatId}::uuid AND o.tenure_id <> ${tenureId}::uuid AND o.seat_holder_cardinality = 'single'
                           AND daterange(o.starts_on, o.ended_on, '[]') @> (${PARKED_FROM}::date + g.n))
       ORDER BY g.n LIMIT 1`,
    'a free day for the withdrawn tenure',
  ).d
}

/** The same for a membership: the first free parking day on which the person has no other membership of this committee and kind. */
async function freeMembershipDay(tx: Sql, m: MembershipRow): Promise<string> {
  return one(
    await tx<{ d: string }[]>`
      SELECT (${PARKED_FROM}::date + g.n)::text AS d FROM generate_series(0, ${PARKED_DAYS}::int) AS g(n)
       WHERE NOT EXISTS (SELECT 1 FROM idt.membership o WHERE o.person_id = ${m.person_id}::uuid AND o.body_id = ${m.body_id}::uuid AND o.membership_id <> ${m.membership_id}::uuid
                           AND coalesce(o.org_unit_id, o.body_id) = coalesce(${m.org_unit_id}::uuid, ${m.body_id}::uuid) AND o.participation_kind = ${m.participation_kind}
                           AND daterange(o.valid_from, o.valid_until, '[]') @> (${PARKED_FROM}::date + g.n))
       ORDER BY g.n LIMIT 1`,
    'a free day for the withdrawn membership',
  ).d
}

export interface MembershipRow {
  membership_id: string
  body_id: string
  org_unit_id: string | null
  person_id: string
  participation_kind: string
  voting: boolean
  valid_from: string
}

/**
 * Ends one membership inside the caller's transaction, which has locked the row and checked that it may be ended. A placement that has not
 * started yet and is ended now is withdrawn: it is parked (see freeMembershipDay), so it frees the days it held and no dated read shows it.
 */
export async function endMembershipRow(
  c: Core,
  tx: Sql,
  ctx: OpCtx,
  m: MembershipRow,
  i: EndInput & { endReason: MembershipEndReason; reasonInLedger?: boolean },
): Promise<{ rowVersion: number; changeId: string | null }> {
  const mode = endMode(i, `membership ${m.membership_id}`)
  const todayDay = mode === 'now' ? await today(tx) : ''
  const withdrawn = mode === 'now' && m.valid_from > todayDay
  const day = withdrawn ? await freeMembershipDay(tx, m) : mode === 'now' ? todayDay : i.endedOn!
  const rowVersion = await updateColumns(tx, 'idt.membership', 'membership_id', m.membership_id, ctx.customerId, [
    ...(withdrawn ? [{ column: 'valid_from', value: day, cast: 'date' }] : []),
    { column: 'valid_until', value: day, cast: 'date' },
    { column: 'end_reason', value: i.endReason, cast: 'text' },
    ...(mode === 'now' ? [{ column: 'ended_at', raw: 'now()' }] : []),
  ], by(ctx.actor))
  await c.emit(tx, ctx, 'membership.ended', rowVersion, m.membership_id, { membership_id: m.membership_id, body_id: m.body_id, person_id: m.person_id, valid_until: day, end_reason: i.endReason })
  const changeId = m.voting
    ? await recordChange(tx, ctx, {
        bodyId: m.body_id, orgUnitId: m.org_unit_id, kind: 'voting', personId: m.person_id, membershipId: m.membership_id,
        before: { voting: true, ...(withdrawn ? { valid_from: m.valid_from } : {}) },
        after: { voting: false, ended_on: day, now: mode === 'now', ...(i.reasonInLedger ? { end_reason: i.endReason } : {}), ...(withdrawn ? { withdrawn_before_start: true } : {}) },
        basis: i.basis ?? null,
      })
    : null
  return { rowVersion, changeId }
}

export interface TenureRow {
  tenure_id: string
  body_id: string
  org_unit_id: string | null
  seat_id: string
  person_id: string
  seat_kind: string
  starts_on: string
  /** the recorded end, if any */
  ended_on: string | null
  /** the planned end plus the seat's grace days; null without a planned end */
  planned_until: string | null
}

/** The holder's effective end, the last day their rights run: the recorded end, else the planned end plus grace; null: open ended. */
const effectiveEnd = (t: TenureRow): string | null => t.ended_on ?? t.planned_until

/** An end never moves a term past its effective end: a later day is refused (a correction is the way to lengthen a term). */
export function refuseLaterEnd(t: TenureRow, i: EndInput): void {
  if (i.now === true || i.endedOn === undefined) return
  if (!isCalendarDay(i.endedOn)) throw new BodiesError('INVALID', `tenure ${t.tenure_id}: endedOn is a calendar day written YYYY-MM-DD`)
  const until = effectiveEnd(t)
  if (until !== null && i.endedOn > until) throw new BodiesError('INVALID', `tenure ${t.tenure_id}: the term runs until ${until}, ending it does not lengthen it`)
}

/**
 * Ends one tenure inside the caller's transaction, which has locked the row and checked that it may be ended (endTenure, endTenuresBulk and
 * the archive of a committee share it). An office that has not started yet and is ended now is withdrawn: the row is parked on a free day of
 * the parking window for its one-day range, so the planned start date and every day up to today are free again; the ledger keeps the planned
 * start.
 */
export async function endTenureRow(
  c: Core,
  tx: Sql,
  ctx: OpCtx,
  t: TenureRow,
  i: EndInput & { endReason: TenureEndReason },
): Promise<{ rowVersion: number; changeId: string }> {
  const mode = endMode(i, `tenure ${t.tenure_id}`)
  const todayDay = mode === 'now' ? await today(tx) : ''
  const withdrawn = mode === 'now' && t.starts_on > todayDay
  // "now" on a term that already ran out keeps its last day
  const until = effectiveEnd(t)
  const day = withdrawn ? await freeTenureDay(tx, t.tenure_id, t.seat_id) : mode !== 'now' ? i.endedOn! : until !== null && until < todayDay ? until : todayDay
  const rowVersion = await updateColumns(tx, 'idt.tenure', 'tenure_id', t.tenure_id, ctx.customerId, [
    ...(withdrawn ? [{ column: 'starts_on', value: day, cast: 'date' }] : []),
    { column: 'ended_on', value: day, cast: 'date' },
    { column: 'end_reason', value: i.endReason, cast: 'text' },
    ...(mode === 'now' ? [{ column: 'ended_at', raw: 'now()' }] : []),
  ], by(ctx.actor))
  await c.emit(tx, ctx, 'tenure.ended', rowVersion, t.tenure_id, { tenure_id: t.tenure_id, seat_id: t.seat_id, seat_kind: t.seat_kind, body_id: t.body_id, person_id: t.person_id, ended_on: day, end_reason: i.endReason })
  const changeId = await recordChange(tx, ctx, {
    bodyId: t.body_id, orgUnitId: t.org_unit_id, kind: 'office_end', personId: t.person_id, tenureId: t.tenure_id,
    before: { seat_id: t.seat_id, ...(withdrawn ? { starts_on: t.starts_on } : {}) }, after: { ended_on: day, end_reason: i.endReason, now: mode === 'now', ...(withdrawn ? { withdrawn_before_start: true } : {}) }, basis: i.basis ?? null,
  })
  return { rowVersion, changeId }
}
