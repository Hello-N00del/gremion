// U3 (Review Focus 6, roster write fence) against the real app schema: once a customer's roster has
// moved to the kernel model (rollout_flag roster.source = 'kernel') the database itself refuses a write
// to the legacy roster tables, from any connection, whatever the process cache believes. Plus the
// advisory lock the roster writers and the cutover share.
//
// Runs under `pnpm test:integration` (DATABASE_URL, a throwaway test server, all migrations applied).
// The suite leaves no flag row behind: a leaked `kernel` would freeze every other suite's fixtures.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { updateOrgUnit } from '../governance/org-units-db'
import { getRollout, getRolloutFresh, resetRolloutCacheForTest, setRollout } from '../rollout'
import { assertNoCutoverRunning, isRosterFrozenError, ROSTER_LOCK_NAME, RosterLockError, setRosterWriter, withCutoverLock, withRosterWriteLock } from './cutover-lock'

const ids = { parent: randomUUID(), unit: randomUUID(), unit2: randomUUID(), role: randomUUID(), assignment: randomUUID(), history: randomUUID(), member: randomUUID() }

/** Carried by every unit this suite creates: the shared integration database holds other suites' rows, which are never touched. */
const MARK = 'u3-freeze-test'

async function clean() {
  const sql = getDb()
  await sql`DELETE FROM rollout_flag`
  await sql`DELETE FROM roster_cutover_run`
  // this suite's units, children first (the parent link is RESTRICT); their members, roles, assignments,
  // history and notifications go with them by cascade
  await sql`DELETE FROM org_units WHERE description = ${MARK} AND parent_id IS NOT NULL`
  await sql`DELETE FROM org_units WHERE description = ${MARK}`
  resetRolloutCacheForTest()
}

/** The legacy rows in app mode (the freeze is inert): a parent unit, one unit under it, one role, one assignment, one history row, one member. */
async function seedLegacy() {
  const sql = getDb()
  await sql`INSERT INTO org_units (id, name, kind, description) VALUES (${ids.parent}, 'Freeze parent', 'group', ${MARK})`
  await sql`INSERT INTO org_units (id, name, kind, description, parent_id) VALUES (${ids.unit}, 'Freeze unit', 'committee', ${MARK}, ${ids.parent})`
  await sql`INSERT INTO committee_roles (id, org_unit_id, name) VALUES (${ids.role}, ${ids.unit}, 'Chair')`
  await sql`INSERT INTO role_assignments (id, role_id, user_keycloak_id, start_date, end_date, assigned_by_keycloak_id)
            VALUES (${ids.assignment}, ${ids.role}, 'u-1', current_date, current_date + 30, 'u-0')`
  await sql`INSERT INTO role_assignment_history (id, role_id, user_keycloak_id, start_date, end_date, ended_reason)
            VALUES (${ids.history}, ${ids.role}, 'u-2', current_date - 30, current_date - 1, 'expired')`
  await sql`INSERT INTO org_unit_members (id, org_unit_id, user_keycloak_id) VALUES (${ids.member}, ${ids.unit}, 'u-3')`
}

/** The six statements that write the roster, one per table and kind. Each is its own statement so one refusal does not hide the next. */
const WRITES: Record<string, (sql: ReturnType<typeof getDb>) => Promise<unknown>> = {
  'org_unit_members INSERT': (s) => s`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id) VALUES (${ids.unit}, ${'u-' + randomUUID()})`,
  'org_unit_members UPDATE': (s) => s`UPDATE org_unit_members SET voting = false WHERE id = ${ids.member}`,
  'org_unit_members DELETE': (s) => s`DELETE FROM org_unit_members WHERE id = ${ids.member}`,
  'committee_roles INSERT': (s) => s`INSERT INTO committee_roles (org_unit_id, name) VALUES (${ids.unit}, 'Deputy')`,
  'committee_roles UPDATE': (s) => s`UPDATE committee_roles SET name = 'Chair2' WHERE id = ${ids.role}`,
  'committee_roles DELETE': (s) => s`DELETE FROM committee_roles WHERE id = ${ids.role}`,
  'role_assignments INSERT': (s) => s`INSERT INTO role_assignments (role_id, user_keycloak_id, start_date, end_date, assigned_by_keycloak_id) VALUES (${ids.role}, 'u-9', current_date, current_date + 1, 'u-0')`,
  'role_assignments UPDATE': (s) => s`UPDATE role_assignments SET status = 'grace' WHERE id = ${ids.assignment}`,
  'role_assignments DELETE': (s) => s`DELETE FROM role_assignments WHERE id = ${ids.assignment}`,
  'role_assignment_history INSERT': (s) => s`INSERT INTO role_assignment_history (role_id, user_keycloak_id, start_date, end_date, ended_reason) VALUES (${ids.role}, 'u-8', current_date - 5, current_date - 4, 'removed')`,
  'role_assignment_history UPDATE': (s) => s`UPDATE role_assignment_history SET user_keycloak_id = NULL WHERE id = ${ids.history}`,
  'role_assignment_history DELETE': (s) => s`DELETE FROM role_assignment_history WHERE id = ${ids.history}`,
  'org_units INSERT': (s) => s`INSERT INTO org_units (name, kind, description) VALUES ('Another', 'group', ${MARK})`,
  'org_units UPDATE name': (s) => s`UPDATE org_units SET name = 'Renamed' WHERE id = ${ids.unit}`,
  'org_units UPDATE parent_id': (s) => s`UPDATE org_units SET parent_id = NULL WHERE id = ${ids.unit}`,
  'org_units UPDATE kind': (s) => s`UPDATE org_units SET kind = 'group' WHERE id = ${ids.unit}`,
}

