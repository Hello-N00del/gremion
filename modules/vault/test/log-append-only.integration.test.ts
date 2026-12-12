// modules/vault/test/log-append-only.integration.test.ts
//
// The vault log is append-only, proven in the state the real lifecycle leaves a database in: the
// module owner (m_vault, NOLOGIN) ran the migrations, THEN the lifecycle's blanket grant gave the app
// role (m_vault_app) SELECT, INSERT, UPDATE and DELETE on every table. Privileges alone therefore do
// not hold the log; the guard is the trigger's owner check, and every case below runs as the app
// role with those privileges in place (plus TRUNCATE, to make the statement trigger do the work).
//
// The one writer of existing rows is vault_erase_subject(text): a SECURITY DEFINER function owned by
// the migrating role, with a pinned search_path and EXECUTE for the app role only, that replaces a
// person's id in actor and subject with a pseudonym and touches nothing else.
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  APP_ROLE,
  connectAdmin,
  connectScratchDb,
  createEmptyDb,
  dropScratchDb,
  migrate,
  OWNER_ROLE,
  provisionLikeLifecycle,
  type ScratchSql,
} from './support/scratch-pg.ts'
import { ALICE, BOB, COUNCIL, CAROL, seedLog, uuidN } from './support/seed.ts'

const DB = 'vault_test_log'
const BARE_DB = 'vault_test_log_bare'
const STRANGER = 'vault_test_stranger'

let admin: ScratchSql
let app: ScratchSql
let owner: ScratchSql
let stranger: ScratchSql

async function failure(run: () => PromiseLike<unknown>): Promise<{ message: string; code: string }> {
  try {
    await run()
  } catch (err) {
    return { message: (err as Error).message, code: String((err as { code?: unknown }).code) }
  }
  throw new Error('the statement was accepted, expected it to fail')
}

const pseudonym = (id: string): string => `erased-${createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 16)}`

beforeAll(async () => {
  admin = connectAdmin()
  await provisionLikeLifecycle(admin, DB)
  // the lifecycle's blanket grant carries no TRUNCATE; give it, so the statement trigger is what refuses
  owner = connectScratchDb(DB, { max: 2, role: OWNER_ROLE })
  await owner.unsafe(`GRANT ALL ON ALL TABLES IN SCHEMA public TO "${APP_ROLE}"`)
  app = connectScratchDb(DB, { max: 2, role: APP_ROLE })
  await admin.unsafe(`DROP ROLE IF EXISTS ${STRANGER}`)
  await admin.unsafe(`CREATE ROLE ${STRANGER} NOLOGIN`)
  stranger = connectScratchDb(DB, { max: 1, role: STRANGER })
}, 60_000)

afterAll(async () => {
  await stranger?.end({ timeout: 5 })
  await app?.end({ timeout: 5 })
  await owner?.end({ timeout: 5 })
  if (admin) {
    await dropScratchDb(admin, DB)
    await dropScratchDb(admin, BARE_DB)
    await admin.unsafe(`DROP ROLE IF EXISTS ${STRANGER}`)
    await admin.end({ timeout: 5 })
  }
}, 60_000)

describe('vault_log is append-only even for a role with full DML', () => {
  it('INSERT works for the app role', async () => {
    await seedLog(app, ALICE, 'setup', { unitId: COUNCIL, detail: { version: 1 } })
    const [r] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM vault_log`
    expect(r!.n).toBeGreaterThanOrEqual(1)
  })

  it('UPDATE, DELETE and TRUNCATE fail with vault_log_append_only', async () => {
    expect((await failure(() => app`UPDATE vault_log SET actor = ${BOB}`)).message).toMatch(/vault_log_append_only/)
    expect((await failure(() => app`UPDATE vault_log SET detail = '{}'::jsonb WHERE kind = 'setup'`)).message).toMatch(/vault_log_append_only/)
    expect((await failure(() => app`DELETE FROM vault_log`)).message).toMatch(/vault_log_append_only/)
    expect((await failure(() => app.unsafe('TRUNCATE vault_log'))).message).toMatch(/vault_log_append_only/)
    // the rows are all still there
    const [r] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM vault_log WHERE actor = ${ALICE}`
    expect(r!.n).toBeGreaterThanOrEqual(1)
  })

  it('an entry delete never reaches the log: no cascade runs from vault_entry', async () => {
    const entryId = uuidN(0xe02)
    await seedLog(app, ALICE, 'reveal', { unitId: COUNCIL, entryId })
    await app`INSERT INTO vault_entry (id, unit_id, version, overview, secret, created_by, updated_by)
              VALUES (${entryId}, ${COUNCIL}, 1, ${Buffer.alloc(300, 1)}, ${Buffer.alloc(300, 2)}, ${ALICE}, ${ALICE})`
    await app`DELETE FROM vault_entry WHERE id = ${entryId}`
    const [r] = await app<{ n: number }[]>`SELECT count(*)::int AS n FROM vault_log WHERE entry_id = ${entryId}`
    expect(r!.n).toBe(1)
  })
})

