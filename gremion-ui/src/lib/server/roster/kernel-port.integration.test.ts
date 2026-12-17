// The roster WRITE port in kernel mode (user management, U10a): the legacy write functions as the signed-in person, through a stand-in kernel API
// on a real socket that writes the kernel model. What each function does to idt, what it asks of the kernel, what it writes itself afterwards,
// and what it never does (a fallback to the system writer, a success after a refusal).
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '../db'
import { addOrgUnitMember, addOrgUnitMemberIfAbsent, getOrgUnitIdsForUser, listOrgUnitMembers, removeOrgUnitMember, type AddOrgUnitMemberData } from '../governance/org-units-db'
import { archiveAssignment, createAssignment, createRole, getActiveAssignment, listHistory, listRoles, revokeMandate, scheduleNotifications } from '../governance/governance-db'
import { KernelWriteError, kernelWriteErrorBody } from './kernel-writes'
import { portDeps } from './kernel-port'
import { ProjectionError } from './realm-projection'
import { kernelWrite, systemWriter } from './system-writer'
import { legacy } from './testing/backfill-world'
import { startPortWorld, type PortWorld } from './testing/port-world'
import { rosterWriteErrorResponse, takeRosterWarnings } from './write-fence'
import { tokenFor } from './testing/port-world'

let w: PortWorld
/** the audit trail is append-only and shared by every file: a test reads only what was written after it began */
let auditFloor = 0
beforeEach(async () => {
  w = await startPortWorld()
  auditFloor = Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM audit_log`) as unknown as { m: number }[])[0]!.m)
}, 120_000)
afterEach(async () => {
  await w.close()
  vi.restoreAllMocks()
})
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag`
})

const member = (unit: string, sub: string, o: Partial<AddOrgUnitMemberData> = {}): AddOrgUnitMemberData => ({ orgUnitId: unit, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, ...o })
const auditOf = async (field: string) => (await getDb()<{ user_id: string; new_value: string }[]>`SELECT user_id, new_value FROM audit_log WHERE field = ${field} AND id > ${auditFloor} ORDER BY id`) as { user_id: string; new_value: string }[]
const legacyCount = async (table: string) => Number(((await getDb().unsafe(`SELECT count(*)::int AS n FROM ${table}`)) as unknown as { n: number }[])[0]!.n)
const opsOf = () => w.kernel.calls.map((c) => c.op)