async function expectFrozen(label: string, run: () => Promise<unknown>) {
  let err: unknown
  try {
    await run()
  } catch (e) {
    err = e
  }
  expect(err, `${label} must raise roster_frozen`).toBeDefined()
  expect(isRosterFrozenError(err), `${label}: ${(err as Error)?.message}`).toBe(true)
}

beforeEach(async () => {
  await clean()
  await seedLegacy()
})
afterEach(clean)

describe('legacy roster freeze (migration 0068)', () => {
  it('while the flag is app (the default) every roster write succeeds', async () => {
    const sql = getDb()
    for (const [label, write] of Object.entries(WRITES)) {
      // each write is independent of the others' effects; re-seed what a DELETE removed
      await write(sql).catch((e) => {
        throw new Error(`${label} should pass in app mode: ${(e as Error).message}`)
      })
      await clean()
      await seedLegacy()
    }
    expect(Object.keys(WRITES).length).toBeGreaterThanOrEqual(16) // every write above ran and passed
  })

  it('an org_units update of a column that is not a mirror column passes even after the flip', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    await sql`UPDATE org_units SET child_term = 'x', visibility = 'committee_only' WHERE id = ${ids.unit}`
    const [row] = await sql`SELECT child_term FROM org_units WHERE id = ${ids.unit}`
    expect(row!.child_term).toBe('x')
  })

  it('updateOrgUnit (which always lists name in its SET) passes after the flip while no mirror column changes, and raises when name does', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    const updated = await updateOrgUnit(ids.unit, { childTerm: 'y', description: MARK, visibility: 'committee_only' })
    expect(updated?.child_term).toBe('y')
    await sql`UPDATE org_units SET name = name, parent_id = parent_id, kind = kind WHERE id = ${ids.unit}`
    await expectFrozen('updateOrgUnit with a new name', () => updateOrgUnit(ids.unit, { name: 'Another name' }))
    const [u] = await sql`SELECT name FROM org_units WHERE id = ${ids.unit}`
    expect(u!.name).toBe('Freeze unit')
  })

  it('after the flip to kernel the same statements raise roster_frozen', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    for (const [label, write] of Object.entries(WRITES)) await expectFrozen(label, () => write(sql))
    // and nothing was lost silently: every row is still as it was
    const [m] = await sql`SELECT voting FROM org_unit_members WHERE id = ${ids.member}`
    expect(m!.voting).toBe(true)
    const [u] = await sql`SELECT name, kind FROM org_units WHERE id = ${ids.unit}`
    expect(u).toEqual({ name: 'Freeze unit', kind: 'committee' })
    expect((await sql`SELECT parent_id FROM org_units WHERE id = ${ids.unit}`)[0]!.parent_id).toBe(ids.parent)
  })

  it('refuses from a connection whose process cache still says app (the stale-cache write)', async () => {
    expect(await getRollout('roster.source')).toBe('app') // fills the cache
    // another process flips the flag: this one's cache does not know
    await getDb()`INSERT INTO rollout_flag (key, value, set_by) VALUES ('roster.source', 'kernel', 'other-process')`
    expect(await getRollout('roster.source')).toBe('app') // still stale
    await expectFrozen('stale write', () => WRITES['org_unit_members INSERT']!(getDb()))
  })

  it('passes the erasure writer on the four tables, refuses it on an org_units insert', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    await sql.begin(async (tx) => {
      await setRosterWriter(tx, 'erasure')
      await tx`UPDATE org_unit_members SET user_keycloak_id = 'erased' WHERE id = ${ids.member}`
      await tx`UPDATE role_assignment_history SET user_keycloak_id = NULL WHERE id = ${ids.history}`
    })
    const [m] = await sql`SELECT user_keycloak_id FROM org_unit_members WHERE id = ${ids.member}`
    expect(m!.user_keycloak_id).toBe('erased')
    await expectFrozen('erasure on org_units INSERT', () =>
      sql.begin(async (tx) => {
        await setRosterWriter(tx, 'erasure')
        await tx`INSERT INTO org_units (name, kind, description) VALUES ('Stale', 'committee', ${MARK})`
      }),
    )
  })

  it("the structure writer passes the org_units INSERT, the mirror columns and the DELETE that cascades; without it the DELETE raises", async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    await sql.begin(async (tx) => {
      await setRosterWriter(tx, 'structure')
      await tx`INSERT INTO org_units (id, name, kind, description) VALUES (${ids.unit2}, 'Second', 'group', ${MARK})`
      await tx`UPDATE org_units SET name = 'Second renamed', parent_id = ${ids.unit}, kind = 'committee' WHERE id = ${ids.unit2}`
    })
    const [u2] = await sql`SELECT name, parent_id FROM org_units WHERE id = ${ids.unit2}`
    expect(u2).toEqual({ name: 'Second renamed', parent_id: ids.unit })
    // the unit with members, a role and an assignment: its delete cascades onto the four tables
    await expectFrozen('DELETE with cascade, no writer', () => sql`DELETE FROM org_units WHERE id = ${ids.unit}`)
    await expectFrozen('DELETE of an empty unit, no writer', () => sql`DELETE FROM org_units WHERE id = ${ids.unit2}`)
    await sql.begin(async (tx) => {
      await setRosterWriter(tx, 'structure')
      await tx`DELETE FROM org_units WHERE id = ${ids.unit2}`
      await tx`DELETE FROM org_units WHERE id = ${ids.unit}`
    })
    const left = await sql`SELECT (SELECT count(*) FROM org_unit_members WHERE org_unit_id = ${ids.unit})::int AS m, (SELECT count(*) FROM committee_roles WHERE org_unit_id = ${ids.unit})::int AS r, (SELECT count(*) FROM role_assignments WHERE id = ${ids.assignment})::int AS a`
    expect(left[0]).toEqual({ m: 0, r: 0, a: 0 })
  })

  it('the structure writer does not pass a direct write to the four roster tables, a direct DELETE included (only the cascade from org_units passes)', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    for (const label of [
      'org_unit_members INSERT',
      'org_unit_members UPDATE',
      'org_unit_members DELETE',
      'committee_roles INSERT',
      'committee_roles DELETE',
      'role_assignments UPDATE',
      'role_assignments DELETE',
      'role_assignment_history INSERT',
      'role_assignment_history DELETE',
    ]) {
      await expectFrozen(`${label} as structure`, () =>
        sql.begin(async (tx) => {
          await setRosterWriter(tx, 'structure')
          await WRITES[label]!(tx as never)
        }),
      )
    }
    expect(await sql`SELECT count(*)::int AS n FROM org_unit_members WHERE org_unit_id = ${ids.unit}`).toEqual([{ n: 1 }]) // nothing got through
  })

  it('the rollback writer passes every write', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    for (const [label, write] of Object.entries(WRITES)) {
      // the write passes the fence (otherwise roster_frozen would surface here instead of 'undo'); the throw undoes it
      await expect(
        sql.begin(async (tx) => {
          await setRosterWriter(tx, 'rollback')
          await write(tx as never)
          throw new Error('undo')
        }),
        label,
      ).rejects.toThrow(/^undo$/)
    }
  })

  it('the writer setting is transaction-local: it does not leak to the next statement', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    await sql.begin(async (tx) => {
      await setRosterWriter(tx, 'erasure')
    })
    await expectFrozen('write after the erasure transaction', () => WRITES['org_unit_members UPDATE']!(sql))
    expect((await sql`SELECT current_setting('gremion.roster_writer', true) AS w`)[0]!.w ?? '').toBe('')
  })

  it('setRosterWriter refuses a value the trigger does not know', async () => {
    await expect(getDb().begin((tx) => setRosterWriter(tx, 'anything' as never))).rejects.toThrow(/roster writer/)
  })

  it('flipping back to app thaws the tables', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    await expectFrozen('frozen', () => WRITES['org_unit_members UPDATE']!(getDb()))
    await setRollout('roster.source', 'app', 'test')
    await WRITES['org_unit_members UPDATE']!(getDb())
    expect((await getDb()`SELECT voting FROM org_unit_members WHERE id = ${ids.member}`)[0]!.voting).toBe(false)
  })
})

