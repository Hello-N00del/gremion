// The write fence of the roster port (user management, U10a; Review Focus 6): a legacy writer takes the shared roster lock and reads the flag fresh;
// a stale cache never loses a write; the database's own freeze answers 503 and clears the cache; a cutover waits for a kernel write in flight.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { getRollout } from '../rollout'
import { addOrgUnitMember, createOrgUnit, deleteOrgUnit, getOrgUnit, listOrgUnitMembers, type AddOrgUnitMemberData, type CreateOrgUnitInput } from '../governance/org-units-db'
import { createCommittee } from './unit-writer'
import { ROSTER_LOCK_NAME, withCutoverLock } from './cutover-lock'
import { kernelRead } from './kernel-read'
import { legacy } from './testing/backfill-world'
import { startPortWorld, type PortWorld } from './testing/port-world'
import { RosterPortError, rosterWrite, rosterWriteErrorResponse } from './write-fence'

let w: PortWorld
afterEach(async () => {
  await w.close()
  await getDb()`DELETE FROM rollout_flag`
})

const member = (unit: string, sub: string, o: Partial<AddOrgUnitMemberData> = {}): AddOrgUnitMemberData => ({ orgUnitId: unit, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, ...o })
const legacyCount = async (table: string) => Number(((await getDb().unsafe(`SELECT count(*)::int AS n FROM ${table}`)) as unknown as { n: number }[])[0]!.n)
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
/** 'waiting' while the promise has not settled after `ms` */
const settled = <T>(p: Promise<T>, ms = 400) => Promise.race([p.then(() => 'done' as const, () => 'done' as const), sleep(ms).then(() => 'waiting' as const)])

