// The intake of a service's outbox rows against a real Postgres with the app's migrations: the actor CHECK (0061),
// the hash chain, the duplicate guard (0040), the scoped reader, a failed write that keeps nothing, and a write that
// hangs until a time limit ends it. The decisions themselves (statuses, scope, key list) are in leaf-audit.test.ts.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '$lib/server/db'
import { verifyAuditChain } from '$lib/server/audit-db'
import { auditSeam } from '$lib/server/members-admin/audit'
import { readAuditScoped } from '$lib/server/members-admin/audit-reader'
import { takeLeafAuditRow, type Leaf } from './leaf-audit'

const CUSTOMER = '11111111-2222-4333-8444-555555555555'
const ADMINISTRATION = 'aaaaaaaa-0000-4000-8000-000000000001'
const COMMITTEE = 'cccccccc-0000-4000-8000-000000000002'
const PERSON = 'dddddddd-0000-4000-8000-000000000003'
const EVENT = 'eeeeeeee-0000-4000-8000-000000000004'
const DAY = 24 * 60 * 60 * 1000

let rows = 0
const row = (event_type: string, payload: Record<string, unknown>, ageMs = 0) => ({
  id: `00000000-0000-4000-8000-${String(++rows).padStart(12, '0')}`,
  event_type,
  created_at: new Date(Date.now() - ageMs).toISOString(),
  payload,
})

const stored = async () =>
  await getDb()<{ user_id: string; field: string; new_value: string; correlation_id: string | null }[]>`
    SELECT user_id, field, new_value, correlation_id FROM audit_log ORDER BY id`
const consumed = async () =>
  (await getDb()<{ n: number }[]>`SELECT count(*)::int AS n FROM event_consumption WHERE consumer LIKE 'leaf-audit:%'`)[0]!.n

/** Every insert into audit_log fails with `code` until the returned function is called. */
async function failInserts(code: string): Promise<() => Promise<unknown>> {
  await getDb().unsafe(`CREATE OR REPLACE FUNCTION leaf_audit_test_fault() RETURNS trigger LANGUAGE plpgsql
    AS $$ BEGIN RAISE EXCEPTION 'test fault' USING ERRCODE = '${code}'; END $$`)
  await getDb().unsafe('CREATE TRIGGER leaf_audit_test_fault BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION leaf_audit_test_fault()')
  return () => getDb().unsafe('DROP TRIGGER IF EXISTS leaf_audit_test_fault ON audit_log')
}

const readAdministrationBody = auditSeam.readAdministrationBody
beforeEach(async () => {
  auditSeam.readAdministrationBody = async () => ADMINISTRATION
  await getDb()`TRUNCATE audit_log RESTART IDENTITY CASCADE`
  await getDb()`DELETE FROM event_consumption WHERE consumer LIKE 'leaf-audit:%'`
})
afterEach(async () => {
  auditSeam.readAdministrationBody = readAdministrationBody
  await getDb().unsafe('DROP TRIGGER IF EXISTS leaf_audit_test_fault ON audit_log')
  await getDb().unsafe('DROP FUNCTION IF EXISTS leaf_audit_test_fault()')
})