describe('scheduled_notifications.tenure_id (staged column)', () => {
  it('has the nullable tenure_id column and takes a row that carries both ids', async () => {
    const sql = getDb()
    await sql`INSERT INTO scheduled_notifications (type, role_assignment_id, tenure_id, recipient_keycloak_id, scheduled_for)
              VALUES ('term_reminder', ${ids.assignment}, ${randomUUID()}, 'u-1', now())`
    const [row] = await sql`SELECT tenure_id FROM scheduled_notifications WHERE role_assignment_id = ${ids.assignment}`
    expect(row!.tenure_id).not.toBeNull()
  })

  it('refuses a row with only tenure_id: role_assignment_id stays NOT NULL until the contract release (kernel-mode notification scheduling is not offered)', async () => {
    const err = await getDb()`INSERT INTO scheduled_notifications (type, tenure_id, recipient_keycloak_id, scheduled_for)
                              VALUES ('term_reminder', ${randomUUID()}, 'u-1', now())`.then(
      () => null,
      (e: { code?: string }) => e,
    )
    expect(err?.code).toBe('23502')
  })
})

describe('the roster lock (withRosterWriteLock / withCutoverLock)', () => {
  it('hands the writer the flag as the database holds it now, not the cached one', async () => {
    expect(await getRollout('roster.source')).toBe('app')
    await getDb()`INSERT INTO rollout_flag (key, value) VALUES ('roster.source', 'kernel')`
    expect(await getRollout('roster.source')).toBe('app')
    const seen = await getDb().begin((tx) => withRosterWriteLock(tx, async (source) => source))
    expect(seen).toBe('kernel')
  })

  it('a writer that waited for a flip sees it: the flip holds the exclusive lock, the writer reads after it commits', async () => {
    const sql = getDb()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let locked!: () => void
    const lockTaken = new Promise<void>((r) => (locked = r))
    const flipper = sql.begin((tx) =>
      withCutoverLock(tx, async () => {
        await setRollout('roster.source', 'kernel', 'cutover', tx)
        locked()
        await held
      }),
    )
    await lockTaken
    const writer = sql.begin((tx) => withRosterWriteLock(tx, async (source) => source))
    // the writer is parked behind the exclusive lock
    const early = await Promise.race([writer.then(() => 'done'), new Promise((r) => setTimeout(() => r('waiting'), 300))])
    expect(early).toBe('waiting')
    release()
    await flipper
    expect(await writer).toBe('kernel')
  })

  it('shared writers do not block each other', async () => {
    const sql = getDb()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let locked!: () => void
    const first = new Promise<void>((r) => (locked = r))
    const a = sql.begin((tx) => withRosterWriteLock(tx, async () => (locked(), held)))
    await first
    const b = await sql.begin((tx) => withRosterWriteLock(tx, async (s) => s))
    expect(b).toBe('app')
    release()
    await a
  })

  it('the exclusive lock waits for an open writer', async () => {
    const sql = getDb()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let locked!: () => void
    const first = new Promise<void>((r) => (locked = r))
    const writer = sql.begin((tx) => withRosterWriteLock(tx, async () => (locked(), held)))
    await first
    const flip = sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout = '300ms'`
      return withCutoverLock(tx, async () => 'flipped')
    })
    await expect(flip).rejects.toMatchObject({ code: '55P03' })
    release()
    await writer
  })

  it('the exclusive lock also waits for an open legacy write that never took the lock itself (a stale process, an older colour)', async () => {
    const sql = getDb()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let locked!: () => void
    const first = new Promise<void>((r) => (locked = r))
    // a bare write: no withRosterWriteLock, only the database trigger stands between it and the flip
    const writer = sql.begin(async (tx) => {
      await WRITES['org_unit_members DELETE']!(tx as never)
      locked()
      await held
    })
    await first
    try {
      const flip = sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '300ms'`
        return withCutoverLock(tx, async () => 'flipped')
      })
      await expect(flip).rejects.toMatchObject({ code: '55P03' })
    } finally {
      release() // a failed assertion must not leave the writer's transaction open for the cleanup to wait on
    }
    await writer
    expect(await sql`SELECT count(*)::int AS n FROM org_unit_members WHERE id = ${ids.member}`).toEqual([{ n: 0 }])
  })

  it('a bare legacy write that starts while the flip holds the lock waits, then raises roster_frozen: it is never lost', async () => {
    const sql = getDb()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let locked!: () => void
    const lockTaken = new Promise<void>((r) => (locked = r))
    const flipper = sql.begin((tx) =>
      withCutoverLock(tx, async () => {
        await setRollout('roster.source', 'kernel', 'cutover', tx)
        locked()
        await held
      }),
    )
    await lockTaken
    const write = WRITES['org_unit_members DELETE']!(sql).then(
      () => null,
      (e: unknown) => e,
    )
    try {
      expect(await Promise.race([write.then(() => 'done'), new Promise((r) => setTimeout(() => r('waiting'), 300))])).toBe('waiting')
    } finally {
      release()
    }
    await flipper
    const err = await write
    expect(isRosterFrozenError(err), String((err as Error)?.message)).toBe(true)
    expect(await sql`SELECT count(*)::int AS n FROM org_unit_members WHERE id = ${ids.member}`).toEqual([{ n: 1 }])
  })

  it('the cutover session itself, holding the exclusive lock, can still write as the rollback writer', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const sql = getDb()
    await sql.begin((tx) =>
      withCutoverLock(tx, async () => {
        await setRosterWriter(tx, 'rollback')
        await tx`UPDATE org_unit_members SET voting = false WHERE id = ${ids.member}`
      }),
    )
    expect((await sql`SELECT voting FROM org_unit_members WHERE id = ${ids.member}`)[0]!.voting).toBe(false)
  })

  it('the freeze function and the app lock use the same advisory key', () => {
    const migration = readFileSync(new URL('../../../../migrations/0068_rollout_and_shadow.sql', import.meta.url), 'utf8')
    expect(migration).toContain(`pg_advisory_xact_lock_shared(hashtextextended('${ROSTER_LOCK_NAME}', 0))`)
  })

  it('getRolloutFresh on a transaction reads its own uncommitted flag', async () => {
    const seen = await getDb().begin(async (tx) => {
      await setRollout('roster.source', 'kernel', 'tx-test', tx)
      return getRolloutFresh('roster.source', tx)
    })
    expect(seen).toBe('kernel')
  })
})