describe('members: a placement is a kernel write as the signed-in person', () => {
  it('a person idt does not know is ensured from their Keycloak account, then placed; the realm role follows; the legacy tables are not touched', async () => {
    const u = await w.unit()
    const admin = w.account()
    const sub = w.account()
    const row = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { membershipType: 'elected', voting: true })))
    expect(opsOf()).toEqual(['ensurePerson', 'startMembership'])
    const [ensure, start] = w.kernel.calls
    expect(ensure!.body).toMatchObject({ idpSubject: sub, orgUnitId: u.unitId })
    expect(start!.body).toMatchObject({ participationKind: 'elected_member', voting: true, orgUnitId: u.unitId })
    // the caller's own token, the tenant host twice, the trust secret
    expect(start!.headers.authorization).toBe(`Bearer ${tokenFor(admin)}`)
    expect(start!.headers.host).toBe('tenant.example.org')
    expect(start!.headers.xForwardedHost).toBe(start!.headers.host)
    expect(start!.headers.xProxyTrust).toBe('integration-proxy-trust')
    // legacy shape, legacy unit id
    expect(row).toMatchObject({ org_unit_id: u.appUnitId, user_keycloak_id: sub, membership_type: 'elected', voting: true })
    expect((await listOrgUnitMembers(u.appUnitId)).map((m) => m.user_keycloak_id)).toEqual([sub])
    expect(await getOrgUnitIdsForUser(sub)).toEqual([u.appUnitId])
    expect([...(w.realm.held.get(sub) ?? [])]).toEqual(['member'])
    expect(await legacyCount('org_unit_members')).toBe(0)
  })

  it('a person idt already knows is NOT ensured again; the kernel decides what a placement of oneself may be, and the one that is allowed is audited', async () => {
    const u = await w.unit()
    const me = await w.person()
    await w.as(me.sub, () => addOrgUnitMember(member(u.appUnitId, me.sub, { voting: false })))
    expect(opsOf()).toEqual(['startMembership'])
    expect(w.kernel.calls[0]!.body).toMatchObject({ participationKind: 'non_voting_helper', voting: false })
    expect((await auditOf('member.place')).map((a) => [a.user_id, a.new_value])).toEqual([[me.sub, `${u.appUnitId}:${me.personId}:self`]])
    // placing somebody else writes no `self` entry
    const other = await w.person()
    await w.as(me.sub, () => addOrgUnitMember(member(u.appUnitId, other.sub, { voting: false })))
    expect(await auditOf('member.place')).toHaveLength(1)
  })

  it('an upsert keeps the legacy meaning: an omitted flag keeps the stored one, a different flag corrects the vote with its basis, another type is refused by code', async () => {
    const u = await w.unit()
    const p = await w.person()
    await w.as(p.sub, () => addOrgUnitMember(member(u.appUnitId, p.sub, { voting: false })))
    const admin = w.account()
    w.kernel.calls.length = 0
    // omitted flag: nothing to write
    const again = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, p.sub)))
    expect(again.voting).toBe(false)
    expect(opsOf()).toEqual([])
    // a different flag: the vote is corrected, with the basis the caller gave
    const basis = { kind: 'decision' as const, ref: randomUUID() }
    const voted = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, p.sub, { voting: true, basis })))
    expect(opsOf()).toEqual(['correctMembership'])
    expect(w.kernel.calls[0]!.body).toEqual({ voting: true, basis })
    expect(voted.voting).toBe(true)
    // another membership type: the kernel has no route for it - a stable code, never ignored
    const err = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, p.sub, { membershipType: 'elected' }))).catch((e: unknown) => e)
    expect(err).toMatchObject({ name: 'RosterPortError', code: 'membership_type_change_unsupported', status: 409 })
    expect(rosterWriteErrorResponse(err)!.status).toBe(409)
  })

  it('the term dates of a placement are carried: a new membership starts and ends on them, a live one is corrected to them (once), and a null never changes a stored date', async () => {
    const u = await w.unit()
    const admin = w.account()
    const sub = w.account()
    const day = (d: Date | null) => (d === null ? null : d.toISOString().slice(0, 10))
    // a new placement: both dates reach the kernel
    const first = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { termStart: '2020-01-01', termEnd: '2099-03-31' })))
    const start = w.kernel.calls.find((c) => c.op === 'startMembership')!
    expect(start.body).toMatchObject({ validFrom: '2020-01-01', validUntil: '2099-03-31' })
    expect([day(first.term_start), day(first.term_end)]).toEqual(['2020-01-01', '2099-03-31'])
    // the same dates again: nothing to write
    w.kernel.calls.length = 0
    await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { termStart: '2020-01-01', termEnd: '2099-03-31' })))
    expect(opsOf()).toEqual([])
    // another end: corrected, the row reads it back; the start was not given as a change and is not sent
    const moved = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { termStart: '2020-01-01', termEnd: '2099-09-30' })))
    expect(opsOf()).toEqual(['correctMembership'])
    expect(w.kernel.calls[0]!.body).toEqual({ validUntil: '2099-09-30' })
    expect([day(moved.term_start), day(moved.term_end)]).toEqual(['2020-01-01', '2099-09-30'])
    // a null end (or start) is "none given": the stored term stays
    w.kernel.calls.length = 0
    const kept = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub)))
    expect(opsOf()).toEqual([])
    expect([day(kept.term_start), day(kept.term_end)]).toEqual(['2020-01-01', '2099-09-30'])
    // a new start and a changed vote go in ONE correction
    const p = await w.person()
    await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, p.sub, { voting: false })))
    w.kernel.calls.length = 0
    const basis = { kind: 'decision' as const, ref: randomUUID() }
    await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, p.sub, { voting: true, basis, termStart: '2020-02-02' })))
    expect(opsOf()).toEqual(['correctMembership'])
    expect(w.kernel.calls[0]!.body).toEqual({ voting: true, validFrom: '2020-02-02', basis })
  })

  it('a placement that starts in the future is found again: a repeat does not place the person a second time and a changed end corrects it', async () => {
    const u = await w.unit()
    const admin = w.account()
    const sub = w.account()
    const day = (d: Date | null) => (d === null ? null : d.toISOString().slice(0, 10))
    const dates = { termStart: '2099-01-01', termEnd: '2099-06-30' }
    const first = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, dates)))
    expect(opsOf().filter((o) => o === 'startMembership')).toEqual(['startMembership'])
    w.kernel.calls.length = 0
    const again = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, dates)))
    expect(opsOf()).toEqual([])
    expect(again.id).toBe(first.id)
    const moved = await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { ...dates, termEnd: '2099-09-30' })))
    expect(opsOf()).toEqual(['correctMembership'])
    expect([moved.id, day(moved.term_end)]).toEqual([first.id, '2099-09-30'])
    expect(await w.as(admin, () => addOrgUnitMemberIfAbsent(member(u.appUnitId, sub, dates)))).toBe(false)
    expect(opsOf()).toEqual(['correctMembership'])
  })

  it('addOrgUnitMemberIfAbsent places with the given dates and never corrects the dates of an existing row', async () => {
    const u = await w.unit()
    const admin = w.account()
    const sub = w.account()
    expect(await w.as(admin, () => addOrgUnitMemberIfAbsent(member(u.appUnitId, sub, { termStart: '2020-01-01', termEnd: '2099-03-31' })))).toBe(true)
    expect(w.kernel.calls.find((c) => c.op === 'startMembership')!.body).toMatchObject({ validFrom: '2020-01-01', validUntil: '2099-03-31' })
    w.kernel.calls.length = 0
    expect(await w.as(admin, () => addOrgUnitMemberIfAbsent(member(u.appUnitId, sub, { termStart: '2021-01-01', termEnd: '2098-01-01' })))).toBe(false)
    expect(opsOf()).toEqual([])
  })

  it('without a basis the kernel refuses conferring the vote and the refusal surfaces by its code (the port invents none)', async () => {
    const u = await w.unit()
    const p = await w.person()
    await w.as(w.account(), () => addOrgUnitMember(member(u.appUnitId, p.sub, { voting: false })))
    w.kernel.script('correctMembership', { kind: 'problem', status: 422, type: 'basis-required' })
    const err = await w.as(w.account(), () => addOrgUnitMember(member(u.appUnitId, p.sub, { voting: true }))).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'basis_required', status: 422 })
  })

  it('addOrgUnitMemberIfAbsent inserts once and never changes an existing row', async () => {
    const u = await w.unit()
    const sub = w.account()
    const admin = w.account()
    expect(await w.as(admin, () => addOrgUnitMemberIfAbsent(member(u.appUnitId, sub, { voting: false })))).toBe(true)
    w.kernel.calls.length = 0
    expect(await w.as(admin, () => addOrgUnitMemberIfAbsent(member(u.appUnitId, sub, { voting: true, membershipType: 'elected' })))).toBe(false)
    expect(opsOf()).toEqual([])
    expect((await listOrgUnitMembers(u.appUnitId))[0]).toMatchObject({ voting: false, membership_type: 'unelected' })
  })

  it('a removal ends the membership NOW, leaves the realm role as it is in shadow mode, and a repeat is a no-op', async () => {
    const u = await w.unit()
    const sub = w.account()
    const admin = w.account()
    await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { voting: true })))
    w.kernel.calls.length = 0
    await w.as(admin, () => removeOrgUnitMember(u.appUnitId, sub))
    expect(opsOf()).toEqual(['endMembership'])
    expect(w.kernel.calls[0]!.body).toMatchObject({ now: true, endReason: 'removed' })
    expect(await listOrgUnitMembers(u.appUnitId)).toEqual([])
    // legacy never removed the realm role on an unplacement: shadow mode ONLY ADDS
    expect([...(w.realm.held.get(sub) ?? [])]).toEqual(['member'])
    w.kernel.calls.length = 0
    await w.as(admin, () => removeOrgUnitMember(u.appUnitId, sub))
    expect(opsOf()).toEqual([])
  })

  it('a disabled person is placed without being switched on, and gets no realm role by the way', async () => {
    const u = await w.unit()
    const p = await w.person()
    await kernelWrite((tx) => systemWriter(tx).setPersonState(p.personId, 'disabled'))
    await w.as(w.account(), () => addOrgUnitMember(member(u.appUnitId, p.sub, { voting: true })))
    expect(opsOf()).toEqual(['startMembership'])
    const state = (await kernelWrite((tx) => tx`SELECT account_state FROM idt.person WHERE person_id = ${p.personId}`)) as unknown as { account_state: string }[]
    expect(state[0]!.account_state).toBe('disabled')
    expect(w.realm.held.get(p.sub)?.size ?? 0).toBe(0)
  })

  it('an unknown subject and a switched-off account are refused by code before anything is written', async () => {
    const u = await w.unit()
    const admin = w.account()
    const ghost = randomUUID()
    expect(await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, ghost))).catch((e: unknown) => e)).toMatchObject({ code: 'person_unknown', status: 422 })
    const off = w.account(undefined, { enabled: false })
    expect(await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, off))).catch((e: unknown) => e)).toMatchObject({ code: 'account_disabled', status: 422 })
    expect(opsOf()).toEqual([])
  })

  it('a unit the kernel model does not hold is refused by code', async () => {
    const err = await w.as(w.account(), () => addOrgUnitMember(member(randomUUID(), w.account()))).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'unit_not_in_kernel', status: 409 })
  })
})

