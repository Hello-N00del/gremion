// modules/handover/test/schema.integration.test.ts
//
// The handover schema against a real throwaway Postgres: migrations 001 and 002 apply
// through the ONE runner (runMigrations) on a database that has no lifecycle around it
// (the one thing 002 needs from the lifecycle, the role m_handover_app, is created first),
// the schema gate accepts manifest.json, the 13 tables are there, and the constraints the
// plan pins (conditional module id, one open event per person and track, binding xor,
// value ranges) hold. A missing app role is a loud failure of 002, never a silent skip.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkSchemaCurrent } from '@gremion/tenant-store'
import { APP_ROLE, connectAdmin, connectScratchDb, createEmptyDb, dropScratchDb, HANDOVER_MIGRATIONS_DIR, migrate, type ScratchSql } from './support/scratch-pg.ts'

const DB = 'handover_test_schema'

const TABLES = [
  'handover_track',
  'handover_track_binding',
  'handover_track_module',
  'handover_section',
  'handover_event',
  'handover_event_signatory',
  'handover_event_gap',
  'handover_event_step',
  'handover_event_question',
  'handover_event_contribution',
  'handover_snapshot',
  'handover_snapshot_value',
  'handover_snapshot_redaction',
]

const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'
const ROLE = '33333333-3333-4333-8333-333333333333'
const UNIT = '44444444-4444-4444-8444-444444444444'

let admin: ScratchSql
let sql: ScratchSql
let applied: string[]

/** The SQLSTATE and constraint a rejected statement carries. */
async function rejected(run: () => PromiseLike<unknown>): Promise<{ code?: string; constraint?: string; message: string }> {
  try {
    await run()
  } catch (err) {
    const e = err as { code?: string; constraint_name?: string; message: string }
    return { code: e.code, constraint: e.constraint_name, message: e.message }
  }
  throw new Error('the statement was accepted, expected a constraint violation')
}

async function newTrack(key: string): Promise<string> {
  const [t] = await sql<{ id: string }[]>`INSERT INTO handover_track (key, name) VALUES (${key}, ${`Track ${key}`}) RETURNING id`
  return t!.id
}

beforeAll(async () => {
  admin = connectAdmin()
  await admin.unsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN CREATE ROLE ${APP_ROLE} NOLOGIN; END IF; END $$`)
  await createEmptyDb(admin, DB)
  sql = connectScratchDb(DB, { max: 2 })
  applied = await migrate(sql)
})

afterAll(async () => {
  await sql?.end({ timeout: 5 })
  if (admin) {
    await dropScratchDb(admin, DB)
    await admin.end({ timeout: 5 })
  }
})

describe('applies 001 and 002 through runMigrations and the schema gate accepts manifest.json', () => {
  it('applied exactly the two files, in order', () => {
    expect(applied).toEqual(['001_init.sql', '002_snapshot_immutability.sql'])
  })

  it('the schema gate reports the database current against migrations/manifest.json', async () => {
    const status = await checkSchemaCurrent({ sql: sql as never, dir: HANDOVER_MIGRATIONS_DIR })
    expect(status).toEqual({ state: 'current', pending: [], unknown: [], mismatched: [] })
  })

  it('creates the 13 tables', async () => {
    const rows = await sql<{ tablename: string }[]>`
      SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public' AND tablename LIKE 'handover\_%' ORDER BY tablename`
    expect(rows.map((r) => r.tablename)).toEqual([...TABLES].sort())
  })

  it('every primary key is a uuid with gen_random_uuid() (except the composite-key tables)', async () => {
    const rows = await sql<{ table_name: string; data_type: string; column_default: string | null }[]>`
      SELECT table_name, data_type, column_default FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'id' AND table_name LIKE 'handover\_%'`
    expect(rows.length).toBeGreaterThanOrEqual(9)
    for (const r of rows) {
      expect(r.data_type, r.table_name).toBe('uuid')
      expect(r.column_default, r.table_name).toMatch(/gen_random_uuid/)
    }
  })
})

