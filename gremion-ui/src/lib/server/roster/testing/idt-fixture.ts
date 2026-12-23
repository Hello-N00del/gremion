// Seeds for integration tests that need rows in the kernel model (`idt.*`), written as the schema's owner
// (a superuser: Row Level Security does not bind it) inside one transaction that names the customer. Test
// code only. idt rows are never deleted (the tables refuse DELETE), so a test that seeds the shared
// integration database gives every row a fresh random id, subject, pseudonym and name and filters its
// assertions to them; a suite that wants a clean slate uses a throwaway database (createThrowawayDb).
import { randomBytes, randomUUID } from 'node:crypto'
import type { Sql } from '@gremion/db'
import { vendorRoleSeedSql } from '@gremion/rights/testing'

type Tx = Parameters<Parameters<Sql['begin']>[1]>[0]

const hex = (n = 6) => randomBytes(n).toString('hex')

/** Runs `fn` in a transaction whose first statement names the customer (the setting every idt policy keys on). */
export async function inKernel<T>(admin: Sql, customerId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return (await admin.begin(async (tx) => {
    await tx`SELECT set_config('gremion.customer_id', ${customerId}, true)`
    return fn(tx as unknown as Tx)
  })) as T
}

/** The unit and body kinds the structure tables reference, and the vendor roles and capabilities the derive triggers grant. Idempotent. */
export async function seedKernelBase(admin: Sql, customerId: string): Promise<void> {
  await inKernel(admin, customerId, async (tx) => {
    const kinds: [string, 'body' | 'unit'][] = [['stura', 'body'], ['referat', 'body'], ['initiative', 'body'], ['council', 'unit'], ['committee', 'unit'], ['group', 'unit']]
    for (const [key, level] of kinds) {
      await tx`INSERT INTO idt.org_unit_kind (kind_key, customer_id, level, label_de, label_en, can_hold_seats, origin, created_by_kind, updated_by_kind)
               VALUES (${key}, ${customerId}, ${level}, ${key}, ${key}, true, 'vendor_default', 'system', 'system')
               ON CONFLICT (kind_key) DO NOTHING`
    }
    await tx.unsafe(vendorRoleSeedSql())
  })
}

export async function seedBody(tx: Tx, customerId: string, kind = 'stura'): Promise<string> {
  const [r] = await tx<{ id: string }[]>`INSERT INTO idt.body (customer_id, kind_key, name, created_by_kind, updated_by_kind)
    VALUES (${customerId}, ${kind}, ${'Body ' + hex()}, 'system', 'system') RETURNING body_id AS id`
  return r!.id
}

/** `appUnitId: null` makes a unit the port must skip (no legacy id). The default is a fresh legacy id. */
export async function seedUnit(tx: Tx, customerId: string, bodyId: string, opts: { kind?: string; appUnitId?: string | null } = {}): Promise<{ unitId: string; appUnitId: string | null }> {
  const appUnitId = opts.appUnitId === undefined ? randomUUID() : opts.appUnitId
  const [r] = await tx<{ id: string }[]>`INSERT INTO idt.org_unit (customer_id, body_id, kind_key, name, app_unit_id, created_by_kind, updated_by_kind)
    VALUES (${customerId}, ${bodyId}, ${opts.kind ?? 'committee'}, ${'Unit ' + hex()}, ${appUnitId}, 'system', 'system') RETURNING org_unit_id AS id`
  return { unitId: r!.id, appUnitId }
}

export interface SeededPerson {
  personId: string
  subject: string | null
}

export async function seedPerson(tx: Tx, customerId: string, opts: { erased?: boolean } = {}): Promise<SeededPerson> {
  const tag = hex()
  if (opts.erased) {
    const [r] = await tx<{ id: string }[]>`INSERT INTO idt.person (customer_id, account_state, pseudonym, erased_at, erasure_trigger_kind, created_by_kind, updated_by_kind)
      VALUES (${customerId}, 'erased', ${'ps-' + tag}, now(), 'admin_erasure', 'system', 'system') RETURNING person_id AS id`
    return { personId: r!.id, subject: null }
  }
  const subject = `sub-${tag}`
  const [r] = await tx<{ id: string }[]>`INSERT INTO idt.person (customer_id, idp_subject, display_name, email, pseudonym, account_state, activated_at, created_by_kind, updated_by_kind)
    VALUES (${customerId}, ${subject}, ${'Person ' + tag}, ${`p-${tag}@example.org`}, ${'ps-' + tag}, 'active', now(), 'system', 'system') RETURNING person_id AS id`
  return { personId: r!.id, subject }
}