describe('what a write that was done says when its follow-up fails', () => {
  it('Keycloak down: the placement stands, the failure is reported by code and audited, and a repeat of the call retries the projection', async () => {
    const u = await w.unit()
    const sub = w.account()
    const admin = w.account()
    let down = true
    portDeps.project = async (personId, deps) => {
      if (down) throw new ProjectionError('keycloak_failed', 'down')
      return (await import('./realm-projection')).projectRealmRoles(personId, deps)
    }
    const warnings = await w.as(admin, async () => {
      const row = await addOrgUnitMember(member(u.appUnitId, sub, { voting: true }))
      expect(row.user_keycloak_id).toBe(sub)
      return takeRosterWarnings()
    })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({ code: 'projection_failed', detail: 'keycloak_failed' })
    expect((await listOrgUnitMembers(u.appUnitId)).map((m) => m.user_keycloak_id)).toEqual([sub])
    const entry = (await auditOf('roster.projection.failed')).at(-1)!
    expect(entry.new_value).toBe(`${u.appUnitId}:${warnings[0]!.personId}:keycloak_failed`)
    expect(entry.new_value).not.toContain('@')
    // the next call - the user repeating the same placement - brings the realm in line
    down = false
    await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { voting: true })))
    expect([...(w.realm.held.get(sub) ?? [])]).toEqual(['member'])
  })

  it('sessions_not_ended is asked once more with endSessions; if that fails too it is reported and audited as exactly that code, never as keycloak_failed', async () => {
    const u = await w.unit()
    const admin = w.account()
    const calls: Array<{ endSessions?: boolean }> = []
    portDeps.project = async (_p, deps) => {
      calls.push({ endSessions: deps.endSessions })
      if (calls.length === 1 || calls.length === 2) throw new ProjectionError(calls.length === 1 ? 'sessions_not_ended' : 'keycloak_failed', 'x')
      return undefined
    }
    const warnings = await w.as(admin, async () => {
      await addOrgUnitMember(member(u.appUnitId, w.account(), { voting: true }))
      return takeRosterWarnings()
    })
    expect(calls).toEqual([{ endSessions: undefined }, { endSessions: true }])
    expect(warnings).toMatchObject([{ code: 'projection_failed', detail: 'sessions_not_ended' }])
    expect((await auditOf('roster.projection.failed')).at(-1)!.new_value.endsWith(':sessions_not_ended')).toBe(true)
    // when the second call succeeds the failure is made up for and nothing is reported
    calls.length = 0
    portDeps.project = async (_p, deps) => {
      calls.push({ endSessions: deps.endSessions })
      if (calls.length === 1) throw new ProjectionError('sessions_not_ended', 'x')
      return undefined
    }
    const clean = await w.as(admin, async () => {
      await addOrgUnitMember(member(u.appUnitId, w.account(), { voting: true }))
      return takeRosterWarnings()
    })
    expect(clean).toEqual([])
    expect(calls).toHaveLength(2)
  })
})