describe('assertNoCutoverRunning', () => {
  it('passes with no run, a finished run and a rolled-back run', async () => {
    const sql = getDb()
    await expect(assertNoCutoverRunning(sql)).resolves.toBeUndefined()
    await sql`INSERT INTO roster_cutover_run (state, finished_at) VALUES ('flipped', now()), ('rolled_back', now()), ('blocked', now())`
    await expect(assertNoCutoverRunning(sql)).resolves.toBeUndefined()
  })

  it('throws cutover_running while a run is in progress', async () => {
    const sql = getDb()
    await sql`INSERT INTO roster_cutover_run (state) VALUES ('running')`
    const err = await assertNoCutoverRunning(sql).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(RosterLockError)
    expect((err as RosterLockError).code).toBe('cutover_running')
  })

  it('does not let a run that died long ago block the writers for ever', async () => {
    const sql = getDb()
    await sql`INSERT INTO roster_cutover_run (state, started_at) VALUES ('running', now() - interval '3 hours')`
    await expect(assertNoCutoverRunning(sql)).resolves.toBeUndefined()
  })

  it('withRosterWriteLock refuses in app mode while a run is in progress, and does not refuse in kernel mode', async () => {
    const sql = getDb()
    await sql`INSERT INTO roster_cutover_run (state) VALUES ('running')`
    await expect(sql.begin((tx) => withRosterWriteLock(tx, async () => 'wrote'))).rejects.toBeInstanceOf(RosterLockError)
    await sql`INSERT INTO rollout_flag (key, value) VALUES ('roster.source', 'kernel')`
    expect(await sql.begin((tx) => withRosterWriteLock(tx, async (source) => source))).toBe('kernel')
  })
})

describe('isRosterFrozenError', () => {
  it('recognises the database error and nothing else', () => {
    expect(isRosterFrozenError({ code: '55000', message: 'roster_frozen' })).toBe(true)
    expect(isRosterFrozenError({ code: '55000', message: 'something else' })).toBe(false)
    expect(isRosterFrozenError({ code: '23505', message: 'roster_frozen' })).toBe(false)
    expect(isRosterFrozenError(new Error('roster_frozen'))).toBe(false)
    expect(isRosterFrozenError(null)).toBe(false)
  })
})