describe('app mode', () => {
  beforeEach(async () => {
    w = await startPortWorld({ flag: 'app' })
  }, 120_000)

  it('takes the shared roster lock first: a write waits for an exclusive holder (a cutover flip) and goes through once it is released', async () => {
    const unit = await legacy.unit({ name: 'Finanzen' })
    const sub = randomUUID()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let acquired!: () => void
    const exclusive = new Promise<void>((r) => (acquired = r))
    const holder = getDb().begin((tx) =>
      withCutoverLock(tx, async () => {
        acquired()
        await held
      }),
    )
    await exclusive
    const write = addOrgUnitMember(member(unit, sub))
    expect(await settled(write)).toBe('waiting')
    expect(await legacyCount('org_unit_members')).toBe(0)
    release()
    await holder
    await write
    expect((await listOrgUnitMembers(unit)).map((m) => m.user_keycloak_id)).toEqual([sub])
  })

  it('a running cutover refuses the write with cutover_running (503, retryable) and writes nothing', async () => {
    const unit = await legacy.unit({ name: 'Finanzen' })
    await getDb()`INSERT INTO roster_cutover_run (state, started_by) VALUES ('running', 'test')`
    const err = await addOrgUnitMember(member(unit, randomUUID())).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RosterPortError)
    expect(err).toMatchObject({ code: 'cutover_running', status: 503, retryable: true })
    expect(rosterWriteErrorResponse(err)!.status).toBe(503)
    expect(await legacyCount('org_unit_members')).toBe(0)
  })

  it('a process whose cached flag says `app` after a flip is re-dispatched to the kernel path: the write is not lost and the frozen tables are not touched', async () => {
    const unit = await w.unit()
    const sub = w.account()
    const admin = w.account()
    expect(await getRollout('roster.source')).toBe('app') // the cache now holds `app`
    // the flip, as another process committed it: straight into the table, so THIS process's cache does not hear of it
    await getDb()`INSERT INTO rollout_flag (key, value, set_by) VALUES ('roster.source', 'kernel', 'other process')`
    expect(await getRollout('roster.source')).toBe('app')
    const row = await w.as(admin, () => addOrgUnitMember(member(unit.appUnitId, sub, { voting: true })))
    expect(row.user_keycloak_id).toBe(sub)
    expect(w.kernel.calls.map((c) => c.op)).toEqual(['ensurePerson', 'startMembership'])
    expect(await legacyCount('org_unit_members')).toBe(0)
  })

  it('a stale `app` flag is forgotten and the write starts again, so the lookups of the kernel branch still run BEFORE the lock (once) and not on a second connection while the lock is held', async () => {
    const admin = w.account()
    expect(await getRollout('roster.source')).toBe('app')
    await getDb()`INSERT INTO rollout_flag (key, value, set_by) VALUES ('roster.source', 'kernel', 'other process')`
    expect(await getRollout('roster.source')).toBe('app')
    let prepared = 0
    let lockFreeInPrepare: boolean | null = null
    const out = await w.as(admin, () =>
      rosterWrite<string, string>(undefined, {
        app: async () => 'app',
        prepare: async () => {
          prepared++
          // an exclusive try-lock from another connection succeeds only while NO shared holder exists
          lockFreeInPrepare = await getDb().begin(async (tx) => ((await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${ROSTER_LOCK_NAME}, 0)) AS ok`) as unknown as { ok: boolean }[])[0]!.ok)
          return 'looked-up'
        },
        kernel: async (_kw, p) => p,
      }),
    )
    expect(out).toBe('looked-up')
    expect(prepared).toBe(1)
    expect(lockFreeInPrepare).toBe(true)
  })

  it('a roster_frozen from the database answers 503 (retryable) and clears the cached flag', async () => {
    const unit = await legacy.unit({ name: 'Finanzen' })
    expect(await getRollout('roster.source')).toBe('app')
    const err = await rosterWrite(undefined, {
      app: async (tx) => {
        // the flip commits while this write is on its way: the trigger behind the lock sees it, whatever the writer believed
        await getDb()`INSERT INTO rollout_flag (key, value, set_by) VALUES ('roster.source', 'kernel', 'other process')`
        await tx`INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type) VALUES (${unit}, ${randomUUID()}, 'unelected')`
      },
      kernel: async () => undefined,
    }).catch((e: unknown) => e)
    expect(err).toMatchObject({ name: 'RosterPortError', code: 'roster_frozen', status: 503, retryable: true })
    expect(await legacyCount('org_unit_members')).toBe(0)
    // the cache forgot `app`: the next read asks the database
    expect(await getRollout('roster.source')).toBe('kernel')
  })
})

const anchor = (name = `Gremium ${randomUUID().slice(0, 8)}`): CreateOrgUnitInput => ({ name, description: null, parentId: null, kind: 'committee', visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false })

describe('the anchor writers (createOrgUnit, deleteOrgUnit) are behind the fence too', () => {
  beforeEach(async () => {
    w = await startPortWorld({ flag: 'app' })
  }, 120_000)

  it('app mode, with and without a transaction: the shared lock is taken (an exclusive holder is waited for) and a running cutover refuses with 503', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let acquired!: () => void
    const exclusive = new Promise<void>((r) => (acquired = r))
    const holder = getDb().begin((tx) =>
      withCutoverLock(tx, async () => {
        acquired()
        await held
      }),
    )
    await exclusive
    const bare = createOrgUnit(anchor())
    const inTx = getDb().begin((tx) => createOrgUnit(tx, anchor()))
    expect(await settled(bare)).toBe('waiting')
    expect(await settled(inTx)).toBe('waiting')
    release()
    await holder
    const [a, b] = await Promise.all([bare, inTx])
    await deleteOrgUnit(a.id)
    await getDb().begin((tx) => deleteOrgUnit(tx, b.id))
    expect(await getOrgUnit(a.id)).toBeNull()
    expect(await getOrgUnit(b.id)).toBeNull()
    // a running cutover refuses both writers, in both forms
    const keep = await createOrgUnit(anchor())
    await getDb()`INSERT INTO roster_cutover_run (state, started_by) VALUES ('running', 'test')`
    for (const attempt of [() => createOrgUnit(anchor()), () => getDb().begin((tx) => createOrgUnit(tx, anchor())), () => deleteOrgUnit(keep.id), () => getDb().begin((tx) => deleteOrgUnit(tx, keep.id))]) {
      expect(await attempt().catch((e: unknown) => e)).toMatchObject({ name: 'RosterPortError', code: 'cutover_running', status: 503 })
    }
    expect(await getOrgUnit(keep.id)).not.toBeNull()
  })

  it('kernel mode: an anchor on its own is refused (use_create_committee); the anchor of a committee that has a kernel unit is not deleted on its own (use_delete_committee)', async () => {
    await w.close()
    w = await startPortWorld()
    const admin = w.account()
    const unit = await w.as(admin, () => createCommittee(anchor()))
    const name = `Gremium ${randomUUID().slice(0, 8)}`
    expect(await createOrgUnit(anchor(name)).catch((e: unknown) => e)).toMatchObject({ code: 'use_create_committee', status: 409 })
    expect(await getDb().begin((tx) => createOrgUnit(tx, anchor(name))).catch((e: unknown) => e)).toMatchObject({ code: 'use_create_committee' })
    expect(((await getDb()`SELECT count(*)::int AS n FROM org_units WHERE name = ${name}`) as unknown as { n: number }[])[0]!.n).toBe(0)
    // a bare delete would have left `idt.org_unit` live with no anchor
    expect(await deleteOrgUnit(unit.id).catch((e: unknown) => e)).toMatchObject({ code: 'use_delete_committee', status: 409 })
    expect(await getDb().begin((tx) => deleteOrgUnit(tx, unit.id)).catch((e: unknown) => e)).toMatchObject({ code: 'use_delete_committee' })
    expect(await getOrgUnit(unit.id)).not.toBeNull()
    const k = await kernelRead(async (tx) => (await tx`SELECT state FROM idt.org_unit WHERE org_unit_id = ${unit.id}::uuid`) as unknown as { state: string }[])
    expect(k.map((r) => r.state)).toEqual(['active'])
    // no signed-in request is needed to be told no
    expect(w.kernel.calls.filter((c) => c.op === 'updateOrgUnit')).toEqual([])
  })
})

describe('kernel mode', () => {
  beforeEach(async () => {
    w = await startPortWorld()
  }, 120_000)

  it('a cutover (the exclusive lock) waits for a kernel write in flight, and the write is committed before the cutover proceeds', async () => {
    const unit = await w.unit()
    const p = await w.person()
    const admin = w.account()
    let arrived!: () => void
    const reached = new Promise<void>((r) => (arrived = r))
    let open!: () => void
    const wait = new Promise<void>((r) => (open = r))
    w.kernel.script('startMembership', { kind: 'gate', arrived, wait })
    const order: string[] = []
    const write = w.as(admin, () => addOrgUnitMember(member(unit.appUnitId, p.sub, { voting: true })))
    await reached // the request is at the kernel: the transaction holds the shared lock
    const placed = () => kernelRead(async (tx) => Number(((await tx`SELECT count(*)::int AS n FROM idt.membership WHERE org_unit_id = ${unit.unitId}`) as unknown as { n: number }[])[0]!.n))
    // what the cutover finds when it finally holds the lock: the placement, already committed (a flip would count it, a rollback would be refused for it)
    const cutover = getDb().begin((tx) => withCutoverLock(tx, async () => void order.push(`cutover sees ${await placed()} placement`)))
    expect(await settled(cutover)).toBe('waiting')
    expect(order).toEqual([])
    open()
    await Promise.all([write, cutover])
    expect(order).toEqual(['cutover sees 1 placement'])
    expect((await listOrgUnitMembers(unit.appUnitId)).map((m) => m.user_keycloak_id)).toEqual([p.sub])
  })

  it('a kernel write that arrives after the cutover has the lock waits for it, and reads the flag the cutover left (a rollback to `app` means the kernel is not asked)', async () => {
    const unit = await w.unit()
    const p = await w.person()
    let proceed!: () => void
    const held = new Promise<void>((r) => (proceed = r))
    let acquired!: () => void
    const has = new Promise<void>((r) => (acquired = r))
    const rollback = getDb().begin((tx) =>
      withCutoverLock(tx, async () => {
        acquired()
        await held
        await tx`DELETE FROM rollout_flag WHERE key = 'roster.source'` // the rollback: the flag is `app` again
      }),
    )
    await has
    const write = w.as(w.account(), () => addOrgUnitMember(member(unit.appUnitId, p.sub, { voting: true })))
    expect(await settled(write)).toBe('waiting')
    expect(w.kernel.calls).toEqual([])
    proceed()
    await rollback
    // the fresh read behind the lock says `app`: the legacy SQL runs - the unit is not in the legacy tables, so the write is refused by the database's own key,
    // never sent to the kernel
    const err = await write.catch((e: unknown) => e)
    expect(err).toMatchObject({ code: '23503' }) // the legacy insert ran (foreign key of org_unit_members): the app path
    expect(w.kernel.calls).toEqual([])
  })
})
