// The roster cutover (user management, U7; Review Focus 6: the roster write fence). Real database, real triggers; Keycloak is a stand-in.
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '../db'
import { KcAdminError } from '../keycloak-admin'
import { getRollout, getRolloutFresh, resetRolloutCacheForTest, setRollout } from '../rollout'
import { isRosterFrozenError, withCutoverLock, withRosterWriteLock } from './cutover-lock'
import { cutoverStatus, flipCutover, previewCutover, rollbackCutover, runCutover, snapshotDiff, snapshotIn, type CutoverDeps, type CutoverOutcome } from './cutover'
import { kernelWrite, systemWriter } from './system-writer'
import { accounts, fakeKc, legacy, realmKc, resetRosterWorld, sub } from './testing/backfill-world'
import { inKernel } from './testing/idt-fixture'

const ACTOR = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
let customerId: string
beforeEach(async () => {
  customerId = (await resetRosterWorld()).customerId
}, 120_000)

/** A small customer with two council admins (the flip needs one, a rollback test needs a second to demote). */
async function seedCustomer() {
  const p = { admin: sub(), admin2: sub(), member: sub(), holder: sub() }
  const council = await legacy.unit({ name: 'Council', kind: 'council' })
  const committee = await legacy.unit({ name: 'Committee', parent: council, kind: 'committee' })
  await legacy.member({ unit: committee, sub: p.member, type: 'elected', voting: true })
  await legacy.member({ unit: committee, sub: p.holder, type: 'elected', voting: true })
  const seat = await legacy.seat({ unit: committee, name: 'Chair', method: 'helios', elected: true })
  await legacy.assignment({ seat, sub: p.holder, start: 'current_date - 30', end: 'current_date + 300' })
  return { p, council, committee, seat }
}
type Customer = Awaited<ReturnType<typeof seedCustomer>>

function depsFor(c: Customer, o: { admins?: string[] } = {}): CutoverDeps {
  const known = Object.values(c.p)
  return {
    kc: fakeKc({ users: accounts(...known), roles: { 'council-admin': o.admins ?? [c.p.admin, c.p.admin2] } }),
    actorId: ACTOR,
    projectionKc: realmKc().kc,
  }
}

const flag = async () => getRolloutFresh('roster.source', getDb() as never)
const runs = async () => (await getDb()`SELECT id::text AS id, state FROM roster_cutover_run ORDER BY started_at, id`) as unknown as { id: string; state: string }[]
const audits = async (field: string) => (await getDb()`SELECT user_id, old_value, new_value FROM audit_log WHERE field = ${field} ORDER BY id DESC`) as unknown as { user_id: string; old_value: string | null; new_value: string }[]
const idtCount = async (t: string) => Number((await inKernel(getDb(), customerId, (tx) => tx.unsafe(`SELECT count(*)::int AS n FROM idt.${t}`)) as unknown as { n: number }[])[0]!.n)

const adminBody = async () => ((await inKernel(getDb(), customerId, (tx) => tx`SELECT body_id::text AS id FROM idt.body WHERE kind_key = 'verwaltung'`)) as unknown as { id: string }[])[0]!.id

async function legacyWriteRejected(c: Customer): Promise<boolean> {
  try {
    await legacy.member({ unit: c.committee, sub: sub() })
    return false
  } catch (err) {
    return isRosterFrozenError(err)
  }
}