describe('takeLeafAuditRow against the database', () => {
  it.each<[Leaf, string]>([
    ['calendar', 'event.deleted'],
    ['content', 'publish.succeeded'],
    ['newsletter', 'send.succeeded'],
  ])('%s: a person is stored as the subject; no actor, "scheduler" and an address as the service', async (leaf, type) => {
    for (const actor of [PERSON, undefined, 'scheduler', 'someone@example.org']) {
      expect(await takeLeafAuditRow(leaf, CUSTOMER, row(type, { actor })), String(actor)).toBe(200)
    }
    const entries = await stored()
    expect(entries.map((e) => e.user_id)).toEqual([PERSON, `${leaf}-service`, `${leaf}-service`, `${leaf}-service`])
    expect(entries.map((e) => e.new_value.match(/:(by_[a-z]+):/)?.[1])).toEqual([undefined, 'by_unknown', 'by_schedule', 'by_unknown'])
  })

  it('keeps the chain intact, and the scoped reader finds the entry under its committee and nowhere else', async () => {
    const committee = row('event.updated', { eventDbId: EVENT, actor: PERSON, committeeIds: [COMMITTEE] })
    const failed = row('publish.failed', { postId: EVENT, error: 'refused for someone@example.org', actor: PERSON })
    expect(await takeLeafAuditRow('calendar', CUSTOMER, committee)).toBe(200)
    expect(await takeLeafAuditRow('content', CUSTOMER, failed)).toBe(200)

    expect(await verifyAuditChain()).toEqual({ ok: true })
    const mine = await readAuditScoped([COMMITTEE], { limit: 10 })
    expect(mine.map((r) => [r.field, r.userId])).toEqual([['calendar.event.update', PERSON]])
    expect((await readAuditScoped([ADMINISTRATION], { limit: 10 })).map((r) => r.field)).toEqual(['content.publish'])
    expect((await stored()).map((e) => e.correlation_id)).toEqual([committee.id, failed.id])
    expect(JSON.stringify(await stored())).not.toContain('example.org')
  })

  it('the same row twice is one entry', async () => {
    const r = row('event.created', { eventDbId: EVENT })
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(await stored()).toHaveLength(1)
    expect(await consumed()).toBe(1)
  })

  it('a row older than 6 days is one entry even after its duplicate guard is gone', async () => {
    const r = row('event.created', { eventDbId: EVENT }, 8 * DAY)
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    await getDb()`DELETE FROM event_consumption WHERE consumer LIKE 'leaf-audit:%'`
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(await stored()).toHaveLength(1)
  })

  it.each([
    ['53100', 503],
    ['23514', 422],
  ])('a write that fails with %s answers %i and leaves no consumption row; the row is written later', async (code, status) => {
    const r = row('send.succeeded', { newsletterId: 3, actor: PERSON })
    const repair = await failInserts(code)
    expect(await takeLeafAuditRow('newsletter', CUSTOMER, r)).toBe(status)
    expect(await consumed()).toBe(0)
    await repair()
    expect(await takeLeafAuditRow('newsletter', CUSTOMER, r)).toBe(200)
    expect(await stored()).toHaveLength(1)
  })

  /** How many sessions wait for a lock on audit_log of this database: pg_locks lists those of the whole server. */
  const waitingForAuditLog = async () =>
    (
      await getDb()<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_locks
         WHERE NOT granted AND relation = 'audit_log'::regclass
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
    )[0]!.n

  /** Holds a lock that every insert into audit_log waits for, until the returned function is called. */
  async function lockAuditLog(): Promise<() => Promise<unknown>> {
    let unlock!: () => void
    const held = new Promise<void>((resolve) => (unlock = resolve))
    let locked!: () => void
    const isLocked = new Promise<void>((resolve) => (locked = resolve))
    const lock = getDb().begin(async (tx) => {
      await tx`LOCK TABLE audit_log IN SHARE ROW EXCLUSIVE MODE`
      locked()
      await held
    })
    await isLocked
    return () => {
      unlock()
      return lock
    }
  }

  it('while a write waits, the next row of the customer gets 503 at once; the lock limit ends it and keeps nothing', async () => {
    const r = row('event.created', { eventDbId: EVENT })
    const unlock = await lockAuditLog()
    try {
      const first = takeLeafAuditRow('calendar', CUSTOMER, r)
      await expect
        .poll(waitingForAuditLog, { interval: 20 })
        .toBeGreaterThan(0)
      expect(await takeLeafAuditRow('content', CUSTOMER, row('publish.succeeded', { postId: EVENT }))).toBe(503)
      // the lock is still held: the write ends by itself
      expect(await first).toBe(503)
      expect(await consumed()).toBe(0)
    } finally {
      await unlock()
    }
    expect(await stored()).toHaveLength(0)
    // sent again, it is written once
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(await takeLeafAuditRow('calendar', CUSTOMER, r)).toBe(200)
    expect(await stored()).toHaveLength(1)
  }, 20_000)

  it('a write that waits for a lock goes through when the lock is released before the limit', async () => {
    const r = row('event.created', { eventDbId: EVENT })
    const unlock = await lockAuditLog()
    let write: Promise<number>
    try {
      write = takeLeafAuditRow('calendar', CUSTOMER, r)
      await expect
        .poll(waitingForAuditLog, { interval: 20 })
        .toBeGreaterThan(0)
    } finally {
      await unlock()
    }
    expect(await write).toBe(200)
    expect(await consumed()).toBe(1)
    expect(await stored()).toHaveLength(1)
  }, 20_000)

  it('the statement limit ends a write that stays in one statement and keeps nothing', async () => {
    await getDb().unsafe(`CREATE OR REPLACE FUNCTION leaf_audit_test_fault() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN PERFORM pg_sleep(8); RETURN NEW; END $$`)
    await getDb().unsafe('CREATE TRIGGER leaf_audit_test_fault BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION leaf_audit_test_fault()')
    const r = row('send.succeeded', { newsletterId: 3, actor: PERSON })
    const started = Date.now()
    expect(await takeLeafAuditRow('newsletter', CUSTOMER, r)).toBe(503)
    // ended by the limit, below the sender's 5 seconds, not by the end of the sleep
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(await consumed()).toBe(0)
    await getDb().unsafe('DROP TRIGGER leaf_audit_test_fault ON audit_log')
    expect(await takeLeafAuditRow('newsletter', CUSTOMER, r)).toBe(200)
    expect(await stored()).toHaveLength(1)
  }, 20_000)

  it('the limits end with the transaction: the pooled connections keep their own settings', async () => {
    const settings = async () =>
      (await getDb()<{ l: string; s: string }[]>`SELECT current_setting('lock_timeout') AS l, current_setting('statement_timeout') AS s`)[0]
    const before = await settings()
    expect(await takeLeafAuditRow('calendar', CUSTOMER, row('event.created', { eventDbId: EVENT }))).toBe(200)
    for (let i = 0; i < 8; i++) expect(await settings()).toEqual(before)
  })
})