describe('the realm role after an unplacement', () => {
  it('in decide mode the last unplacement removes member (and ends the sessions); in shadow mode it never did', async () => {
    const u = await w.unit()
    const sub = w.account()
    const admin = w.account()
    portDeps.projection = { ...portDeps.projection, mode: 'decide' }
    await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { voting: true })))
    expect([...(w.realm.held.get(sub) ?? [])]).toEqual(['member'])
    await w.as(admin, () => removeOrgUnitMember(u.appUnitId, sub))
    expect([...(w.realm.held.get(sub) ?? [])]).toEqual([])
    expect(w.realm.log.logouts).toContain(sub)
  })

  it('a removal that is repeated retries a projection that failed after the first one: the call finds nothing live and still projects', async () => {
    const u = await w.unit()
    const sub = w.account()
    const admin = w.account()
    await w.as(admin, () => addOrgUnitMember(member(u.appUnitId, sub, { voting: true })))
    let calls = 0
    portDeps.project = async () => {
      calls++
      throw new ProjectionError('keycloak_failed', 'down')
    }
    const first = await w.as(admin, async () => {
      await removeOrgUnitMember(u.appUnitId, sub)
      return takeRosterWarnings()
    })
    const second = await w.as(admin, async () => {
      await removeOrgUnitMember(u.appUnitId, sub)
      return takeRosterWarnings()
    })
    expect([calls, first.length, second.length]).toEqual([2, 1, 1])
  })
})