describe('handover_track', () => {
  it('key is unique and the proposal window is bounded 1..365 (default 60)', async () => {
    const id = await newTrack('vorsitz')
    const [t] = await sql<{ proposal_window_days: number; countersign_required: boolean }[]>`SELECT proposal_window_days, countersign_required FROM handover_track WHERE id = ${id}`
    expect(t).toEqual({ proposal_window_days: 60, countersign_required: false })
    expect((await rejected(() => sql`INSERT INTO handover_track (key, name) VALUES ('vorsitz', 'again')`)).code).toBe('23505')
    for (const days of [0, 366, -1]) {
      expect((await rejected(() => sql`INSERT INTO handover_track (key, name, proposal_window_days) VALUES (${`k${days}`}, 'x', ${days})`)).code, String(days)).toBe('23514')
    }
    await sql`INSERT INTO handover_track (key, name, proposal_window_days) VALUES ('edge-1', 'x', 1), ('edge-365', 'x', 365)`
  })
})

describe('handover_track_binding', () => {
  it('rejects a binding with both role_id and org_unit_id set, or neither (xor check)', async () => {
    const track = await newTrack('bind-xor')
    const both = await rejected(() => sql`INSERT INTO handover_track_binding (track_id, bind_kind, role_id, org_unit_id) VALUES (${track}, 'role', ${ROLE}, ${UNIT})`)
    expect(both.code).toBe('23514')
    const neither = await rejected(() => sql`INSERT INTO handover_track_binding (track_id, bind_kind) VALUES (${track}, 'role')`)
    expect(neither.code).toBe('23514')
  })

  it('a role binding needs role_id and an org_unit binding needs org_unit_id (kind matches the column)', async () => {
    const track = await newTrack('bind-kind')
    expect((await rejected(() => sql`INSERT INTO handover_track_binding (track_id, bind_kind, org_unit_id) VALUES (${track}, 'role', ${UNIT})`)).code).toBe('23514')
    expect((await rejected(() => sql`INSERT INTO handover_track_binding (track_id, bind_kind, role_id) VALUES (${track}, 'org_unit', ${ROLE})`)).code).toBe('23514')
    expect((await rejected(() => sql`INSERT INTO handover_track_binding (track_id, bind_kind, role_id) VALUES (${track}, 'team', ${ROLE})`)).code).toBe('23514')
  })

  it('the same role (or unit) cannot be bound twice to one track, a different track may', async () => {
    const a = await newTrack('bind-uniq-a')
    const b = await newTrack('bind-uniq-b')
    await sql`INSERT INTO handover_track_binding (track_id, bind_kind, role_id) VALUES (${a}, 'role', ${ROLE})`
    await sql`INSERT INTO handover_track_binding (track_id, bind_kind, org_unit_id, resolved_org_unit_id) VALUES (${a}, 'org_unit', ${UNIT}, ${UNIT})`
    expect((await rejected(() => sql`INSERT INTO handover_track_binding (track_id, bind_kind, role_id) VALUES (${a}, 'role', ${ROLE})`)).code).toBe('23505')
    expect((await rejected(() => sql`INSERT INTO handover_track_binding (track_id, bind_kind, org_unit_id) VALUES (${a}, 'org_unit', ${UNIT})`)).code).toBe('23505')
    await sql`INSERT INTO handover_track_binding (track_id, bind_kind, role_id) VALUES (${b}, 'role', ${ROLE})`
  })

  it('bindings and module selections go with their track (cascade)', async () => {
    const track = await newTrack('bind-cascade')
    await sql`INSERT INTO handover_track_binding (track_id, bind_kind, role_id) VALUES (${track}, 'role', ${ROLE})`
    await sql`INSERT INTO handover_track_module (track_id, module_id) VALUES (${track}, 'board')`
    expect((await rejected(() => sql`INSERT INTO handover_track_module (track_id, module_id) VALUES (${track}, 'board')`)).code).toBe('23505')
    await sql`DELETE FROM handover_track WHERE id = ${track}`
    const [n] = await sql<{ n: number }[]>`SELECT (SELECT count(*) FROM handover_track_binding WHERE track_id = ${track})::int + (SELECT count(*) FROM handover_track_module WHERE track_id = ${track})::int AS n`
    expect(n!.n).toBe(0)
  })
})