describe('flip', () => {
  it('writes the backfill, checks it, takes the post-flip snapshot and sets the flag, in one transaction; audited with the administration body, the run and the result', async () => {
    const c = await seedCustomer()
    const out = await flipCutover(depsFor(c))
    expect(out).toMatchObject({ action: 'flip', result: 'ok' })
    expect(out.report?.state).toBe('verified')
    expect(await flag()).toBe('kernel')
    const [run] = await runs()
    expect(run).toMatchObject({ id: out.runId, state: 'flipped' })
    const snap = (await getDb()`SELECT counts FROM roster_cutover_run WHERE id = ${out.runId}`) as unknown as { counts: { snapshot: Record<string, { count: number; hash: string }> } }[]
    expect(Object.keys(snap[0]!.counts.snapshot).sort()).toEqual(['authz_grant', 'body', 'membership', 'org_unit', 'person', 'role', 'roster_change', 'seat', 'tenure'])
    expect(snap[0]!.counts.snapshot.membership!.hash).toMatch(/^[0-9a-f]{32}$/)
    const [a] = await audits('roster.cutover.flip')
    expect(a).toMatchObject({ user_id: ACTOR, old_value: 'app' })
    expect(a!.new_value).toBe(`${out.report!.administrationBodyId}:${out.runId}:ok`)
    expect(a!.new_value).not.toContain('@')
    // the realm roles of the admins follow their grants
    expect(out.projection).toMatchObject({ projected: 2, failed: 0 })
  })

  it('after the flip a legacy write is refused (roster_frozen) even by a process whose flag cache still says app', async () => {
    const c = await seedCustomer()
    resetRolloutCacheForTest()
    expect(await getRollout('roster.source')).toBe('app') // the cache of this process now says app
    await flipCutover(depsFor(c))
    expect(await legacyWriteRejected(c)).toBe(true) // the database is the fence: it reads the flag uncached
  })

  it('refuses a second flip (already_flipped)', async () => {
    const c = await seedCustomer()
    await flipCutover(depsFor(c))
    expect(await flipCutover(depsFor(c))).toMatchObject({ result: 'refused:already_flipped', code: 'already_flipped' })
  })

  it('a run, a recall, a run, a successor from the very day of the archive and then the flip: the closed holder follows the day shift and the flip goes through', async () => {
    const c = await seedCustomer()
    const successor = sub()
    const deps = { ...depsFor(c), kc: fakeKc({ users: accounts(...Object.values(c.p), successor), roles: { 'council-admin': [c.p.admin, c.p.admin2] } }) }
    expect(await runCutover(deps)).toMatchObject({ action: 'run', result: 'ok' })
    await getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${c.p.holder}`
    await legacy.history({ seat: c.seat, sub: c.p.holder, start: 'current_date - 30', end: 'current_date + 300', reason: 'recalled', createdAt: 'now()' })
    expect(await runCutover(deps)).toMatchObject({ action: 'run', result: 'ok' }) // the recalled holder is closed (ends today)
    await legacy.assignment({ seat: c.seat, sub: successor, start: 'current_date', end: 'current_date + 300' })
    const out = await flipCutover(deps)
    expect(out).toMatchObject({ action: 'flip', result: 'ok' })
    expect(out.report?.quarantined).toEqual([])
    expect(await flag()).toBe('kernel')
  })

  it('a run, a recall, a run, then the recalled holder is erased and a successor starts on the end day: the run and the flip go through, the closed row belongs to the shared placeholder', async () => {
    const c = await seedCustomer()
    const successor = sub()
    const depsWith = (...known: string[]): CutoverDeps => ({ ...depsFor(c), kc: fakeKc({ users: accounts(...known), roles: { 'council-admin': [c.p.admin, c.p.admin2] } }) })
    const all = depsWith(...Object.values(c.p), successor)
    expect(await runCutover(all)).toMatchObject({ action: 'run', result: 'ok' })
    await getDb()`DELETE FROM role_assignments WHERE user_keycloak_id = ${c.p.holder}`
    await legacy.history({ seat: c.seat, sub: c.p.holder, start: 'current_date - 30', end: 'current_date + 300', reason: 'recalled', createdAt: 'now()' })
    expect(await runCutover(all)).toMatchObject({ action: 'run', result: 'ok' }) // the holder is closed: the row ends today
    // the erasure of the legacy roster: the history row loses its subject, the member row goes, the account is deleted
    await getDb()`UPDATE role_assignment_history SET user_keycloak_id = NULL WHERE user_keycloak_id = ${c.p.holder}`
    await getDb()`DELETE FROM org_unit_members WHERE user_keycloak_id = ${c.p.holder}`
    await legacy.assignment({ seat: c.seat, sub: successor, start: 'current_date', end: 'current_date + 300' })
    const after = depsWith(c.p.admin, c.p.admin2, c.p.member, successor)
    const again = await runCutover(after)
    expect(again.report?.quarantined).toEqual([])
    expect(again).toMatchObject({ action: 'run', result: 'ok' })
    expect(await flipCutover(after)).toMatchObject({ action: 'flip', result: 'ok' })
    expect(await flag()).toBe('kernel')
    const t = (await inKernel(getDb(), customerId, (tx) => tx`
      SELECT p.pseudonym = 'p_erased_placeholder' AS placeholder, p.idp_subject AS sub, t.ended_on IS NULL AS open, t.warning_codes AS codes FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id ORDER BY t.starts_on`)) as unknown as { placeholder: boolean; sub: string | null; open: boolean; codes: string[] }[]
    expect([...t]).toEqual([{ placeholder: true, sub: null, open: false, codes: [] }, { placeholder: false, sub: successor, open: true, codes: [] }])
  })

  it('refuses while no council admin exists (no_council_admin): nothing is kept, the flag is untouched', async () => {
    const c = await seedCustomer()
    const out = await flipCutover(depsFor(c, { admins: [] }))
    expect(out).toMatchObject({ result: 'refused:no_council_admin', code: 'no_council_admin' })
    expect(await flag()).toBe('app')
    expect(await idtCount('person')).toBe(0) // the whole transaction went
    expect((await runs()).map((r) => r.state)).toEqual(['blocked'])
    expect((await audits('roster.cutover.flip'))[0]!.new_value).toBe(`00000000-0000-0000-0000-000000000000:${out.runId}:refused:no_council_admin`)
  })

  it('refuses while the only council admin is an account that is disabled (no_council_admin); with a second, enabled one it flips and leaves the disabled account alone in Keycloak', async () => {
    const c = await seedCustomer()
    const realm = realmKc({ [c.p.admin]: ['council-admin'], [c.p.admin2]: ['council-admin'] })
    const depsWith = (councilAdmins: string[]): CutoverDeps => ({
      kc: fakeKc({ users: Object.values(c.p).map((id) => ({ id, enabled: id !== c.p.admin })), roles: { 'council-admin': councilAdmins } }),
      actorId: ACTOR,
      projectionKc: realm.kc,
    })
    expect(await flipCutover(depsWith([c.p.admin]))).toMatchObject({ result: 'refused:no_council_admin' })
    expect(await flag()).toBe('app')
    expect(await flipCutover(depsWith([c.p.admin, c.p.admin2]))).toMatchObject({ result: 'ok', projection: { projected: 1, failed: 0 } })
    expect(realm.held.get(c.p.admin)!.has('council-admin')).toBe(true)
    expect(realm.log.logouts).toEqual([])
  })

  it('refuses a customer whose catalogue is not synced (catalogue_not_synced) before writing anything', async () => {
    const c = await seedCustomer()
    await inKernel(getDb(), customerId, (tx) => tx`UPDATE idt.role SET state = 'retired' WHERE role_key = 'helper'`)
    const out = await flipCutover(depsFor(c))
    expect(out).toMatchObject({ result: 'refused:catalogue_not_synced' })
    expect(await flag()).toBe('app')
    expect(await idtCount('person')).toBe(0)
  })

  it('a backfill that is blocked (a row the database refuses) does not flip: the whole transaction is rolled back', async () => {
    const c = await seedCustomer()
    await legacy.assignment({ seat: c.seat, sub: c.p.member, start: 'current_date - 10', end: 'current_date + 100' }) // a second live holder of one office
    const out = await flipCutover(depsFor(c))
    expect(out.result).toBe('blocked')
    expect(out.report?.quarantined).toHaveLength(1)
    expect(await flag()).toBe('app')
    expect(await idtCount('org_unit')).toBe(0)
    expect((await runs()).map((r) => r.state)).toEqual(['blocked'])
  })
})

describe('an admin role that changes in Keycloak between the run and the flip', () => {
  /** A customer whose holders can be changed between two calls. */
  function changing(c: Customer) {
    const roles: Record<string, string[]> = { 'council-admin': [c.p.admin, c.p.admin2] }
    return { roles, deps: { kc: fakeKc({ users: accounts(...Object.values(c.p)), roles }), actorId: ACTOR, projectionKc: realmKc().kc } satisfies CutoverDeps }
  }

  const changes: [string, (roles: Record<string, string[]>, c: Customer) => void][] = [
    ['a holder removed', (roles, c) => (roles['council-admin'] = [c.p.admin])],
    ['a holder added', (roles, c) => (roles['it-admin'] = [c.p.member])],
    ['a holder moved to another role', (roles, c) => Object.assign(roles, { 'council-admin': [c.p.admin], vorstand: [c.p.admin2] })],
  ]
  for (const [name, change] of changes) {
    it(`${name}: the flip is refused (admin_roles_changed) and writes nothing; after a new run it goes through`, async () => {
      const c = await seedCustomer()
      const { roles, deps } = changing(c)
      expect((await runCutover(deps)).result).toBe('ok')
      change(roles, c)
      const grants = await idtCount('authz_grant')
      const out = await flipCutover(deps)
      expect(out).toMatchObject({ result: 'refused:admin_roles_changed', code: 'admin_roles_changed' })
      expect(await flag()).toBe('app')
      expect(await idtCount('authz_grant')).toBe(grants)
      expect((await audits('roster.cutover.flip'))[0]!.new_value).toContain(':refused:admin_roles_changed')
      expect((await runCutover(deps)).result).toBe('ok')
      expect((await flipCutover(deps)).result).toBe('ok')
    })
  }

  it('the same holders in another order are no change', async () => {
    const c = await seedCustomer()
    const { roles, deps } = changing(c)
    expect((await runCutover(deps)).result).toBe('ok')
    roles['council-admin'] = [c.p.admin2, c.p.admin]
    expect((await flipCutover(deps)).result).toBe('ok')
  })

  it('an admin role the projection takes away after a flip is audited (ids and role names only)', async () => {
    const c = await seedCustomer()
    // the account carries a role in the realm that the holder lists of the flip do not name
    const realm = realmKc({ [c.p.admin]: ['council-admin', 'it-admin'] })
    const out = await flipCutover({ ...depsFor(c), projectionKc: realm.kc })
    expect(out.result).toBe('ok')
    const [person] = (await inKernel(getDb(), customerId, (tx) => tx`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = ${c.p.admin}`)) as unknown as { id: string }[]
    expect((await audits('admin.revoke')).map((a) => a.new_value)).toContain(`${out.report!.administrationBodyId}:${person!.id}:projection_removed:it-admin`)
  })
})

describe('flip: the check inside the lock', () => {
  it('a kernel model that does not equal the legacy roster (a voting member without a committee) is not flipped: blocked, the diff is named, the flag is untouched', async () => {
    const c = await seedCustomer()
    await inKernel(getDb(), customerId, async (tx) => {
      const w = systemWriter(tx as never)
      const personId = await w.ensurePerson(sub(), { name: 'Loose', email: `${randomUUID().slice(0, 8)}@example.org` })
      const body = await w.ensureBody({ appRootId: randomUUID(), kindKey: 'referat', name: `Stray ${randomUUID().slice(0, 6)}` })
      await tx`INSERT INTO idt.membership (customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, source, created_by_kind, updated_by_kind)
               VALUES (idt.current_customer_id(), ${body}, NULL, ${personId}, 'elected_member', true, current_date, 'admin', 'system', 'system')`
    })
    const out = await flipCutover(depsFor(c))
    expect(out.result).toBe('blocked')
    expect(out.report?.verify.diffs).toEqual(expect.arrayContaining([{ metric: 'voting_without_committee', legacy: 0, idt: 1 }]))
    expect(await flag()).toBe('app')
  })
})

describe('rollback', () => {
  it('right after the flip it succeeds, a legacy write passes again, and a re-flip is idempotent', async () => {
    const c = await seedCustomer()
    const flipped = await flipCutover(depsFor(c))
    const before = { m: await idtCount('membership'), t: await idtCount('tenure'), g: await idtCount('authz_grant'), p: await idtCount('person') }
    expect(await legacyWriteRejected(c)).toBe(true)
    const back = await rollbackCutover(depsFor(c))
    expect(back).toMatchObject({ action: 'rollback', result: 'ok' })
    expect(await flag()).toBe('app')
    expect(await legacyWriteRejected(c)).toBe(false) // the write passed
    expect((await runs()).map((r) => r.state)).toEqual(['rolled_back', 'rolled_back'])
    // the legacy write changed the roster: the re-flip backfills it too, and everything else is as it was
    const again = await flipCutover(depsFor(c))
    expect(again).toMatchObject({ result: 'ok' })
    expect(again.runId).not.toBe(flipped.runId)
    expect(await idtCount('tenure')).toBe(before.t)
    expect(await idtCount('person')).toBe(before.p + 1)
    expect(await idtCount('membership')).toBe(before.m + 1)
  })

  async function flippedWorld() {
    const c = await seedCustomer()
    await flipCutover(depsFor(c))
    return c
  }

  it('after one kernel write (a new membership) it refuses rollback_blocked and names the tables', async () => {
    const c = await flippedWorld()
    await kernelWrite(async (tx) => {
      const w = systemWriter(tx)
      const unit = (await tx`SELECT org_unit_id, body_id FROM idt.org_unit WHERE app_unit_id = ${c.committee}`) as unknown as { org_unit_id: string; body_id: string }[]
      const personId = await w.ensurePerson(sub(), { name: 'New', email: `${randomUUID().slice(0, 8)}@example.org` })
      await w.startMembership({ bodyId: unit[0]!.body_id, unitId: unit[0]!.org_unit_id, personId, kind: 'elected_member', voting: true, validFrom: '2026-02-02' })
    })
    const out = await rollbackCutover(depsFor(c))
    expect(out).toMatchObject({ result: 'refused:rollback_blocked', code: 'rollback_blocked' })
    expect(out.tables).toEqual(expect.arrayContaining(['membership', 'person', 'authz_grant']))
    expect(await flag()).toBe('kernel')
    expect((await audits('roster.cutover.rollback'))[0]!.new_value).toBe(`${await adminBody()}:${out.runId}:refused:rollback_blocked`)
  })

  it('after ONE update that leaves every row count as it was (a voting flag corrected) it refuses naming membership: a counts-only check would let the rollback drop it', async () => {
    const c = await flippedWorld()
    await inKernel(getDb(), customerId, (tx) => tx`UPDATE idt.membership SET voting = false WHERE membership_id = (SELECT membership_id FROM idt.membership ORDER BY membership_id LIMIT 1)`)
    const out = await rollbackCutover(depsFor(c))
    expect(out).toMatchObject({ result: 'refused:rollback_blocked' })
    expect(out.tables).toContain('membership')
  })

  it('likewise after an ended tenure', async () => {
    const c = await flippedWorld()
    await kernelWrite(async (tx) => {
      const t = (await tx`SELECT tenure_id FROM idt.tenure LIMIT 1`) as unknown as { tenure_id: string }[]
      await systemWriter(tx).endTenure(t[0]!.tenure_id, { reason: 'resigned', now: true })
    })
    expect((await rollbackCutover(depsFor(c))).tables).toEqual(expect.arrayContaining(['tenure']))
  })

  it('after grants moved by their date, as the kernel API sweep moves them (scheduled to active, active to expired), the rollback succeeds', async () => {
    const c = await seedCustomer()
    const later = await legacy.seat({ unit: c.committee, name: 'Deputy', method: 'helios', elected: true })
    await legacy.assignment({ seat: later, sub: c.p.member, start: 'current_date + 10', end: 'current_date + 100' })
    expect(await flipCutover(depsFor(c))).toMatchObject({ result: 'ok' })
    // the statements of the sweep (services/kernel-api/src/authz/sweep.ts) without their date condition: here the days have not passed
    const activated = await inKernel(getDb(), customerId, (tx) => tx`UPDATE idt.authz_grant SET state = 'active', updated_by_kind = 'system', updated_by = NULL
      WHERE state = 'scheduled' AND source = 'seat_tenure' RETURNING grant_id`)
    const expired = await inKernel(getDb(), customerId, (tx) => tx`UPDATE idt.authz_grant SET state = 'expired', updated_by_kind = 'system', updated_by = NULL
      WHERE state = 'active' AND source = 'seat_tenure' AND valid_until IS NOT NULL RETURNING grant_id`)
    expect((activated as unknown as unknown[]).length).toBeGreaterThan(0)
    expect((expired as unknown as unknown[]).length).toBeGreaterThan(0)
    expect(await rollbackCutover(depsFor(c))).toMatchObject({ result: 'ok' })
  })

  it('likewise after a grant revoke', async () => {
    const c = await flippedWorld()
    await inKernel(getDb(), customerId, (tx) => tx`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'system', revoke_reason = 'manual', updated_by_kind = 'system'
      WHERE grant_id = (SELECT grant_id FROM idt.authz_grant WHERE source = 'migration' AND role_key = 'council_admin' ORDER BY grant_id LIMIT 1)`)
    expect((await rollbackCutover(depsFor(c))).tables).toEqual(expect.arrayContaining(['authz_grant']))
  })

  it('a rollback sets every module that decides from the kernel back to shadow in the same transaction, each audited', async () => {
    const c = await flippedWorld()
    await setRollout('rights.mode.kernel', 'decide', ACTOR)
    await setRollout('rights.mode.board', 'decide', ACTOR)
    const out = await rollbackCutover(depsFor(c))
    expect(out).toMatchObject({ result: 'ok', modesReset: ['board', 'kernel'] })
    expect(await getRolloutFresh('rights.mode.kernel', getDb() as never)).toBe('shadow')
    expect(await getRolloutFresh('rights.mode.board', getDb() as never)).toBe('shadow')
    const a = await audits('rights.mode.set')
    expect(a.map((x) => x.new_value.split(':').slice(1).join(':')).slice(0, 2).sort()).toEqual(['board:shadow', 'kernel:shadow'])
  })

  it('refuses when the roster is not in the kernel (not_flipped)', async () => {
    const c = await seedCustomer()
    expect(await rollbackCutover(depsFor(c))).toMatchObject({ result: 'refused:not_flipped' })
  })
})

describe('force-rollback (the kernel database was restored from the dump; the app flag still says kernel)', () => {
  it('needs confirm: restored', async () => {
    const c = await seedCustomer()
    await expect(rollbackCutover(depsFor(c), { force: true })).rejects.toThrow(/restored/)
    await expect(rollbackCutover(depsFor(c), { force: true, confirm: 'yes' })).rejects.toThrow(/restored/)
  })

  it('with it the flag is app, WITHOUT the hash check; audited as a rollback with the result forced; modes that decide are set back', async () => {
    const c = await seedCustomer()
    await flipCutover(depsFor(c))
    await inKernel(getDb(), customerId, (tx) => tx`UPDATE idt.membership SET voting = false`) // the kernel model is no longer as the flip left it
    await setRollout('rights.mode.kernel', 'decide', ACTOR)
    expect((await rollbackCutover(depsFor(c))).result).toBe('refused:rollback_blocked')
    const out = await rollbackCutover(depsFor(c), { force: true, confirm: 'restored' })
    expect(out).toMatchObject({ action: 'force-rollback', result: 'forced', modesReset: ['kernel'] })
    expect(await flag()).toBe('app')
    expect(await getRolloutFresh('rights.mode.kernel', getDb() as never)).toBe('shadow')
    expect((await audits('roster.cutover.rollback'))[0]!.new_value).toBe(`${await adminBody()}:${out.runId}:forced`)
  })
})

describe('run and preview', () => {
  it('run writes and verifies without flipping: state verified, the flag stays app', async () => {
    const c = await seedCustomer()
    const out = await runCutover(depsFor(c))
    expect(out).toMatchObject({ action: 'run', result: 'ok' })
    expect(out.report?.state).toBe('verified')
    expect(await flag()).toBe('app')
    expect((await runs()).map((r) => r.state)).toEqual(['verified'])
    expect(await idtCount('membership')).toBe(2)
    expect((await audits('roster.cutover.run'))[0]!.new_value).toBe(`${out.report!.administrationBodyId}:${out.runId}:ok`)
    // and a second run is fine
    expect((await runCutover(depsFor(c))).result).toBe('ok')
  })

  it('a run that is still in progress refuses another (run_in_progress)', async () => {
    const c = await seedCustomer()
    await getDb()`INSERT INTO roster_cutover_run (state, started_by) VALUES ('running', ${ACTOR})`
    expect(await runCutover(depsFor(c))).toMatchObject({ result: 'refused:run_in_progress' })
    expect(await flipCutover(depsFor(c))).toMatchObject({ result: 'refused:run_in_progress' })
  })

  it('preview reports and writes nothing: no idt row, no run row, one audit entry', async () => {
    const c = await seedCustomer()
    const before = (await audits('roster.cutover.preview')).length
    const out = await previewCutover(depsFor(c))
    expect(out).toMatchObject({ action: 'preview', result: 'ok' })
    expect(out.report?.counts.memberships).toEqual({ legacy: 2, idt: 2 })
    for (const t of ['person', 'body', 'org_unit', 'seat', 'membership', 'tenure', 'authz_grant', 'roster_change']) expect(await idtCount(t), t).toBe(0)
    expect(await runs()).toEqual([])
    expect((await audits('roster.cutover.preview')).length).toBe(before + 1)
  })

  it('status: the source, the last run and the modules that decide', async () => {
    const c = await seedCustomer()
    expect(await cutoverStatus()).toMatchObject({ source: 'app', lastRun: null, modesInDecide: [] })
    await flipCutover(depsFor(c))
    await setRollout('rights.mode.kernel', 'decide', ACTOR)
    const s = await cutoverStatus()
    expect(s).toMatchObject({ source: 'kernel', modesInDecide: ['kernel'] })
    expect(s.lastRun).toMatchObject({ state: 'flipped' })
    expect(s.administrationBodyId).toMatch(/^[0-9a-f-]{36}$/)
  })
})

describe('a run, a flip and a second run never overlap', () => {
  it('a run that is asked for while a flip is open waits for it and is refused (already_flipped): nothing is written to the kernel roster, no run row is left', async () => {
    const c = await seedCustomer()
    let release = () => {}
    let opened = () => {}
    const isOpen = new Promise<void>((r) => (opened = r))
    const flip = getDb().begin(async (tx) => {
      await withCutoverLock(tx as never, async () => {
        await setRollout('roster.source', 'kernel', ACTOR, tx as never)
        opened()
        await new Promise<void>((r) => (release = r))
      })
    })
    await isOpen
    const run = runCutover(depsFor(c))
    await new Promise((r) => setTimeout(r, 400)) // an unserialised run would have read `app` and written by now
    release()
    await flip
    expect(await run).toMatchObject({ action: 'run', result: 'refused:already_flipped', code: 'already_flipped' })
    for (const t of ['person', 'org_unit', 'membership', 'tenure', 'authz_grant']) expect(await idtCount(t), t).toBe(0)
    expect(await runs()).toEqual([])
  })

  it('a run whose customer is flipped between its start and its first write (a run taken for dead) is refused inside its own transaction and leaves no running row', async () => {
    const c = await seedCustomer()
    const deps = depsFor(c)
    const getUser = deps.kc.getUser.bind(deps.kc)
    let done = false
    deps.kc.getUser = async (id) => {
      if (!done) {
        done = true
        await setRollout('roster.source', 'kernel', ACTOR)
      }
      return getUser(id)
    }
    const out = await runCutover(deps)
    expect(out).toMatchObject({ action: 'run', result: 'refused:already_flipped', code: 'already_flipped' })
    for (const t of ['person', 'org_unit', 'membership', 'tenure', 'authz_grant']) expect(await idtCount(t), t).toBe(0)
    expect((await runs()).map((r) => r.state)).toEqual(['blocked'])
    expect((await audits('roster.cutover.run'))[0]!.new_value).toMatch(new RegExp(`:${out.runId}:refused:already_flipped$`))
  })

  it('of several runs asked for at the same moment exactly one starts, the others are refused (run_in_progress)', async () => {
    const c = await seedCustomer()
    let answered = () => {}
    const othersAnswered = new Promise<void>((r) => (answered = r))
    let refused = 0
    const ask = async () => {
      const deps = depsFor(c)
      const getUser = deps.kc.getUser.bind(deps.kc)
      // a run that has started stays in progress until both others were refused (bounded: two runs that started would wait for each other)
      const held = () => Promise.race([othersAnswered, new Promise<void>((r) => setTimeout(r, 3_000))])
      let hold: Promise<void> | undefined
      deps.kc.getUser = async (id) => {
        await (hold ??= held())
        return getUser(id)
      }
      const out = await runCutover(deps)
      if (out.code === 'run_in_progress' && ++refused === 2) answered()
      return out
    }
    const out = await Promise.all([ask(), ask(), ask()])
    expect(out.map((o) => o.result).sort()).toEqual(['ok', 'refused:run_in_progress', 'refused:run_in_progress'])
    expect((await runs()).map((r) => r.state)).toEqual(['verified'])
  }, 20_000)

  it('a run that is asked for after another has ended may start', async () => {
    const c = await seedCustomer()
    expect(await runCutover(depsFor(c))).toMatchObject({ result: 'ok' })
    expect(await runCutover(depsFor(c))).toMatchObject({ result: 'ok' })
    expect((await runs()).map((r) => r.state)).toEqual(['verified', 'verified'])
  })

  it('while a run is in progress a roster writer is refused at once, it does not wait for the run', async () => {
    const c = await seedCustomer()
    const deps = depsFor(c)
    const getUser = deps.kc.getUser.bind(deps.kc)
    const seen: unknown[] = []
    let asked = false
    deps.kc.getUser = async (id) => {
      const first = !asked
      asked = true
      if (first) seen.push(await getDb().begin((tx) => withRosterWriteLock(tx as never, async () => 'wrote')).catch((e: unknown) => (e as { code?: string }).code))
      return getUser(id)
    }
    expect(await runCutover(deps)).toMatchObject({ result: 'ok' })
    expect(seen).toEqual(['cutover_running'])
  })

  it('a preview asked for while a run is in progress is refused (run_in_progress), and one asked for during a flip is refused (already_flipped)', async () => {
    const c = await seedCustomer()
    await getDb()`INSERT INTO roster_cutover_run (state, started_by) VALUES ('running', ${ACTOR})`
    expect(await previewCutover(depsFor(c))).toMatchObject({ result: 'refused:run_in_progress' })
    await getDb()`DELETE FROM roster_cutover_run`
    const deps = depsFor(c)
    const getUser = deps.kc.getUser.bind(deps.kc)
    deps.kc.getUser = async (id) => {
      await setRollout('roster.source', 'kernel', ACTOR)
      return getUser(id)
    }
    expect(await previewCutover(deps)).toMatchObject({ result: 'refused:already_flipped' })
  })
})

describe('what fails after the commit is counted, never reported as a failed cutover', () => {
  /** The projection of the first admin fails with an error of no known kind (not a ProjectionError), every later one works. */
  function firstSubjectFails(c: Customer) {
    const realm = realmKc()
    let asked = 0
    const deps: CutoverDeps = {
      ...depsFor(c),
      get projectionKc() {
        asked++
        if (asked === 1) throw new TypeError('not a projection error: user@example.org')
        return realm.kc
      },
    }
    return { deps, realm }
  }

  for (const [name, act] of [['run', runCutover], ['flip', flipCutover]] as const) {
    it(`${name}: the first admin cannot be projected, the second is, the answer is ok with failed 1; the failure is audited and logged without an address`, async () => {
      const c = await seedCustomer()
      const { deps, realm } = firstSubjectFails(c)
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const out = await act(deps)
        expect(out).toMatchObject({ action: name, result: 'ok', projection: { projected: 1, failed: 1 } })
        expect(log.mock.calls.flat().map(String).join(' ')).toContain('TypeError')
        expect(log.mock.calls.flat().map(String).join(' ')).not.toContain('@')
        expect((await audits('admin.grant')).filter((a) => a.new_value.startsWith(`${out.report!.administrationBodyId}:`) && a.new_value.includes(':projection_failed'))).toHaveLength(1)
        expect((await audits(`roster.cutover.${name}`))[0]!.new_value).toBe(`${out.report!.administrationBodyId}:${out.runId}:ok`)
      } finally {
        log.mockRestore()
      }
      expect([...realm.held.values()].filter((s) => s.has('council-admin'))).toHaveLength(1)
      expect(await flag()).toBe(name === 'flip' ? 'kernel' : 'app')
    })
  }

  it('a run writes its audit entry before it projects', async () => {
    const c = await seedCustomer()
    const realm = realmKc()
    const before = (await audits('roster.cutover.run'))[0]?.new_value
    const atProjection: (string | undefined)[] = []
    const kc = { ...realm.kc, listRealmRoles: async () => (atProjection.push((await audits('roster.cutover.run'))[0]?.new_value), realm.kc.listRealmRoles()) }
    const out = await runCutover({ ...depsFor(c), projectionKc: kc })
    expect(out.result).toBe('ok')
    expect(atProjection[0]).not.toBe(before)
    expect(atProjection[0]).toContain(`:${out.runId}:ok`)
  })
})

describe('an action that fails for an unexpected reason is audited with safe diagnostics, then the error is passed on', () => {
  const NIL = '00000000-0000-0000-0000-000000000000'
  /** Runs `fn` with console.error caught; the lines never carry an address. */
  async function logged(fn: () => Promise<void>): Promise<string> {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await fn()
      const text = log.mock.calls.flat().map(String).join('\n')
      expect(text).not.toContain('@')
      return text
    } finally {
      log.mockRestore()
    }
  }

  for (const [name, act, rows] of [['preview', previewCutover, []], ['run', runCutover, ['blocked']], ['flip', flipCutover, ['blocked']]] as const) {
    it(`${name}: Keycloak answers 503`, async () => {
      const c = await seedCustomer()
      const deps = depsFor(c)
      const down = new KcAdminError(503, 'user@example.org')
      deps.kc.getUser = async () => Promise.reject(down)
      const text = await logged(async () => expect(act(deps)).rejects.toBe(down))
      expect(text).toContain('"httpStatus":503')
      const [a] = await audits(`roster.cutover.${name}`)
      expect(a!.new_value).toMatch(new RegExp(`^${NIL}:[0-9a-f-]{36}:failed:keycloak_503$`))
      expect(a!.user_id).toBe(ACTOR)
      // the run row (a preview has none) is closed and carries the same id and the diagnostics
      const kept = (await getDb()`SELECT id::text AS id, state, report FROM roster_cutover_run`) as unknown as { id: string; state: string; report: { error: unknown } }[]
      const runId = a!.new_value.split(':')[1]
      expect(kept.map((r) => [r.id, r.state, r.report.error])).toEqual(rows.map((state) => [runId, state, { name: 'KcAdminError', httpStatus: 503 }]))
      expect(await flag()).toBe('app')
    })
  }

  it('rollback: the database refuses a statement', async () => {
    const c = await seedCustomer()
    await flipCutover(depsFor(c))
    const scope = await adminBody()
    await getDb().unsafe('ALTER TABLE idt.roster_change RENAME TO roster_change_away')
    const text = await logged(async () => expect(rollbackCutover(depsFor(c))).rejects.toMatchObject({ code: '42P01' }))
    expect(text).toContain('"sqlstate":"42P01"')
    expect((await audits('roster.cutover.rollback'))[0]!.new_value).toMatch(new RegExp(`^${scope}:[0-9a-f-]{36}:failed:db_42p01$`))
    expect(await flag()).toBe('kernel')
  })

  it('no administration body is the answer only where the kernel model is missing; any other failure to read it is logged by code, the entry is written and says so', async () => {
    const c = await seedCustomer()
    // the table answers with an error that is not a missing model
    await getDb().unsafe(`ALTER TABLE idt.body RENAME TO body_away; CREATE VIEW idt.body AS SELECT body_id, kind_key, created_at, (1 / (length(state) - length(state)))::text AS state FROM idt.body_away`)
    await inKernel(getDb(), customerId, (tx) => tx`INSERT INTO idt.body_away (customer_id, kind_key, name, created_by_kind, updated_by_kind) VALUES (idt.current_customer_id(), 'verwaltung', 'A', 'system', 'system')`)
    const text = await logged(async () => {
      expect(await rollbackCutover(depsFor(c))).toMatchObject({ result: 'refused:not_flipped' })
      await expect(cutoverStatus()).rejects.toMatchObject({ code: '22012' })
    })
    expect(text).toContain('"sqlstate":"22012"')
    expect((await audits('roster.cutover.rollback'))[0]!.new_value).toMatch(new RegExp(`^${NIL}:[0-9a-f-]{36}:refused:not_flipped:scope_unread$`))

    await getDb().unsafe('DROP SCHEMA idt CASCADE')
    const quiet = await logged(async () => {
      expect(await rollbackCutover(depsFor(c))).toMatchObject({ result: 'refused:not_flipped' })
      expect(await cutoverStatus()).toMatchObject({ source: 'app', administrationBodyId: null })
    })
    expect(quiet).toBe('')
    expect((await audits('roster.cutover.rollback'))[0]!.new_value).toMatch(new RegExp(`^${NIL}:[0-9a-f-]{36}:refused:not_flipped$`))
  })
})

describe('Keycloak is read before the transaction opens', () => {
  it('preview, run and flip hold no transaction open on the database while Keycloak answers', async () => {
    const c = await seedCustomer()
    const deps = depsFor(c)
    const open: number[] = []
    const probe = async () => {
      const r = (await getDb()`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'`) as unknown as { n: number }[]
      open.push(r[0]!.n)
    }
    const { getUser, listRealmRoleMembers } = deps.kc
    deps.kc.getUser = async (id) => (await probe(), getUser.call(deps.kc, id))
    deps.kc.listRealmRoleMembers = async (r) => (await probe(), listRealmRoleMembers.call(deps.kc, r))
    for (const act of [previewCutover, runCutover, flipCutover]) {
      open.length = 0
      expect((await act(deps)).result, act.name).toBe('ok')
      expect(open.length, act.name).toBeGreaterThan(5)
      expect(Math.max(...open), act.name).toBe(0)
    }
  })
})