describe('no signed-in request, no kernel write', () => {
  it('the seed, the import and the provisioning call these functions with no request: in kernel mode they throw no_request_context and write nothing', async () => {
    const u = await w.unit()
    const sub = w.account()
    const err = await addOrgUnitMember(member(u.appUnitId, sub)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KernelWriteError)
    expect(err).toMatchObject({ code: 'no_request_context' })
    expect(await addOrgUnitMemberIfAbsent(member(u.appUnitId, sub)).catch((e: unknown) => (e as { code: string }).code)).toBe('no_request_context')
    expect(await removeOrgUnitMember(u.appUnitId, sub).catch((e: unknown) => (e as { code: string }).code)).toBe('no_request_context')
    expect(w.kernel.calls).toEqual([])
    expect(await listOrgUnitMembers(u.appUnitId)).toEqual([])
    expect(await legacyCount('org_unit_members')).toBe(0)
  })

  it('in app mode the same calls work as today, with no request and no kernel', async () => {
    await w.close()
    w = await startPortWorld({ flag: 'app' })
    const unit = await legacy.unit({ name: 'Finanzen' })
    const sub = randomUUID()
    const row = await addOrgUnitMember(member(unit, sub, { voting: false }))
    expect(row).toMatchObject({ org_unit_id: unit, user_keycloak_id: sub, voting: false })
    expect(await addOrgUnitMemberIfAbsent(member(unit, sub))).toBe(false)
    expect((await listOrgUnitMembers(unit)).map((m) => m.user_keycloak_id)).toEqual([sub])
    await removeOrgUnitMember(unit, sub)
    expect(await listOrgUnitMembers(unit)).toEqual([])
    expect(w.kernel.calls).toEqual([])
  })
})