describe('handover_section', () => {
  it("rejects source_kind 'module' with a null module_id, and a module_id on a non-module section", async () => {
    const track = await newTrack('section-mod')
    const noModule = await rejected(() => sql`INSERT INTO handover_section (track_id, section_type, source_kind, title) VALUES (${track}, 'open_cards', 'module', 'Offene Karten')`)
    expect(noModule.code).toBe('23514')
    const strayModule = await rejected(() => sql`INSERT INTO handover_section (track_id, section_type, source_kind, module_id, title) VALUES (${track}, 'notes', 'free', 'board', 'Notizen')`)
    expect(strayModule.code).toBe('23514')
    await sql`INSERT INTO handover_section (track_id, section_type, source_kind, module_id, title) VALUES (${track}, 'open_cards', 'module', 'board', 'Offene Karten')`
    await sql`INSERT INTO handover_section (track_id, section_type, source_kind, title) VALUES (${track}, 'notes', 'free', 'Notizen'), (${track}, 'access', 'guided', 'Zugaenge')`
  })

  it('rejects an unknown source_kind', async () => {
    const track = await newTrack('section-kind')
    expect((await rejected(() => sql`INSERT INTO handover_section (track_id, section_type, source_kind, title) VALUES (${track}, 'x', 'magic', 'x')`)).code).toBe('23514')
  })
})

describe('handover_event', () => {
  it('starts PREPARING, needs an outgoing user, and accepts only the four states', async () => {
    const track = await newTrack('event-state')
    const [e] = await sql<{ state: string; incoming_user_id: string | null }[]>`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${track}, ${USER_A}) RETURNING state, incoming_user_id`
    expect(e).toEqual({ state: 'PREPARING', incoming_user_id: null })
    expect((await rejected(() => sql`INSERT INTO handover_event (track_id) VALUES (${track})`)).code).toBe('23502')
    expect((await rejected(() => sql`INSERT INTO handover_event (track_id, outgoing_user_id, state) VALUES (${track}, ${USER_B}, 'DONE')`)).code).toBe('23514')
    for (const state of ['READY', 'HANDOFF', 'SIGNED']) await sql`INSERT INTO handover_event (track_id, outgoing_user_id, state) VALUES (${track}, ${`u-${state}`}, ${state})`
  })

  it('a second open event for the same (track_id, outgoing_user_id) is 23505; a SIGNED one does not count; another track or person is fine', async () => {
    const track = await newTrack('event-open')
    const other = await newTrack('event-open-other')
    await sql`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${track}, ${USER_A})`
    const dup = await rejected(() => sql`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${track}, ${USER_A})`)
    expect(dup.code).toBe('23505')
    await sql`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${track}, ${USER_B})`
    await sql`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${other}, ${USER_A})`
    // two SIGNED events of the same person and track are history, not a conflict
    await sql`INSERT INTO handover_event (track_id, outgoing_user_id, state) VALUES (${other}, ${USER_B}, 'SIGNED'), (${other}, ${USER_B}, 'SIGNED')`
    // ... and once the open one is SIGNED a new open one may start
    await sql`UPDATE handover_event SET state = 'SIGNED' WHERE track_id = ${track} AND outgoing_user_id = ${USER_A}`
    await sql`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${track}, ${USER_A})`
  })

  it('the track of an event must exist (leaf-local foreign key)', async () => {
    expect((await rejected(() => sql`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (gen_random_uuid(), ${USER_A})`)).code).toBe('23503')
  })
})