describe('vault_erase_subject', () => {
  it('replaces the person in actor and subject with erased-<16 hex> and changes no other column', async () => {
    await seedLog(app, CAROL, 'grant', { unitId: COUNCIL, subject: BOB, detail: { version: 1, keyId: 'ab12' } })
    await seedLog(app, BOB, 'reveal', { unitId: COUNCIL, entryId: uuidN(0xe03), detail: { version: 1 } })
    await seedLog(app, CAROL, 'revoke', { unitId: COUNCIL, subject: CAROL })
    const before = await owner<Record<string, unknown>[]>`
      SELECT id, at, kind, unit_id, entry_id, detail::text AS detail, actor, subject FROM vault_log ORDER BY id`
    const [res] = await app<{ n: string }[]>`SELECT public.vault_erase_subject(${BOB}) AS n`
    expect(Number(res!.n)).toBe(2)
    const after = await owner<Record<string, unknown>[]>`
      SELECT id, at, kind, unit_id, entry_id, detail::text AS detail, actor, subject FROM vault_log ORDER BY id`
    expect(after).toHaveLength(before.length)
    const p = pseudonym(BOB)
    for (let i = 0; i < before.length; i += 1) {
      const b = before[i]!
      const a = after[i]!
      expect({ ...a, actor: undefined, subject: undefined }).toEqual({ ...b, actor: undefined, subject: undefined })
      expect(a.actor).toBe(b.actor === BOB ? p : b.actor)
      expect(a.subject).toBe(b.subject === BOB ? p : b.subject)
    }
    // a second call finds nothing left to replace
    const [again] = await app<{ n: string }[]>`SELECT public.vault_erase_subject(${BOB}) AS n`
    expect(Number(again!.n)).toBe(0)
  })

  it('refuses an empty id and an id that already is a pseudonym', async () => {
    expect((await failure(() => app`SELECT public.vault_erase_subject('')`)).message).toMatch(/erase_subject_invalid/)
    expect((await failure(() => app`SELECT public.vault_erase_subject(${pseudonym(ALICE)})`)).message).toMatch(/erase_subject_invalid/)
  })

  it('pins its search_path, runs as definer, and is callable by the app role and the owner only', async () => {
    const [fn] = await owner<{ proconfig: string[] | null; secdef: boolean; owner: string }[]>`
      SELECT p.proconfig, p.prosecdef AS secdef, pg_catalog.pg_get_userbyid(p.proowner) AS owner
        FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'vault_erase_subject'`
    expect(fn!.secdef).toBe(true)
    expect(fn!.owner).toBe(OWNER_ROLE)
    expect(fn!.proconfig ?? []).toEqual(expect.arrayContaining([expect.stringMatching(/^search_path=pg_catalog, public, pg_temp$/)]))
    const f = await failure(() => stranger`SELECT public.vault_erase_subject('someone@example.org')`)
    expect(f.code).toBe('42501')
    await owner`SELECT public.vault_erase_subject('someone@example.org')`
  })

  it('the trigger function is not a definer function (it must see the caller, not the owner)', async () => {
    const rows = await owner<{ proname: string; secdef: boolean }[]>`
      SELECT p.proname, p.prosecdef AS secdef FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.prorettype = 'pg_catalog.trigger'::regtype AND p.proname LIKE 'vault\_%'`
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) expect(r.secdef, r.proname).toBe(false)
  })
})

describe('a database migrated without the app role', () => {
  it('fails the whole migration loudly and leaves no table behind (the grant is unconditional)', async () => {
    // roles are cluster-wide: park the app role under another name for the length of this run
    await admin.unsafe(`ALTER ROLE "${APP_ROLE}" RENAME TO "${APP_ROLE}_parked"`)
    try {
      await createEmptyDb(admin, BARE_DB)
      const bare = connectScratchDb(BARE_DB, { max: 2 })
      try {
        const f = await failure(() => migrate(bare))
        expect(f.message).toMatch(new RegExp(`role "${APP_ROLE}" does not exist|${APP_ROLE}`))
        const [r] = await bare<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_catalog.pg_tables WHERE tablename = 'vault_log'`
        expect(r!.n).toBe(0)
      } finally {
        await bare.end({ timeout: 5 })
      }
    } finally {
      await admin.unsafe(`ALTER ROLE "${APP_ROLE}_parked" RENAME TO "${APP_ROLE}"`)
    }
  })
})