describe('offices', () => {
  async function office(o: { grace?: number } = {}) {
    const u = await w.unit()
    const admin = w.account()
    const role = await w.as(admin, () => createRole({ orgUnitId: u.appUnitId, name: 'Kasse', electionMethod: 'manual', isElected: false, gracePeriodDays: o.grace ?? 14 }))
    return { u, admin, role }
  }

  it('createRole makes a seat of the unit; the port reads it under the seat id', async () => {
    const { u, role } = await office()
    expect(opsOf()).toEqual(['createSeat'])
    expect(w.kernel.calls[0]!.body).toMatchObject({ orgUnitId: u.unitId, title: 'Kasse', seatKind: 'office', fillMode: 'appointment', voting: false, graceDays: 14 })
    expect(role).toMatchObject({ org_unit_id: u.appUnitId, name: 'Kasse', election_method: 'manual', is_elected: false, grace_period_days: 14 })
    expect((await listRoles(u.appUnitId)).map((r) => r.id)).toEqual([role.id])
    expect(await legacyCount('committee_roles')).toBe(0)
  })

  it('createAssignment takes the office up as a tenure and the port reads it as the active assignment (id = the tenure id)', async () => {
    const { admin, role } = await office()
    const holder = w.account()
    const start = new Date('2026-12-01T00:00:00Z')
    const end = new Date('2027-11-30T00:00:00Z')
    const election = randomUUID()
    const a = await w.as(admin, () => createAssignment({ roleId: role.id, userKeycloakId: holder, startDate: start, endDate: end, assignedByKeycloakId: admin, heliosElectionId: election }))
    const call = w.kernel.calls.find((c) => c.op === 'startTenure')!
    expect(call.body).toMatchObject({ startsOn: '2026-12-01', plannedEndOn: '2027-11-30', source: 'election', mandateBeschlussRef: election, basis: { kind: 'election', ref: election } })
    expect(a).toMatchObject({ role_id: role.id, user_keycloak_id: holder, assigned_by_keycloak_id: admin, helios_election_id: election })
    const active = await getActiveAssignment(role.id)
    expect(active).toMatchObject({ id: a.id, user_keycloak_id: holder, status: 'active' })
    expect(await legacyCount('role_assignments')).toBe(0)
  })

  it('a retired office is refused by the port itself, with no kernel write', async () => {
    const { admin, role } = await office()
    await kernelWrite((tx) => tx`UPDATE idt.seat SET state = 'retired', retired_at = now() WHERE seat_id = ${role.id}`)
    const holder = w.account()
    w.kernel.calls.length = 0
    const err = await w.as(admin, () => createAssignment({ roleId: role.id, userKeycloakId: holder, startDate: new Date(), endDate: new Date(Date.now() + 86_400_000), assignedByKeycloakId: admin, heliosElectionId: null })).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'office_retired', status: 409 })
    expect(opsOf()).toEqual([])
    expect(await w.as(admin, () => createAssignment({ roleId: randomUUID(), userKeycloakId: holder, startDate: new Date(), endDate: new Date(), assignedByKeycloakId: admin, heliosElectionId: null })).catch((e: unknown) => (e as { code: string }).code)).toBe('office_unknown')
  })

  it('same_day_restart surfaces as 409', async () => {
    const { admin, role } = await office()
    w.kernel.script('startTenure', { kind: 'problem', status: 409, type: 'same-day-restart' })
    const err = await w.as(admin, () => createAssignment({ roleId: role.id, userKeycloakId: w.account(), startDate: new Date(), endDate: new Date(Date.now() + 86_400_000), assignedByKeycloakId: admin, heliosElectionId: null })).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'same_day_restart', status: 409 })
  })

  it('archiveAssignment ends the tenure NOW by its id - also one without a planned end - and the history reads removed', async () => {
    const { u, admin, role } = await office()
    const holder = w.account()
    const a = await w.as(admin, () => createAssignment({ roleId: role.id, userKeycloakId: holder, startDate: new Date(Date.now() - 86_400_000), endDate: new Date(Date.now() + 300 * 86_400_000), assignedByKeycloakId: admin, heliosElectionId: null }))
    await kernelWrite((tx) => tx`UPDATE idt.tenure SET planned_end_on = NULL WHERE tenure_id = ${a.id}`)
    const live = (await getActiveAssignment(role.id))!
    expect(live.end_date).toBeNull()
    await w.as(admin, () => archiveAssignment(live, 'removed'))
    const end = w.kernel.calls.find((c) => c.op === 'endTenure')!
    expect(end.path).toBe(`/api/v1/tenures/${a.id}/end`)
    expect(end.body).toMatchObject({ now: true, endReason: 'removed' })
    expect(await getActiveAssignment(role.id)).toBeNull()
    expect((await listHistory(u.appUnitId)).map((h) => h.ended_reason)).toEqual(['removed'])
  })

  it('a recall writes the exact recall note as basis, so the history reads recalled; the reason stays in the audit entry, which is written after the kernel answered', async () => {
    const { u, admin, role } = await office()
    const holder = w.account()
    const a = await w.as(admin, () => createAssignment({ roleId: role.id, userKeycloakId: holder, startDate: new Date(Date.now() - 86_400_000), endDate: new Date(Date.now() + 300 * 86_400_000), assignedByKeycloakId: admin, heliosElectionId: null }))
    await w.as(admin, () => revokeMandate(a, 'Beschluss 2026/42', admin, u.appUnitId))
    const end = w.kernel.calls.find((c) => c.op === 'endTenure')!
    expect(end.body).toMatchObject({ now: true, endReason: 'removed', basis: { kind: 'paper', note: 'recalled' } })
    expect((await listHistory(u.appUnitId)).map((h) => h.ended_reason)).toEqual(['recalled'])
    const entries = await auditOf('mandate.revoked')
    expect(entries).toHaveLength(1)
    expect(JSON.parse(entries[0]!.new_value)).toEqual({ assignmentId: a.id, reason: 'Beschluss 2026/42', revokedBy: admin, orgUnitId: u.appUnitId })
  })

  it('the fresh login: giving and ending a privileged office answer STEP_UP_REQUIRED with 401 and requiredLoa 2, and then NOTHING else happens', async () => {
    const { u, admin, role } = await office()
    const holder = w.account()
    const ok = await w.as(admin, () => createAssignment({ roleId: role.id, userKeycloakId: holder, startDate: new Date(Date.now() - 86_400_000), endDate: new Date(Date.now() + 300 * 86_400_000), assignedByKeycloakId: admin, heliosElectionId: null }))
    w.kernel.stepUp = true
    w.kernel.calls.length = 0
    const audits = (await auditOf('mandate.revoked')).length
    const holders2 = w.account()
    const assign = await w.as(admin, () => createAssignment({ roleId: role.id, userKeycloakId: holders2, startDate: new Date(), endDate: new Date(Date.now() + 86_400_000), assignedByKeycloakId: admin, heliosElectionId: null })).catch((e: unknown) => e)
    const archive = await w.as(admin, () => archiveAssignment(ok, 'removed')).catch((e: unknown) => e)
    const recall = await w.as(admin, () => revokeMandate(ok, 'Beschluss 1', admin, u.appUnitId)).catch((e: unknown) => e)
    for (const err of [assign, archive, recall]) {
      expect(err).toBeInstanceOf(KernelWriteError)
      expect(err).toMatchObject({ code: 'STEP_UP_REQUIRED', status: 401 })
      expect(kernelWriteErrorBody(err as KernelWriteError)).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
      const res = rosterWriteErrorResponse(err)!
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    }
    // no audit entry of success, the held office is still held, no row on the legacy side, no fallback to the system writer
    expect(await auditOf('mandate.revoked')).toHaveLength(audits)
    expect((await getActiveAssignment(role.id))?.id).toBe(ok.id)
    expect(await legacyCount('role_assignments')).toBe(0)
    expect(await legacyCount('role_assignment_history')).toBe(0)
    expect(opsOf().filter((o) => o !== 'ensurePerson')).toEqual(['startTenure', 'endTenure', 'endTenure'])
    expect(takeRosterWarnings()).toEqual([])
  })

  it('an erased holder still HOLDS the office: it reads as held, not vacant', async () => {
    const { u, role } = await office()
    await kernelWrite(async (tx) => {
      const sw = systemWriter(tx)
      const erased = await sw.ensureErasedPlaceholder()
      await sw.startTenure({ bodyId: u.bodyId, seatId: role.id, personId: erased, startsOn: '2026-01-01', plannedEndOn: '2999-01-01' })
    })
    const held = await getActiveAssignment(role.id)
    expect(held).not.toBeNull()
    expect(held!.user_keycloak_id).toBe('erased')
  })
})