describe('a repeated run follows the realm roles (Keycloak is the truth while the source is app)', () => {
  it('an admin role removed in Keycloak after a run is not given back by the next run: the grant is revoked, the realm role stays off, and a blocked run projects nothing', async () => {
    const c = await seedCustomer()
    const roles = { 'council-admin': [c.p.admin, c.p.admin2] }
    const realm = realmKc({ [c.p.admin]: ['council-admin'], [c.p.admin2]: ['council-admin'] }, { otp: [c.p.admin, c.p.admin2] })
    const deps: CutoverDeps = { kc: fakeKc({ users: accounts(...Object.values(c.p)), roles }), actorId: ACTOR, projectionKc: realm.kc }
    const added = async () => Number(((await getDb()`SELECT count(*) AS n FROM audit_log WHERE field = 'admin.grant' AND new_value LIKE '%projection_added%'`) as unknown as { n: string }[])[0]!.n)
    const before = await added() // the audit trail outlives the test (other tests of this file add to it)
    expect((await runCutover(deps)).result).toBe('ok')
    // an administrator takes the role from admin2 in Keycloak
    roles['council-admin'] = [c.p.admin]
    realm.held.get(c.p.admin2)!.delete('council-admin')
    const again = await runCutover(deps)
    expect(again.result).toBe('ok')
    expect(realm.held.get(c.p.admin2)!.has('council-admin')).toBe(false)
    expect(again.projection).toMatchObject({ projected: 1, failed: 0 })
    // nothing was added behind the operator's back, so nothing was audited as added
    expect(await added()).toBe(before)
    // a blocked run does not project at all
    await legacy.assignment({ seat: c.seat, sub: c.p.member, start: 'current_date - 10', end: 'current_date + 100' })
    realm.held.get(c.p.admin)!.delete('council-admin')
    const blocked = await runCutover(deps)
    expect(blocked.result).toBe('blocked')
    expect(blocked.projection).toBeUndefined()
    expect(realm.held.get(c.p.admin)!.has('council-admin')).toBe(false)
  })

  it('a projection that has to add an admin role is applied but audited (the realm changed between the read and the projection)', async () => {
    const c = await seedCustomer()
    const realm = realmKc({}, { otp: [c.p.admin] })
    const before = Number(((await getDb()`SELECT count(*) AS n FROM audit_log WHERE field = 'admin.grant' AND new_value LIKE '%:projection_added:council-admin'`) as unknown as { n: string }[])[0]!.n)
    const out = await runCutover({ kc: fakeKc({ users: accounts(...Object.values(c.p)), roles: { 'council-admin': [c.p.admin] } }), actorId: ACTOR, projectionKc: realm.kc })
    expect(out.result).toBe('ok')
    expect(realm.held.get(c.p.admin)!.has('council-admin')).toBe(true)
    const after = Number(((await getDb()`SELECT count(*) AS n FROM audit_log WHERE field = 'admin.grant' AND new_value LIKE '%:projection_added:council-admin'`) as unknown as { n: string }[])[0]!.n)
    expect(after).toBeGreaterThan(before)
  })
})

describe('the snapshot', () => {
  it('differs when a row changes and the count does not, and not otherwise', async () => {
    const c = await seedCustomer()
    await runCutover(depsFor(c))
    const snap = () => getDb().begin(async (tx) => {
      await tx`SELECT set_config('gremion.customer_id', ${customerId}, true)`
      return snapshotIn(tx as never)
    })
    const a = await snap()
    expect(snapshotDiff(a, await snap())).toEqual([])
    await inKernel(getDb(), customerId, (tx) => tx`UPDATE idt.seat SET title = title || 'x'`)
    expect(snapshotDiff(a, await snap())).toEqual(['seat'])
  })
})

export type { CutoverOutcome }