export interface MembershipSeed {
  bodyId: string
  unitId: string | null
  personId: string
  kind?: string
  voting?: boolean
  validFrom?: string // SQL date expression, default: 10 days ago
  validUntil?: string | null // SQL date expression
  endedAt?: string | null // SQL timestamptz expression
  createdAt?: string // SQL timestamptz expression
}

/** Date arguments are SQL expressions (`current_date - 3`), checked against a conservative pattern: they are spliced, not bound. */
const EXPR = /^[a-z0-9_ ()+\-':.]+$/i
const expr = (e: string | null | undefined, fallback: string): string => {
  const v = e === undefined ? fallback : e === null ? 'NULL' : e
  if (!EXPR.test(v)) throw new RangeError(`not an allowed SQL expression in a test seed: ${v}`)
  return v
}

export async function seedMembership(tx: Tx, customerId: string, m: MembershipSeed): Promise<string> {
  const kind = m.kind ?? 'elected_member'
  const voting = m.voting ?? kind !== 'non_voting_helper'
  const [r] = await tx.unsafe<{ id: string }[]>(
    `INSERT INTO idt.membership (customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, valid_until, ended_at, source, created_at, created_by_kind, updated_by_kind)
     VALUES ($1, $2, $3, $4, $5, $6, ${expr(m.validFrom, 'current_date - 10')}, ${expr(m.validUntil, 'NULL')}, ${expr(m.endedAt, 'NULL')}, 'import', ${expr(m.createdAt, 'now()')}, 'system', 'system')
     RETURNING membership_id AS id`,
    [customerId, m.bodyId, m.unitId, m.personId, kind, voting],
  )
  return r!.id
}

export async function seedSeat(
  tx: Tx,
  customerId: string,
  s: { bodyId: string; unitId: string | null; title: string; fillMode?: string; appSeatId?: string | null; graceDays?: number },
): Promise<string> {
  const fill = s.fillMode ?? 'appointment'
  const [r] = await tx<{ id: string }[]>`INSERT INTO idt.seat (customer_id, body_id, org_unit_id, title, seat_kind, fill_mode, holder_cardinality, voting, app_seat_id, grace_days, created_by_kind, updated_by_kind)
    VALUES (${customerId}, ${s.bodyId}, ${s.unitId}, ${s.title}, 'office', ${fill}, 'single', false, ${s.appSeatId === undefined ? randomUUID() : s.appSeatId}, ${s.graceDays ?? 14}, 'system', 'system')
    RETURNING seat_id AS id`
  return r!.id
}

export interface TenureSeed {
  bodyId: string
  seatId: string
  personId: string
  startsOn?: string // default 100 days ago
  plannedEndOn?: string | null
  endedOn?: string | null
  endReason?: string | null
  endedAt?: string | null
  source?: string
  createdBy?: { kind: 'system' } | { kind: 'person'; personId: string }
  createdAt?: string
}

export async function seedTenure(tx: Tx, customerId: string, t: TenureSeed): Promise<string> {
  const by = t.createdBy ?? { kind: 'system' }
  const [r] = await tx.unsafe<{ id: string }[]>(
    `INSERT INTO idt.tenure (customer_id, body_id, seat_id, seat_holder_cardinality, person_id, starts_on, planned_end_on, ended_on, end_reason, ended_at, source, created_at, created_by_kind, created_by, updated_by_kind, updated_by)
     VALUES ($1, $2, $3, 'single', $4, ${expr(t.startsOn, 'current_date - 100')}, ${expr(t.plannedEndOn, 'NULL')}, ${expr(t.endedOn, 'NULL')}, ${t.endReason ? `'${t.endReason.replace(/[^a-z_]/g, '')}'` : 'NULL'}, ${expr(t.endedAt, 'NULL')}, '${(t.source ?? 'appointment').replace(/[^a-z_]/g, '')}', ${expr(t.createdAt, 'now()')}, $5, $6, $5, $6)
     RETURNING tenure_id AS id`,
    [customerId, t.bodyId, t.seatId, t.personId, by.kind, by.kind === 'person' ? by.personId : null],
  )
  return r!.id
}

/** A roster_change entry of a tenure carrying a note code (the way the backfill records a recall). */
export async function seedTenureNote(tx: Tx, customerId: string, o: { bodyId: string; tenureId: string; note: string; kind?: 'note' | 'office_end' }): Promise<void> {
  await tx`INSERT INTO idt.roster_change (customer_id, body_id, kind, tenure_id, basis_note, actor_kind) VALUES (${customerId}, ${o.bodyId}, ${o.kind ?? 'note'}, ${o.tenureId}, ${o.note}, 'system')`
}
