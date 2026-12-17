// U1 (usermgmt): the roster columns of migration bodies/0006: the legacy-id anchors, grace days, the "end now"
// instant, the one liveness predicate and the append-only roster_change ledger.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { uuidv7 } from './db.ts'
import { buildWorld, insertOrgUnit, insertSeat, type World } from './world.ts'

let w: World
let unit: string
beforeAll(async () => {
  w = await buildWorld('schemaroster')
  unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
})
afterAll(async () => {
  await w?.db.close()
})

const failure = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (e) {
    const x = e as { code?: string; constraint_name?: string; message?: string }
    return `${x.code}:${x.constraint_name ?? x.message}`
  }
}

describe('adds the roster columns', () => {
  it('org_unit.app_unit_id is unique per customer where set, many rows may leave it NULL', async () => {
    const legacy = uuidv7()
    await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Alt 1', { appUnitId: legacy })
    const again = await failure(insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Alt 2', { appUnitId: legacy }))
    expect(again.startsWith('23505:')).toBe(true)
    await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', 'Neu 1')
    await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'group', 'Neu 2')
    const n = await w.db.admin`SELECT count(*)::int AS n FROM idt.org_unit WHERE app_unit_id IS NULL`
    expect(n[0]!.n).toBeGreaterThanOrEqual(3)
  })

  it('seat.app_seat_id is unique per customer where set', async () => {
    const legacy = uuidv7()
    const a = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit })
    const b = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, title: 'Kasse' })
    await w.db.admin`UPDATE idt.seat SET app_seat_id = ${legacy}::uuid WHERE seat_id = ${a}::uuid`
    const again = await failure(w.db.admin`UPDATE idt.seat SET app_seat_id = ${legacy}::uuid WHERE seat_id = ${b}::uuid`)
    expect(again.startsWith('23505:')).toBe(true)
  })

  it('seat.grace_days defaults to 14 and stays within 0..90', async () => {
    const s = await insertSeat(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, title: 'Schrift' })
    const r = await w.db.admin`SELECT grace_days FROM idt.seat WHERE seat_id = ${s}::uuid`
    expect(r[0]!.grace_days).toBe(14)
    expect(await failure(w.db.admin`UPDATE idt.seat SET grace_days = 91 WHERE seat_id = ${s}::uuid`)).toBe('23514:seat_grace_days_check')
    expect(await failure(w.db.admin`UPDATE idt.seat SET grace_days = -1 WHERE seat_id = ${s}::uuid`)).toBe('23514:seat_grace_days_check')
    await w.db.admin`UPDATE idt.seat SET grace_days = 0 WHERE seat_id = ${s}::uuid`
    await w.db.admin`UPDATE idt.seat SET grace_days = 90 WHERE seat_id = ${s}::uuid`
  })

  it('membership and tenure carry a nullable ended_at (the "end now" instant)', async () => {
    const r = await w.db.admin<{ table_name: string; is_nullable: string; data_type: string }[]>`
      SELECT table_name, is_nullable, data_type FROM information_schema.columns
       WHERE table_schema = 'idt' AND column_name = 'ended_at' AND table_name IN ('membership', 'tenure') ORDER BY table_name`
    expect(r.map((x) => [x.table_name, x.is_nullable, x.data_type])).toEqual([
      ['membership', 'YES', 'timestamp with time zone'],
      ['tenure', 'YES', 'timestamp with time zone'],
    ])
  })
})