describe('scheduleNotifications', () => {
  const assignment = (end: Date | null) => ({ id: randomUUID(), role_id: randomUUID(), user_keycloak_id: 'holder', start_date: new Date(), end_date: end, status: 'active' as const, assigned_by_keycloak_id: 'admin', helios_election_id: null, created_at: new Date() })

  it('kernel mode: nothing is written, one log line without personal data, no request needed', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const before = await legacyCount('scheduled_notifications')
    await scheduleNotifications(assignment(new Date(Date.now() + 90 * 86_400_000)), ['someone@example.org', 'other-subject'])
    expect(await legacyCount('scheduled_notifications')).toBe(before)
    const lines = info.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('[roster]'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain('someone')
    expect(lines[0]).not.toContain('other-subject')
  })

  it('app mode schedules as today: three reminders and the expiry per recipient', async () => {
    await w.close()
    w = await startPortWorld({ flag: 'app' })
    const unit = await legacy.unit({ name: 'Finanzen' })
    const seat = await legacy.seat({ unit, name: 'Kasse' })
    const sub = randomUUID()
    const id = await legacy.assignment({ seat, sub })
    const before = await legacyCount('scheduled_notifications')
    await scheduleNotifications({ ...assignment(new Date(Date.now() + 90 * 86_400_000)), id }, [sub, 'second'])
    expect(await legacyCount('scheduled_notifications')).toBe(before + 8)
  })
})
