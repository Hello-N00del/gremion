// Giving an office to another person in ONE step (user management, U10b item 2). In kernel mode one startTenure with `succession: true` ends the
// predecessor in the kernel's own transaction: the holder is never gone while the successor is refused (same_day_restart, a fresh login). The stand-in
// kernel does what the real one does with an OMITTED `succession` (it means TRUE) and its succession has no cap: so the tests below prove the port never
// lets it lengthen a term (a holder whose planned end plus grace lies before the new start is closed on his own last day, `succession: false`), and never
// cuts a holder it was not told about. In app mode the order and the SQL are today's (archive, then create).
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { createAssignment, createRole, getActiveAssignment, listHistory, replaceAssignment, type CommitteeRole, type RoleAssignment } from '../governance/governance-db'
import { kernelRead } from './kernel-read'
import { kernelWrite } from './system-writer'
import { rosterWriteFailure } from './write-fence'
import { legacy } from './testing/backfill-world'
import { startPortWorld, type PortWorld } from './testing/port-world'

let w: PortWorld
beforeEach(async () => {
  w = await startPortWorld()
}, 120_000)
afterEach(async () => {
  await w.close()
})
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag`
})

const DAY = 86_400_000
const at = (offsetDays: number): Date => new Date(Date.parse(new Date().toISOString().slice(0, 10) + 'T00:00:00Z') + offsetDays * DAY)
const ymd = (d: Date) => d.toISOString().slice(0, 10)
const opsOf = () => w.kernel.calls.map((c) => c.op)
/** the writes that matter: the ensurePerson of a person idt does not know yet is not one of them */
const writeOps = () => opsOf().filter((o) => o !== 'ensurePerson')
const callOf = (op: string) => w.kernel.calls.find((c) => c.op === op)!.body
const failureOf = (err: unknown) => rosterWriteFailure(err)

const tenures = (roleId: string) =>
  kernelRead(async (tx) => (await tx<{ tenure_id: string; person: string; starts_on: string; ended_on: string | null; end_reason: string | null; source: string }[]>`
    SELECT t.tenure_id, p.idp_subject AS person, t.starts_on::text AS starts_on, t.ended_on::text AS ended_on, t.end_reason, t.source
      FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id JOIN idt.person p ON p.person_id = t.person_id
     WHERE s.seat_id = ${roleId}::uuid ORDER BY t.starts_on, t.created_at`) as { tenure_id: string; person: string; starts_on: string; ended_on: string | null; end_reason: string | null; source: string }[])

async function office() {
  const u = await w.unit()
  const admin = w.account()
  const role = await w.as(admin, () => createRole({ orgUnitId: u.appUnitId, name: 'Kasse', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 }))
  return { u, admin, role }
}
const data = (role: CommitteeRole, holder: string, admin: string, start: Date, end: Date) => ({ roleId: role.id, userKeycloakId: holder, startDate: start, endDate: end, assignedByKeycloakId: admin, heliosElectionId: null })

describe('kernel mode: one startTenure with succession', () => {
  it('another person: exactly one kernel call, the predecessor ends the day before in the same step, the successor holds', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const b = (await w.person()).sub // a person idt already knows: no ensurePerson in front of the one write
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(300))))
    w.kernel.calls.length = 0
    const out = await w.as(admin, () => replaceAssignment(first, data(role, b, admin, at(0), at(365))))
    expect(opsOf()).toEqual(['startTenure'])
    expect(w.kernel.calls[0]!.body).toMatchObject({ succession: true, startsOn: ymd(at(0)) })
    expect(out).toMatchObject({ user_keycloak_id: b, role_id: role.id })
    const rows = await tenures(role.id)
    expect(rows.map((r) => [r.person, r.ended_on, r.end_reason])).toEqual([[a, ymd(at(-1)), 'succeeded'], [b, null, null]])
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(b)
  })

  it('the same person renewed: one call, the old tenure closed (succeeded), a new one open', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(10))))
    w.kernel.calls.length = 0
    await w.as(admin, () => replaceAssignment(first, data(role, a, admin, at(0), at(400))))
    expect(opsOf()).toEqual(['startTenure'])
    const rows = await tenures(role.id)
    expect(rows.map((r) => [r.person, r.ended_on, r.end_reason])).toEqual([[a, ymd(at(-1)), 'succeeded'], [a, null, null]])
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(a)
  })

  it('no predecessor: a plain startTenure with an EXPLICIT succession: false (an omitted flag means true on the real kernel)', async () => {
    const { admin, role } = await office()
    const a = w.account()
    await w.as(admin, () => replaceAssignment(null, data(role, a, admin, at(0), at(365))))
    expect(callOf('startTenure')).toMatchObject({ succession: false })
    expect((await tenures(role.id)).map((r) => r.person)).toEqual([a])
  })

  it('same_day_restart: the holder started today and the successor starts today: refused 409, the old holder is exactly as he was', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const b = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(0), at(300))))
    const before = await tenures(role.id)
    w.kernel.calls.length = 0
    const err = await w.as(admin, () => replaceAssignment(first, data(role, b, admin, at(0), at(365)))).catch((e: unknown) => e)
    expect(failureOf(err)).toMatchObject({ status: 409, body: { code: 'same_day_restart' } })
    expect(await tenures(role.id)).toEqual(before)
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(a)
  })

  it('a start BEFORE the predecessor started is the same refusal; nothing changes', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-10), at(300))))
    const before = await tenures(role.id)
    const err = await w.as(admin, () => replaceAssignment(first, data(role, w.account(), admin, at(-20), at(365)))).catch((e: unknown) => e)
    expect(failureOf(err)).toMatchObject({ status: 409, body: { code: 'same_day_restart' } })
    expect(await tenures(role.id)).toEqual(before)
  })

  it('a fresh login is required (STEP_UP_REQUIRED, 401): the old holder is exactly as he was and no tenure was written', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(300))))
    const before = await tenures(role.id)
    w.kernel.stepUp = true
    const err = await w.as(admin, () => replaceAssignment(first, data(role, w.account(), admin, at(0), at(365)))).catch((e: unknown) => e)
    expect(failureOf(err)).toEqual({ status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } })
    expect(await tenures(role.id)).toEqual(before)
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(a)
    // a repeat with the new token works
    w.kernel.stepUp = false
    const b = w.account()
    await w.as(admin, () => replaceAssignment(first, data(role, b, admin, at(0), at(365))))
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(b)
  })

  it('a start in the future: the old holder stays held until the day before; the successor is not held yet', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const b = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(300))))
    await w.as(admin, () => replaceAssignment(first, data(role, b, admin, at(10), at(365))))
    const rows = await tenures(role.id)
    expect(rows.map((r) => [r.person, r.ended_on])).toEqual([[a, ymd(at(9))], [b, null]])
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(a)
  })

  it('a start in the past (after the predecessor started): the predecessor ends the day before it, retroactively; the successor holds', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const b = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(300))))
    await w.as(admin, () => replaceAssignment(first, data(role, b, admin, at(-5), at(365))))
    expect((await tenures(role.id)).map((r) => [r.person, r.ended_on])).toEqual([[a, ymd(at(-6))], [b, null]])
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(b)
  })

  it('a predecessor that already has an end date is not handed over: a start inside his term is refused (holder_not_replaceable), nothing is written; after his end a plain start works', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(300))))
    // an end date in the future: ended_on is set, no end_reason of the past
    await kernelWrite((tx) => tx`UPDATE idt.tenure SET ended_on = ${ymd(at(20))}::date, end_reason = 'term_end' WHERE tenure_id = ${first.id}::uuid`)
    const before = await tenures(role.id)
    w.kernel.calls.length = 0
    const err = await w.as(admin, () => replaceAssignment(first, data(role, w.account(), admin, at(5), at(365)))).catch((e: unknown) => e)
    expect(failureOf(err)).toMatchObject({ status: 409, body: { code: 'holder_not_replaceable' } })
    expect(w.kernel.calls).toEqual([])
    expect(await tenures(role.id)).toEqual(before)
    // after his own end: no succession is needed, the successor starts the day after
    const b = w.account()
    await w.as(admin, () => replaceAssignment(first, data(role, b, admin, at(21), at(365))))
    expect(callOf('startTenure')).toMatchObject({ succession: false })
    expect((await tenures(role.id)).map((r) => [r.person, r.ended_on])).toEqual([[a, ymd(at(20))], [b, null]])
  })

  // ---- the kernel's succession has no cap: the port must not let it lengthen a term (verifier gaps of round 1) ----

  /** the end of the rights of a tenure's derived grant (the day it runs to, the last day inclusive), or null when it has no live grant */
  const grantUntil = (tenureId: string) =>
    kernelRead(async (tx) => {
      const rows = (await tx<{ until: string | null }[]>`SELECT (valid_until - interval '1 day')::date::text AS until FROM idt.authz_grant WHERE origin_tenure_id = ${tenureId}::uuid AND state IN ('scheduled', 'active')`) as { until: string | null }[]
      return rows.length === 0 ? null : rows[0]!.until
    })

  it('a successor with a FUTURE start after the holder\'s own end plus grace: the holder is closed on that day, his rights are not lengthened (case A)', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const b = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(5))))
    expect(await grantUntil(first.id)).toBe(ymd(at(19)))
    w.kernel.calls.length = 0
    await w.as(admin, () => replaceAssignment(first, data(role, b, admin, at(60), at(365))))
    expect(writeOps()).toEqual(['endTenure', 'startTenure'])
    expect(callOf('endTenure')).toMatchObject({ endedOn: ymd(at(19)), endReason: 'term_end' })
    expect(callOf('startTenure')).toMatchObject({ succession: false, startsOn: ymd(at(60)) })
    expect((await tenures(role.id)).map((r) => [r.person, r.ended_on, r.end_reason])).toEqual([[a, ymd(at(19)), 'term_end'], [b, null, null]])
    // his rights run exactly as long as before: planned end + grace, not up to the successor's start
    expect(await grantUntil(first.id)).toBe(ymd(at(19)))
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(a)
  })

  it('a successor who starts BEFORE the holder\'s rights would end: the succession shortens him, as always', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(5))))
    w.kernel.calls.length = 0
    await w.as(admin, () => replaceAssignment(first, data(role, w.account(), admin, at(20), at(365))))
    expect(writeOps()).toEqual(['startTenure'])
    expect(callOf('startTenure')).toMatchObject({ succession: true })
    expect((await tenures(role.id)).map((r) => [r.ended_on, r.end_reason])).toEqual([[ymd(at(19)), 'succeeded'], [null, null]])
    expect(await grantUntil(first.id)).toBe(ymd(at(19)))
  })

  it('a holder who lapsed (planned end and grace in the past, never ended) is not given his office back by a successor with a future start (case B)', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const b = w.account()
    const lapsed = await w.as(admin, () => createAssignment(data(role, a, admin, at(-100), at(-60))))
    expect(await getActiveAssignment(role.id)).toBeNull()
    expect(await grantUntil(lapsed.id)).toBeNull()
    w.kernel.calls.length = 0
    await w.as(admin, () => replaceAssignment(null, data(role, b, admin, at(30), at(365))))
    expect(writeOps()).toEqual(['endTenure', 'startTenure'])
    expect(callOf('endTenure')).toMatchObject({ endedOn: ymd(at(-46)), endReason: 'term_end' })
    expect(callOf('startTenure')).toMatchObject({ succession: false })
    expect((await tenures(role.id)).map((r) => [r.person, r.ended_on])).toEqual([[a, ymd(at(-46))], [b, null]])
    // nobody holds the office today and the lapsed holder has no rights
    expect(await getActiveAssignment(role.id)).toBeNull()
    expect(await grantUntil(lapsed.id)).toBeNull()
  })

  it('a lapsed holder and a successor who starts today: closed on his own last day, the successor holds', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const b = w.account()
    const lapsed = await w.as(admin, () => createAssignment(data(role, a, admin, at(-100), at(-60))))
    await w.as(admin, () => replaceAssignment(null, data(role, b, admin, at(0), at(365))))
    expect((await tenures(role.id)).map((r) => [r.person, r.ended_on, r.end_reason])).toEqual([[a, ymd(at(-46)), 'term_end'], [b, null, null]])
    expect((await getActiveAssignment(role.id))?.user_keycloak_id).toBe(b)
    expect(await grantUntil(lapsed.id)).toBeNull()
  })

  it('a fresh login is required for a lapsed holder as well: refused before the close, nothing is written', async () => {
    const { admin, role } = await office()
    const a = w.account()
    await w.as(admin, () => createAssignment(data(role, a, admin, at(-100), at(-60))))
    const before = await tenures(role.id)
    w.kernel.stepUp = true
    w.kernel.calls.length = 0
    const err = await w.as(admin, () => replaceAssignment(null, data(role, w.account(), admin, at(30), at(365)))).catch((e: unknown) => e)
    expect(failureOf(err)).toEqual({ status: 401, body: { error: 'STEP_UP_REQUIRED', requiredLoa: 2 } })
    expect(writeOps()).toEqual(['endTenure'])
    expect(await tenures(role.id)).toEqual(before)
  })

  it('a holder the caller did not name (a future holder already recorded) is never cut short: refused, nothing is written', async () => {
    const { admin, role } = await office()
    const a = w.account()
    const b = w.account()
    const first = await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(300))))
    // A holds until the day before B starts; B is recorded and open
    await w.as(admin, () => replaceAssignment(first, data(role, b, admin, at(10), at(365))))
    const before = await tenures(role.id)
    w.kernel.calls.length = 0
    const err = await w.as(admin, () => replaceAssignment(first, data(role, w.account(), admin, at(50), at(400)))).catch((e: unknown) => e)
    expect(failureOf(err)).toMatchObject({ status: 409, body: { code: 'holder_not_replaceable' } })
    expect(w.kernel.calls).toEqual([])
    expect(await tenures(role.id)).toEqual(before)
  })

  it('createAssignment never hands a seat over by itself: an open holder meets the database\'s constraint (a loud refusal), nobody is cut', async () => {
    const { admin, role } = await office()
    const a = w.account()
    await w.as(admin, () => createAssignment(data(role, a, admin, at(-30), at(300))))
    const before = await tenures(role.id)
    const err = await w.as(admin, () => createAssignment(data(role, w.account(), admin, at(10), at(400)))).catch((e: unknown) => e)
    expect(failureOf(err)).toMatchObject({ status: 422 })
    expect(await tenures(role.id)).toEqual(before)
  })
})

describe('app mode: today\'s order and SQL', () => {
  it('the holder is archived (removed) and the successor created, as two steps, and no kernel call is made', async () => {
    await w.close()
    w = await startPortWorld({ flag: 'app' })
    const unit = await legacy.unit({ name: 'Kasse' })
    const roleId = await legacy.seat({ unit, name: 'Kassenwart' })
    const a = randomUUID()
    const b = randomUUID()
    const admin = randomUUID()
    const first = await createAssignment(data({ id: roleId } as CommitteeRole, a, admin, at(-30), at(300)))
    const out = await replaceAssignment(first as RoleAssignment, data({ id: roleId } as CommitteeRole, b, admin, at(0), at(365)))
    expect(out.user_keycloak_id).toBe(b)
    expect((await getActiveAssignment(roleId))?.user_keycloak_id).toBe(b)
    expect((await listHistory(unit)).map((h) => [h.user_keycloak_id, h.ended_reason])).toEqual([[a, 'removed']])
    expect(w.kernel.calls).toEqual([])
  })
})