describe('event children', () => {
  async function newEvent(key: string): Promise<string> {
    const track = await newTrack(key)
    const [e] = await sql<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${track}, ${USER_A}) RETURNING id`
    return e!.id
  }

  it('signatories take only the four party kinds', async () => {
    const event = await newEvent('sig-kinds')
    expect((await rejected(() => sql`INSERT INTO handover_event_signatory (event_id, party_kind, user_id, display_name) VALUES (${event}, 'janitor', ${USER_A}, 'x')`)).code).toBe('23514')
    for (const kind of ['outgoing', 'incoming', 'witness', 'countersign']) {
      await sql`INSERT INTO handover_event_signatory (event_id, party_kind, user_id, display_name) VALUES (${event}, ${kind}, ${USER_A}, 'x')`
    }
  })

  it('a module step is unique per event, module and step; a contribution per event, module and section type', async () => {
    const event = await newEvent('step-uniq')
    await sql`INSERT INTO handover_event_step (event_id, module_id, step_id, required) VALUES (${event}, 'files', 'transfer_owner', true)`
    expect((await rejected(() => sql`INSERT INTO handover_event_step (event_id, module_id, step_id, required) VALUES (${event}, 'files', 'transfer_owner', false)`)).code).toBe('23505')
    await sql`INSERT INTO handover_event_contribution (event_id, module_id, section_type, status, payload) VALUES (${event}, 'board', 'open_cards', 'ok', ${sql.json({ items: [] })})`
    expect((await rejected(() => sql`INSERT INTO handover_event_contribution (event_id, module_id, section_type, status) VALUES (${event}, 'board', 'open_cards', 'unavailable')`)).code).toBe('23505')
    expect((await rejected(() => sql`INSERT INTO handover_event_contribution (event_id, module_id, section_type, status) VALUES (${event}, 'board', 'other', 'gone')`)).code).toBe('23514')
  })

  it('gaps, questions and signatories go with their event (cascade)', async () => {
    const event = await newEvent('children-cascade')
    await sql`INSERT INTO handover_event_gap (event_id, code, note, created_by) VALUES (${event}, 'not_applicable', 'n/a', ${USER_A})`
    await sql`INSERT INTO handover_event_question (event_id, asked_by, question) VALUES (${event}, ${USER_B}, 'Wo liegt der Schluessel?')`
    await sql`INSERT INTO handover_event_signatory (event_id, party_kind, user_id, display_name) VALUES (${event}, 'outgoing', ${USER_A}, 'Alice Example')`
    await sql`DELETE FROM handover_event WHERE id = ${event}`
    const [n] = await sql<{ n: number }[]>`
      SELECT (SELECT count(*) FROM handover_event_gap WHERE event_id = ${event})::int
           + (SELECT count(*) FROM handover_event_question WHERE event_id = ${event})::int
           + (SELECT count(*) FROM handover_event_signatory WHERE event_id = ${event})::int AS n`
    expect(n!.n).toBe(0)
  })
})

describe('handover_snapshot', () => {
  it('one snapshot per event; the audit columns are all set or all null', async () => {
    const track = await newTrack('snap-one')
    const [e] = await sql<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${track}, ${USER_A}) RETURNING id`
    const payload = sql.json({ fields: { '/a': 'commitment' } })
    await sql`INSERT INTO handover_snapshot (event_id, payload, content_hash) VALUES (${e!.id}, ${payload}, 'h1')`
    expect((await rejected(() => sql`INSERT INTO handover_snapshot (event_id, payload, content_hash) VALUES (${e!.id}, ${payload}, 'h2')`)).code).toBe('23505')
    const track2 = await newTrack('snap-two')
    const [e2] = await sql<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${track2}, ${USER_A}) RETURNING id`
    expect((await rejected(() => sql`INSERT INTO handover_snapshot (event_id, payload, content_hash, audit_log_id) VALUES (${e2!.id}, ${payload}, 'h3', 5)`)).code).toBe('23514')
    expect((await rejected(() => sql`INSERT INTO handover_snapshot (event_id, payload, content_hash, finalized_at) VALUES (${e2!.id}, ${payload}, 'h3', now())`)).code).toBe('23514')
  })
})

describe('002 needs the app role (fail loudly, never skip)', () => {
  it('on a database migrated without m_handover_app, 002 fails and rolls back whole', async () => {
    // the role is cluster-wide: this file's own database is the only thing that holds privileges for it,
    // so it goes first. A leftover database from an aborted run keeps the role alive and fails this test
    // loudly on DROP ROLE instead of letting it pass without proving anything.
    await sql.end({ timeout: 5 })
    await dropScratchDb(admin, DB)
    await admin.unsafe(`DROP ROLE "${APP_ROLE}"`)
    const db = 'handover_test_schema_norole'
    await createEmptyDb(admin, db)
    const bare = connectScratchDb(db, { max: 2 })
    try {
      await expect(migrate(bare)).rejects.toThrow(/002_snapshot_immutability\.sql failed and was rolled back.*m_handover_app/)
      const [t] = await bare<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_tables WHERE tablename = 'handover_snapshot'`
      expect(t!.n).toBe(0)
      const [ledger] = await bare<{ files: string[] }[]>`SELECT array_agg(filename ORDER BY filename) AS files FROM schema_migrations`
      expect(ledger!.files).toEqual(['001_init.sql'])
    } finally {
      await bare.end({ timeout: 5 })
      await dropScratchDb(admin, db)
      await admin.unsafe(`CREATE ROLE "${APP_ROLE}" NOLOGIN`)
    }
  })
})