describe('idt.is_live, the one liveness predicate', () => {
  // from/until are SQL expressions over current_date, ended_at one over now(): the database clock decides, never a JS date.
  it.each([
    ['started, open', 'current_date', 'NULL::date', 'NULL::timestamptz', true],
    ['starts tomorrow', 'current_date + 1', 'NULL::date', 'NULL::timestamptz', false],
    ['ended yesterday (planned)', 'current_date - 5', 'current_date - 1', 'NULL::timestamptz', false],
    ['planned end today stays live until midnight', 'current_date - 5', 'current_date', 'NULL::timestamptz', true],
    ['planned end tomorrow', 'current_date - 5', 'current_date + 1', 'NULL::timestamptz', true],
    ['end now: the date is today and ended_at is now', 'current_date - 5', 'current_date', 'now()', false],
    ['end now with an instant in the past', 'current_date - 5', 'NULL::date', "now() - interval '1 second'", false],
    ['an instant still ahead', 'current_date - 5', 'NULL::date', "now() + interval '1 hour'", true],
  ] as const)('%s', async (_name, from, until, endedAt, expected) => {
    const r = await w.db.admin.unsafe<{ live: boolean }[]>(`SELECT idt.is_live(${from}, ${until}, ${endedAt}) AS live`)
    expect(r[0]!.live).toBe(expected)
  })
})

describe('idt.roster_change, the append-only roster ledger', () => {
  const row = async (o: { kind?: string; basisKind?: string | null; note?: string | null; id?: string } = {}) =>
    w.db.admin<{ change_id: string }[]>`
      INSERT INTO idt.roster_change (change_id, customer_id, body_id, org_unit_id, kind, person_id, before, after, basis_kind, basis_note, actor_kind)
      VALUES (${o.id ?? uuidv7()}::uuid, ${w.db.customerId}::uuid, ${w.bodyA}::uuid, ${unit}::uuid, ${o.kind ?? 'note'}, ${w.persons.alice!}::uuid, NULL, ${w.db.admin.json({ code: 'succession_day_shift' })}, ${o.basisKind ?? null}, ${o.note ?? null}, 'system')
      RETURNING change_id::text`

  it('accepts a row and stamps its time', async () => {
    const r = await row({ kind: 'voting', basisKind: 'decision' })
    const at = await w.db.admin`SELECT at FROM idt.roster_change WHERE change_id = ${r[0]!.change_id}::uuid`
    expect(at[0]!.at).toBeInstanceOf(Date)
  })

  it('UPDATE, DELETE and TRUNCATE are refused', async () => {
    const r = await row()
    const id = r[0]!.change_id
    expect(await failure(w.db.admin`UPDATE idt.roster_change SET kind = 'voting' WHERE change_id = ${id}::uuid`)).toMatch(/^23514:.*append-only/)
    expect(await failure(w.db.admin`DELETE FROM idt.roster_change WHERE change_id = ${id}::uuid`)).toMatch(/^23514:.*never deleted/)
    expect(await failure(w.db.admin.unsafe('TRUNCATE idt.roster_change'))).toMatch(/^23514:.*never truncated/)
  })

  it('checks the kind, the basis, the note length and the id version', async () => {
    expect((await failure(row({ kind: 'other' }))).startsWith('23514:')).toBe(true)
    expect((await failure(row({ basisKind: 'rumour' }))).startsWith('23514:')).toBe(true)
    expect((await failure(row({ note: 'x'.repeat(501) }))).startsWith('23514:')).toBe(true)
    await row({ note: 'x'.repeat(500) })
    // a v4 id is refused (every idt id is a UUIDv7)
    expect((await failure(row({ id: '0b6f3d0a-6d54-4bb6-9d29-3a6a5f7a9f4e' }))).startsWith('23514:')).toBe(true)
  })

  it('RLS: without gremion.customer_id the app role sees zero rows, with it the customer sees its own', async () => {
    await row()
    const none = await w.db.app`SELECT count(*)::int AS n FROM idt.roster_change`
    expect(none[0]!.n).toBe(0)
    const own = await w.db.app.begin(async (tx) => {
      await tx`SELECT set_config('gremion.customer_id', ${w.db.customerId}, true)`
      return tx`SELECT count(*)::int AS n FROM idt.roster_change`
    })
    expect(own[0]!.n).toBeGreaterThan(0)
  })
})
