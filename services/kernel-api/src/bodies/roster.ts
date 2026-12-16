// services/kernel-api/src/bodies/roster.ts -- what the roster operations (people.ts, structure.ts) share: the "based on" reference,
// the append-only roster_change ledger for the statute-bound changes (the vote, an office taken up or ended, a day shift), the
// self-grant fence and the database's own calendar day.
import type { Sql } from '@gremion/db'
import { GrantError } from '../authz/errors.ts'
import { by, type OpCtx } from './core.ts'
import { BodiesError } from './errors.ts'

/** The reference a voting or office change is based on (an election result, a decision, a paper decision). */
export interface Basis {
  kind: 'election' | 'decision' | 'paper'
  ref?: string | null
  note?: string | null
}

export type RosterChangeKind = 'voting' | 'office_assign' | 'office_end' | 'term_shift' | 'note'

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
export const PARKED_FROM = '1900-01-01'
export const PARKED_BEFORE = '1911-01-01'
/** How many distinct parking days the window holds (days from PARKED_FROM). */
export const PARKED_DAYS = 3650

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
