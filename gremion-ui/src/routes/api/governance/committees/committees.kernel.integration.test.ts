// The committee API in KERNEL mode (user management, U10b): real handlers, a real database, a stand-in kernel API on a socket that writes the kernel
// model and records every request. Only two doubles stand in the rights: can() answers from a set of (person, right, scope) grants, so a committee
// admin with no realm role can be tried against another committee, and Keycloak (a fake client).
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '$lib/server/db'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import { addOrgUnitMember, listOrgUnitMembers } from '$lib/server/governance/org-units-db'
import { getRollout, resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { kernelRead } from '$lib/server/roster/kernel-read'
import { unitIdFor } from '$lib/server/roster/ids'
import { createCommittee } from '$lib/server/roster/unit-writer'
import { kernelWrite, systemWriter } from '$lib/server/roster/system-writer'
import { getResources } from '$lib/server/governance/provisioning/ledger'
import { startPortWorld, tokenFor, type PortWorld } from '$lib/server/roster/testing/port-world'

const h = vi.hoisted(() => ({
  grants: new Set<string>(),
  // a test can make the teardown fail, or let the activation of the removal rows "crash"
  deprovision: null as null | ((unitId: string) => Promise<{ subsystems: { status: string }[] }>),
  provision: null as null | ((unitId: string) => Promise<unknown>),
  activate: null as null | ((ids: readonly string[]) => Promise<void>),
}))

vi.mock('$lib/rights/can', () => {
  const holds = async (u: { id: string }, right: string, scope: unknown) => h.grants.has(`${u.id}|${right}|${typeof scope === 'object' && scope !== null ? (scope as { unit: string }).unit : String(scope)}`)
  return { canStrict: holds, can: holds, isVoting: async () => false, holdsOffice: async () => false }
})
// the role-group resolver a module registers: one office title carries customer-wide groups
vi.mock('$lib/server/modules/runtime-registry', async (orig) => ({
  ...(await orig<typeof import('$lib/server/modules/runtime-registry')>()),
  resolveRoleGroupGrants: (name: string) => (name === 'Mapped Title' ? ['ref-example'] : []),
}))
vi.mock('$lib/server/keycloak-admin', async (orig) => {
  const real = await orig<typeof import('$lib/server/keycloak-admin')>()
  const kc = { listGroups: async () => [], getUser: async () => ({ id: 'x', firstName: 'A', lastName: 'B', username: 'u', email: 'a@example.org', enabled: true }) }
  return { ...real, getKeycloakAdminClientForCurrentTenant: () => kc, getKeycloakAdminClient: () => kc }
})
vi.mock('$lib/server/governance/role-group-reconcile', () => ({ reconcileUserRoleGroups: vi.fn(async () => undefined) }))
vi.mock('$lib/server/governance/provisioning/orchestrator', async (orig) => {
  const real = await orig<typeof import('$lib/server/governance/provisioning/orchestrator')>()
  return {
    ...real,
    deprovisionOrgUnit: (id: string, a?: never) => (h.deprovision ? h.deprovision(id) : real.deprovisionOrgUnit(id, a)),
    // the external services are not the subject here: a pass over a new unit reports ok
    provisionOrgUnit: async (id: string) => ({ orgUnitId: id, overall: 'ok', subsystems: [] }),
  }
})
vi.mock('$lib/server/governance/provisioning/member-remove-guard', async (orig) => {
  const real = await orig<typeof import('$lib/server/governance/provisioning/member-remove-guard')>()
  return { ...real, activateRemoveOps: (ids: readonly string[]) => (h.activate ? h.activate(ids) : real.activateRemoveOps(ids)) }
})

import { PATCH, DELETE, GET as detailGET } from './[id]/+server'
import { POST as membersPOST } from './[id]/members/+server'
import { DELETE as memberDELETE } from './[id]/members/[userId]/+server'
import { POST as assignPOST } from './[id]/roles/[roleId]/assign/+server'
import { POST as rolesPOST } from './[id]/roles/+server'
import { POST as committeesPOST } from './+server'
import { POST as groupsPOST } from '../../groups/+server'

let w: PortWorld
beforeEach(async () => {
  w = await startPortWorld()
  h.grants.clear()
  h.deprovision = null
  h.provision = null
  h.activate = null
}, 120_000)
afterEach(async () => {
  await w.close()
})
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag`
})

const ev = (sub: string, params: Record<string, string>, body?: unknown, method = 'POST') =>
  ({
    params,
    request: new Request('http://x.test/api', body === undefined || method === 'GET' ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    locals: { user: { id: sub, roles: [], groups: [], signInAt: Math.floor(Date.now() / 1000) }, auth: async () => ({ user: { id: sub, roles: [], groups: [], email: 'x@example.org', name: 'x' } }) },
  }) as never
const grant = (sub: string, right: string, scope: string) => h.grants.add(`${sub}|${right}|${scope}`)
const run = <T>(sub: string, fn: () => T | Promise<T>) => w.as(sub, async () => fn())
const body = async (res: Response) => (await res.json()) as Record<string, unknown>
const ops = () => w.kernel.calls.map((c) => c.op)
const input = (o: Record<string, unknown> = {}) => ({ name: `Gremium ${randomUUID().slice(0, 8)}`, description: null, parentId: null, kind: 'council', visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false, ...o }) as never

/** a unit with its kernel counterpart, made by the committee writer as the admin */
async function unit(admin: string, o: Record<string, unknown> = {}) {
  return run(admin, () => createCommittee(input(o)))
}
const auditSince = async (floor: number, field: string) =>
  (await getDb()<{ user_id: string; new_value: string }[]>`SELECT user_id, new_value FROM audit_log WHERE field = ${field} AND id > ${floor} ORDER BY id`) as { user_id: string; new_value: string }[]
const auditFloor = async () => Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM audit_log`) as unknown as { m: number }[])[0]!.m)
const idtState = (id: string) => kernelRead(async (tx) => (await tx<{ state: string; name: string; parent: string | null }[]>`SELECT state, name, parent_org_unit_id::text AS parent FROM idt.org_unit WHERE org_unit_id = ${id}::uuid OR app_unit_id = ${id}::uuid`) as { state: string; name: string; parent: string | null }[])
const opsOf = async (unitId: string) => (await getDb()<{ user_keycloak_id: string; subsystem: string; due: boolean; status: string }[]>`SELECT user_keycloak_id, subsystem, (next_attempt_at IS NULL OR next_attempt_at <= now()) AS due, status FROM provisioning_member_ops WHERE org_unit_id = ${unitId}::uuid ORDER BY created_at`) as { user_keycloak_id: string; subsystem: string; due: boolean; status: string }[]
async function resource(unitId: string, subsystem: 'keycloak' | 'matrix' | 'nextcloud') {
  await getDb()`INSERT INTO provisioning_resources (org_unit_id, subsystem, external_id, status) VALUES (${unitId}::uuid, ${subsystem}, ${'ext-' + subsystem}, 'ok') ON CONFLICT (org_unit_id, subsystem) DO UPDATE SET external_id = EXCLUDED.external_id, status = 'ok'`
}

describe('members: a committee admin with no realm role, in his own committee only', () => {
  it('adds a member (201) with the actor token on the kernel call; the other committee is 403 and no kernel call is made; the audit has ids only', async () => {
    const admin = w.account()
    const a = await unit(admin)
    const b = await unit(admin)
    const sub = w.account()
    const floor = await auditFloor()
    grant(admin, 'idt.membership.manage', a.id)
    w.kernel.calls.length = 0
    const res = await run(admin, () => membersPOST(ev(admin, { id: a.id }, { userKeycloakId: sub, membershipType: 'unelected', voting: false })))
    expect(res.status).toBe(201)
    const start = w.kernel.calls.find((c) => c.op === 'startMembership')!
    expect(start.headers.authorization).toBe(`Bearer ${tokenFor(admin)}`)
    expect((await listOrgUnitMembers(a.id)).map((m) => m.user_keycloak_id)).toEqual([sub])
    expect((await auditSince(floor, 'member.place')).map((r) => [r.user_id, r.new_value])).toEqual([[admin, `${a.id}:${sub}:ok`]])
    // the other committee: unit_scope, nothing is called
    w.kernel.calls.length = 0
    const other = await run(admin, () => membersPOST(ev(admin, { id: b.id }, { userKeycloakId: sub, voting: false })))
    expect(other.status).toBe(403)
    expect(w.kernel.calls).toEqual([])
  })

  it('kernel mode needs the vote on purpose (voting_required), a term that ended before today is refused (term_end_past); app mode keeps the old behaviour', async () => {
    const admin = w.account()
    const a = await unit(admin)
    grant(admin, 'idt.membership.manage', a.id)
    const sub = w.account()
    const missing = await run(admin, () => membersPOST(ev(admin, { id: a.id }, { userKeycloakId: sub })))
    expect(missing.status).toBe(422)
    expect(await body(missing)).toMatchObject({ code: 'voting_required' })
    const past = await run(admin, () => membersPOST(ev(admin, { id: a.id }, { userKeycloakId: sub, voting: false, termEnd: '2020-01-01' })))
    expect(past.status).toBe(422)
    expect(await body(past)).toMatchObject({ code: 'term_end_past' })
    expect(await listOrgUnitMembers(a.id)).toEqual([])
    expect(w.kernel.calls.filter((c) => c.op === 'startMembership')).toEqual([])
  })

  it('the vote given to an existing member names its basis (basis_required passes through), and the warning term_end_kept says that a stored end stays', async () => {
    const admin = w.account()
    const a = await unit(admin)
    grant(admin, 'idt.membership.manage', a.id)
    const sub = w.account()
    const future = new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10)
    expect((await run(admin, () => membersPOST(ev(admin, { id: a.id }, { userKeycloakId: sub, voting: false, termEnd: future })))).status).toBe(201)
    // no end given for a member who has one: the stored end stays, said as a warning
    const again = await run(admin, () => membersPOST(ev(admin, { id: a.id }, { userKeycloakId: sub, voting: false })))
    expect(again.status).toBe(201)
    expect(await body(again)).toMatchObject({ warnings: [{ code: 'term_end_kept', detail: 'membership' }] })
    // the vote without a basis: the kernel's 422 reaches the caller (the stand-in kernel is told to say it)
    w.kernel.script('correctMembership', { kind: 'problem', status: 422, type: 'basis-required' })
    const vote = await run(admin, () => membersPOST(ev(admin, { id: a.id }, { userKeycloakId: sub, voting: true })))
    expect(vote.status).toBe(422)
    expect(await body(vote)).toMatchObject({ code: 'basis_required' })
  })
})

describe('members/[userId] DELETE in kernel mode', () => {
  it('ends the membership through the kernel with the ACTOR token (never the system writer); the removal rows are written first and made due after the end', async () => {
    const admin = w.account()
    const a = await unit(admin)
    await resource(a.id, 'matrix')
    const sub = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    grant(admin, 'idt.membership.manage', a.id)
    const floor = await auditFloor()
    w.kernel.calls.length = 0
    await run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))
    const end = w.kernel.calls.find((c) => c.op === 'endMembership')!
    expect(end.headers.authorization).toBe(`Bearer ${tokenFor(admin)}`)
    expect(end.body).toMatchObject({ now: true })
    expect(await listOrgUnitMembers(a.id)).toEqual([])
    expect((await opsOf(a.id)).map((o) => [o.user_keycloak_id, o.subsystem])).toEqual([[sub, 'matrix']])
    expect((await auditSince(floor, 'member.unplace')).map((r) => r.new_value.startsWith(`${a.id}:${sub}:`))).toEqual([true])
  })

  it('an actor without the right: 403, nothing is ended and nothing is written; the kernel refusing (unit_scope) leaves the membership and drops the rows', async () => {
    const admin = w.account()
    const a = await unit(admin)
    await resource(a.id, 'matrix')
    const sub = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    w.kernel.calls.length = 0
    expect((await run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))).status).toBe(403)
    expect(w.kernel.calls).toEqual([])
    grant(admin, 'idt.membership.manage', a.id)
    w.kernel.script('endMembership', { kind: 'problem', status: 403, type: 'unit-scope' })
    const res = await run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))
    expect(res.status).toBe(403)
    expect(await body(res)).toMatchObject({ code: 'unit_scope' })
    expect((await listOrgUnitMembers(a.id)).map((m) => m.user_keycloak_id)).toEqual([sub])
    expect(await opsOf(a.id)).toEqual([])
  })

  it('an unknown outcome keeps the dormant rows (they wake by themselves) and says outcomeUnknown; the dormant rows are not due yet', async () => {
    const admin = w.account()
    const a = await unit(admin)
    await resource(a.id, 'matrix')
    const sub = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    grant(admin, 'idt.membership.manage', a.id)
    w.kernel.script('endMembership', { kind: 'problem', status: 500, type: 'internal' })
    const res = await run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))
    expect(res.status).toBe(500)
    expect(await body(res)).toMatchObject({ outcomeUnknown: true })
    const rows = await opsOf(a.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.due).toBe(false)
  })

  it('a 503 customer-unavailable after the kernel committed the end (a connection lost at the commit) proves nothing: the membership is ended and the dormant rows STAY (they wake by themselves)', async () => {
    const admin = w.account()
    const a = await unit(admin)
    await resource(a.id, 'matrix')
    const sub = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    grant(admin, 'idt.membership.manage', a.id)
    w.kernel.script('endMembership', { kind: 'commit_then_problem', status: 503, type: 'customer-unavailable' })
    const res = await run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))
    expect(res.status).toBe(503)
    expect(await listOrgUnitMembers(a.id)).toEqual([])
    const rows = await opsOf(a.id)
    expect(rows.map((o) => [o.user_keycloak_id, o.subsystem, o.due])).toEqual([[sub, 'matrix', false]])
  })

  it('two placements of the person: the first end was made and the second is refused: part of the removal is done, so the rows stay and the answer says outcomeUnknown', async () => {
    const admin = w.account()
    const a = await unit(admin)
    await resource(a.id, 'matrix')
    const sub = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    // a second live placement of another kind (the database allows one per kind)
    const ids = await kernelRead(async (tx) => (await tx<{ body_id: string; org_unit_id: string; person_id: string }[]>`
      SELECT u.body_id::text, u.org_unit_id::text, p.person_id::text FROM idt.org_unit u, idt.person p WHERE u.app_unit_id = ${a.id}::uuid AND p.idp_subject = ${sub}`) as { body_id: string; org_unit_id: string; person_id: string }[])
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    await kernelWrite((tx) => systemWriter(tx).startMembership({ bodyId: ids[0]!.body_id, unitId: ids[0]!.org_unit_id, personId: ids[0]!.person_id, kind: 'initiative_member', voting: true, validFrom: yesterday, source: 'admin' }))
    grant(admin, 'idt.membership.manage', a.id)
    w.kernel.calls.length = 0
    w.kernel.script('endMembership', { kind: 'pass' })
    w.kernel.script('endMembership', { kind: 'problem', status: 403, type: 'unit-scope' })
    const res = await run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))
    expect(ops().filter((o) => o === 'endMembership')).toHaveLength(2)
    expect(await body(res)).toMatchObject({ outcomeUnknown: true })
    expect((await opsOf(a.id)).map((o) => o.due)).toEqual([false])
  })

  it('the process dies between the end and the activation: the rows are dormant, the membership is ended; once they wake, the worker removes the person; a repeat enqueues again and answers ok', async () => {
    const admin = w.account()
    const a = await unit(admin)
    await resource(a.id, 'matrix')
    const sub = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    grant(admin, 'idt.membership.manage', a.id)
    // the request stops at the activation and never gets further while the state is looked at: what a dead process leaves behind
    let reached!: () => void
    let die!: (e: Error) => void
    const atActivation = new Promise<void>((r) => (reached = r))
    h.activate = () =>
      new Promise<void>((_, reject) => {
        die = reject
        reached()
      })
    const stopped = run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))
    await atActivation
    expect(await listOrgUnitMembers(a.id)).toEqual([])
    expect((await opsOf(a.id)).map((o) => o.due)).toEqual([false])
    // let the stopped request go (it holds the unit's in-process lock, which a dead process would not)
    die(new Error('process died'))
    await stopped
    // the rows wake up: the worker's drain finds the person no longer placed and removes it from the resource
    await getDb()`UPDATE provisioning_member_ops SET next_attempt_at = now() - interval '1 second' WHERE org_unit_id = ${a.id}::uuid`
    const removed: string[] = []
    const { drainDueMemberOps } = await import('$lib/server/governance/provisioning/worker')
    await run(admin, () => drainDueMemberOps({ matrix: { removeMember: async (_e: string, u: string) => void removed.push(u) } } as never))
    expect(removed).toEqual([sub])
    // the repeat for a person whose membership already ended still enqueues the removal and answers ok
    h.activate = null
    const before = (await opsOf(a.id)).length
    const again = await run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))
    expect([200, 207]).toContain(again.status)
    expect((await opsOf(a.id)).length).toBe(before + 1)
  })
})

describe('a removal whose rows cannot be made due', () => {
  it('is still answered as done: the failure is logged (activate_failed), the fan-out and the audit entry follow', async () => {
    const admin = w.account()
    const a = await unit(admin)
    await resource(a.id, 'matrix')
    const sub = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: sub, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    grant(admin, 'idt.membership.manage', a.id)
    h.activate = async () => {
      throw new Error('the outbox is not reachable')
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const floor = await auditFloor()
    const res = await run(admin, () => memberDELETE(ev(admin, { id: a.id, userId: sub }, undefined, 'DELETE')))
    // the test has no matrix adapter, so the fan-out reports that subsystem: a 207 with the report, never an error
    expect([200, 207]).toContain(res.status)
    expect(log.mock.calls.flat().join(' ')).toContain('activate_failed')
    log.mockRestore()
    expect(await listOrgUnitMembers(a.id)).toEqual([])
    expect((await auditSince(floor, 'member.unplace')).map((r) => r.user_id)).toEqual([admin])
    expect((await opsOf(a.id)).map((o) => o.due)).toEqual([false])
  })
})

describe('assign in kernel mode', () => {
  async function office() {
    const admin = w.account()
    const a = await unit(admin)
    grant(admin, 'idt.membership.manage', a.id)
    grant(admin, 'idt.role.manage', a.id)
    const role = await run(admin, async () => (await body(await rolesPOST(ev(admin, { id: a.id }, { name: 'Kasse', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 })))).data as { id: string })
    return { admin, a, role }
  }
  const addMember = (admin: string, unitId: string, sub: string, type: 'elected' | 'unelected' = 'unelected') =>
    run(admin, () => addOrgUnitMember({ orgUnitId: unitId, userKeycloakId: sub, membershipType: type, termStart: null, termEnd: null, voting: type === 'elected' }))
  const dates = () => ({ startDate: new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10), endDate: new Date(Date.now() + 300 * 86_400_000).toISOString().slice(0, 10) })

  it('a hand-over that starts on a later day is audited as scheduled: the holder before is still in office', async () => {
    const { admin, a, role } = await office()
    const [holder, next] = [w.account(), w.account()]
    await addMember(admin, a.id, holder)
    await addMember(admin, a.id, next)
    expect((await run(admin, () => assignPOST(ev(admin, { id: a.id, roleId: role.id }, { userKeycloakId: holder, ...dates() })))).status).toBe(201)
    const floor = await auditFloor()
    const later = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10)
    expect((await run(admin, () => assignPOST(ev(admin, { id: a.id, roleId: role.id }, { userKeycloakId: next, startDate: later, endDate: dates().endDate })))).status).toBe(201)
    expect((await auditSince(floor, 'office.end')).map((r) => r.new_value)).toEqual([`${a.id}:${role.id}:${holder}:scheduled`])
  })

  it('a committee admin gives the office in his own committee (201) and not in another one (403)', async () => {
    const { admin, a, role } = await office()
    const holder = w.account()
    await addMember(admin, a.id, holder)
    const floor = await auditFloor()
    const res = await run(admin, () => assignPOST(ev(admin, { id: a.id, roleId: role.id }, { userKeycloakId: holder, ...dates() })))
    expect(res.status).toBe(201)
    expect((await auditSince(floor, 'office.assign')).map((r) => r.new_value)).toEqual([`${a.id}:${role.id}:${holder}:ok`])
    const b = await unit(admin)
    const denied = await run(admin, () => assignPOST(ev(admin, { id: b.id, roleId: role.id }, { userKeycloakId: holder, ...dates() })))
    expect(denied.status).toBe(403)
  })

  it('a fresh login is required: 401 { error: STEP_UP_REQUIRED, requiredLoa: 2 }, no audit entry, the old holder stays, and the repeat with the new token works', async () => {
    const { admin, a, role } = await office()
    const first = w.account()
    const second = w.account()
    await addMember(admin, a.id, first)
    await addMember(admin, a.id, second)
    expect((await run(admin, () => assignPOST(ev(admin, { id: a.id, roleId: role.id }, { userKeycloakId: first, ...dates() })))).status).toBe(201)
    const floor = await auditFloor()
    w.kernel.stepUp = true
    const res = await run(admin, () => assignPOST(ev(admin, { id: a.id, roleId: role.id }, { userKeycloakId: second, ...dates(), startDate: new Date().toISOString().slice(0, 10) })))
    expect(res.status).toBe(401)
    expect(await body(res)).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    expect(await auditSince(floor, 'office.assign')).toEqual([])
    w.kernel.stepUp = false
    expect((await run(admin, () => assignPOST(ev(admin, { id: a.id, roleId: role.id }, { userKeycloakId: second, ...dates(), startDate: new Date().toISOString().slice(0, 10) })))).status).toBe(201)
  })

  it('a holder who is no member is refused before any kernel write', async () => {
    const { admin, a, role } = await office()
    w.kernel.calls.length = 0
    const res = await run(admin, () => assignPOST(ev(admin, { id: a.id, roleId: role.id }, { userKeycloakId: w.account(), ...dates() })))
    expect(res.status).toBe(422)
    expect(await body(res)).toMatchObject({ code: 'holder_not_member' })
    expect(ops()).not.toContain('startTenure')
  })
})

describe('PATCH rename and move in kernel mode', () => {
  it('a rename writes the kernel first, then the mirror; description and visibility never call the kernel', async () => {
    const admin = w.account()
    const a = await unit(admin)
    grant(admin, 'idt.structure.manage', a.id)
    w.kernel.calls.length = 0
    const res = await run(admin, () => PATCH(ev(admin, { id: a.id }, { name: 'Neuer Name' }, 'PATCH')))
    expect(res.status).toBe(200)
    expect(ops()).toEqual(['updateOrgUnit'])
    expect(w.kernel.calls[0]!.headers.authorization).toBe(`Bearer ${tokenFor(admin)}`)
    expect((await idtState(a.id))[0]!.name).toBe('Neuer Name')
    expect((await getOrgUnit(a.id))!.name).toBe('Neuer Name')
    w.kernel.calls.length = 0
    expect((await run(admin, () => PATCH(ev(admin, { id: a.id }, { description: 'x', visibility: 'committee_only' }, 'PATCH')))).status).toBe(200)
    expect(w.kernel.calls).toEqual([])
  })

  it('a body admin of ANOTHER committee is 403', async () => {
    const admin = w.account()
    const a = await unit(admin)
    const b = await unit(admin)
    grant(admin, 'idt.structure.manage', b.id)
    expect((await run(admin, () => PATCH(ev(admin, { id: a.id }, { name: 'X' }, 'PATCH')))).status).toBe(403)
  })

  it('the mirror fails after the kernel accepted: a stable code says so, and the same PATCH again completes it without asking the kernel twice', async () => {
    const admin = w.account()
    const a = await unit(admin)
    grant(admin, 'idt.structure.manage', a.id)
    // the anchor mirror cannot be written: the row is locked by another transaction... here: a trigger that refuses once
    await getDb().unsafe(`CREATE TABLE IF NOT EXISTS u10b_mirror_fail (id uuid PRIMARY KEY)`)
    await getDb().unsafe(`CREATE OR REPLACE FUNCTION u10b_mirror_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS (SELECT 1 FROM u10b_mirror_fail WHERE id = NEW.id) THEN RAISE EXCEPTION 'u10b scripted mirror failure'; END IF; RETURN NEW; END $$`)
    await getDb().unsafe(`DROP TRIGGER IF EXISTS u10b_mirror_trg ON org_units`)
    await getDb().unsafe(`CREATE TRIGGER u10b_mirror_trg BEFORE UPDATE OF name ON org_units FOR EACH ROW EXECUTE FUNCTION u10b_mirror_refuse()`)
    try {
      await getDb()`INSERT INTO u10b_mirror_fail (id) VALUES (${a.id}::uuid)`
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      const res = await run(admin, () => PATCH(ev(admin, { id: a.id }, { name: 'Umbenannt' }, 'PATCH')))
      // the cause is logged by its class and code, never its message
      expect(log.mock.calls.flat().join(' ')).toContain('mirror_write_failed, PostgresError P0001')
      expect(log.mock.calls.flat().join(' ')).not.toContain('scripted mirror failure')
      log.mockRestore()
      expect(res.status).toBe(502)
      expect(await body(res)).toMatchObject({ code: 'mirror_write_failed', retryable: true })
      expect((await idtState(a.id))[0]!.name).toBe('Umbenannt')
      expect((await getOrgUnit(a.id))!.name).not.toBe('Umbenannt')
      await getDb()`DELETE FROM u10b_mirror_fail WHERE id = ${a.id}::uuid`
      w.kernel.calls.length = 0
      const again = await run(admin, () => PATCH(ev(admin, { id: a.id }, { name: 'Umbenannt' }, 'PATCH')))
      expect(again.status).toBe(200)
      expect(w.kernel.calls).toEqual([])
      expect((await getOrgUnit(a.id))!.name).toBe('Umbenannt')
    } finally {
      await getDb().unsafe(`DROP TRIGGER IF EXISTS u10b_mirror_trg ON org_units`)
      await getDb().unsafe(`DROP FUNCTION IF EXISTS u10b_mirror_refuse()`)
      await getDb().unsafe(`DROP TABLE IF EXISTS u10b_mirror_fail`)
    }
  })

  it('a move: kernel first, then the mirror; a cycle, another body and a root are refused with stable codes and write nothing', async () => {
    const admin = w.account()
    const council = await unit(admin, { kind: 'council' })
    const x = await unit(admin, { kind: 'committee', parentId: council.id })
    const y = await unit(admin, { kind: 'committee', parentId: council.id })
    const z = await unit(admin, { kind: 'committee', parentId: x.id })
    const otherCouncil = await unit(admin, { kind: 'council' })
    for (const u of [x, y, z]) grant(admin, 'idt.structure.manage', u.id)
    w.kernel.calls.length = 0
    expect((await run(admin, () => PATCH(ev(admin, { id: z.id }, { parentId: y.id }, 'PATCH')))).status).toBe(200)
    expect(ops()).toEqual(['updateOrgUnit'])
    expect((await getOrgUnit(z.id))!.parent_id).toBe(y.id)
    expect((await idtState(z.id))[0]!.parent).toBe((await idtState(y.id)) ? (await kernelRead(async (tx) => ((await tx`SELECT org_unit_id::text AS id FROM idt.org_unit WHERE app_unit_id = ${y.id}::uuid`) as unknown as { id: string }[])[0]!.id)) : '')
    w.kernel.calls.length = 0
    // a cycle: x under its own child z
    const cycle = await run(admin, () => PATCH(ev(admin, { id: y.id }, { parentId: z.id }, 'PATCH')))
    expect(cycle.status).toBe(409)
    expect(await body(cycle)).toMatchObject({ code: 'org_unit_cycle' })
    // another body
    const other = await run(admin, () => PATCH(ev(admin, { id: x.id }, { parentId: otherCouncil.id }, 'PATCH')))
    expect(other.status).toBe(409)
    expect(await body(other)).toMatchObject({ code: 'parent_other_body' })
    // a root for a unit that has a parent
    const root = await run(admin, () => PATCH(ev(admin, { id: x.id }, { parentId: null }, 'PATCH')))
    expect([400, 409]).toContain(root.status)
    expect(w.kernel.calls).toEqual([])
    expect((await getOrgUnit(x.id))!.parent_id).toBe(council.id)
  })

  it('app mode: a parent change is refused (409 roster_not_cut_over), the rest of the PATCH works as before', async () => {
    await w.close()
    w = await startPortWorld({ flag: 'app' })
    const sub = w.account()
    const { createOrgUnit } = await import('$lib/server/governance/org-units-db')
    const u = await createOrgUnit({ name: 'Alt', description: null, parentId: null, kind: 'council', visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false })
    h.grants.clear()
    const res = await run(sub, () => PATCH({ ...(ev(sub, { id: u.id }, { parentId: randomUUID() }, 'PATCH') as object), locals: { auth: async () => ({ user: { id: sub, roles: ['council-admin'], groups: [] } }) } } as never))
    expect(res.status).toBe(409)
    expect(await body(res)).toMatchObject({ code: 'roster_not_cut_over' })
    const ok = await run(sub, () => PATCH({ ...(ev(sub, { id: u.id }, { name: 'Neu' }, 'PATCH') as object), locals: { auth: async () => ({ user: { id: sub, roles: ['council-admin'], groups: [] } }) } } as never))
    expect(ok.status).toBe(200)
    expect(w.kernel.calls).toEqual([])
  })
})

const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

/** A person in an office of the unit whose term (no grace) ran out long ago without being closed; answers their subject. */
async function lapsedOfficeIn(appUnitId: string): Promise<string> {
  const person = await w.person()
  const at = (await unitIdFor(appUnitId))!
  await kernelWrite(async (tx) => {
    const writer = systemWriter(tx)
    const { seatId } = await writer.upsertSeat({ appSeatId: null, bodyId: at.bodyId, unitId: at.orgUnitId, title: 'Past office', fillMode: 'appointment', graceDays: 0, roleKey: null })
    await writer.startTenure({ bodyId: at.bodyId, seatId, personId: person.personId, startsOn: daysFromNow(-100), plannedEndOn: daysFromNow(-60) })
  })
  return person.sub
}

describe('DELETE of a committee in kernel mode: every refusal comes before the first destruction', () => {
  async function deletable(withMember = false) {
    const admin = w.account()
    const a = await unit(admin)
    grant(admin, 'idt.structure.manage', a.id)
    await resource(a.id, 'keycloak')
    await resource(a.id, 'matrix')
    // an office whose term and grace ran out and that was never closed: nobody holds it, so it blocks nothing, but the archive ends the row
    const former = withMember ? await lapsedOfficeIn(a.id) : null
    return { admin, a, former }
  }
  const del = (admin: string, id: string) => run(admin, () => DELETE(ev(admin, { id }, undefined, 'DELETE')))

  it('the order: the archive comes after the anchor delete is made and BEFORE the teardown; a clean run ends with the anchor gone, the kernel unit archived and the rows due', async () => {
    const { admin, a, former } = await deletable(true)
    const order: string[] = []
    h.deprovision = async () => {
      order.push(`teardown:archived=${(await idtState(a.id))[0]!.state === 'archived'}`)
      return { subsystems: [{ status: 'ok' }] }
    }
    const res = await del(admin, a.id)
    expect(res.status).toBe(200)
    expect(order).toEqual(['teardown:archived=true'])
    expect(await getOrgUnit(a.id)).toBeNull()
    expect((await idtState(a.id))[0]!.state).toBe('archived')
    expect(former).not.toBeNull()
  })

  it('a placement booked for a later day blocks the delete as in app mode: 409, no kernel call', async () => {
    const { admin, a } = await deletable()
    const later = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: later, membershipType: 'unelected', termStart: daysFromNow(30), termEnd: null, voting: false }))
    w.kernel.calls.length = 0
    expect((await del(admin, a.id)).status).toBe(409)
    expect(w.kernel.calls).toEqual([])
    expect(await getOrgUnit(a.id)).not.toBeNull()
  })

  it('a live member blocks the delete as in app mode: 409, no kernel call, nothing archived, no rows left behind', async () => {
    const { admin, a } = await deletable()
    const live = w.account()
    await run(admin, () => addOrgUnitMember({ orgUnitId: a.id, userKeycloakId: live, membershipType: 'unelected', termStart: null, termEnd: null, voting: false }))
    w.kernel.calls.length = 0
    const res = await del(admin, a.id)
    expect(res.status).toBe(409)
    expect(w.kernel.calls).toEqual([])
    expect(await getOrgUnit(a.id)).not.toBeNull()
    expect(await opsOf(a.id)).toEqual([])
  })

  it('the kernel refuses the archive (403, a fresh login 401): the anchor stays, the unit stays active, the dormant rows are dropped, nothing external was touched', async () => {
    const { admin, a } = await deletable(true)
    let torn = false
    h.deprovision = async () => {
      torn = true
      return { subsystems: [] }
    }
    // the dormant rows exist while the kernel is being asked
    let seenDuring: number | null = null
    let arrived!: () => void
    const reached = new Promise<void>((r) => (arrived = r))
    let open!: () => void
    const wait = new Promise<void>((r) => (open = r))
    w.kernel.script('updateOrgUnit', { kind: 'gate', arrived, wait, afterGate: { kind: 'problem', status: 403, type: 'unit-scope' } })
    const run1 = del(admin, a.id)
    await reached
    seenDuring = (await opsOf(a.id)).length
    open()
    const res = await run1
    expect(seenDuring).toBeGreaterThan(0)
    expect(res.status).toBe(403)
    expect(await body(res)).toMatchObject({ code: 'unit_scope' })
    expect(torn).toBe(false)
    expect(await getOrgUnit(a.id)).not.toBeNull()
    expect((await idtState(a.id))[0]!.state).toBe('active')
    expect(await opsOf(a.id)).toEqual([])
    // the same with a step-up
    w.kernel.script('updateOrgUnit', { kind: 'problem', status: 401, type: 'insufficient-user-authentication' })
    const up = await del(admin, a.id)
    expect(up.status).toBe(401)
    expect(await body(up)).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    expect(torn).toBe(false)
  })

  it('a foreign key only the real DELETE finds (a table the dependents check does not know) stops before the archive: 409, the kernel is not asked', async () => {
    const { admin, a } = await deletable()
    await getDb().unsafe(`CREATE TABLE u10b_unknown_ref (unit uuid NOT NULL REFERENCES org_units(id))`)
    try {
      await getDb()`INSERT INTO u10b_unknown_ref (unit) VALUES (${a.id}::uuid)`
      w.kernel.calls.length = 0
      const res = await del(admin, a.id)
      expect(res.status).toBe(409)
      expect(w.kernel.calls).toEqual([])
      expect((await idtState(a.id))[0]!.state).toBe('active')
      expect(await opsOf(a.id)).toEqual([])
    } finally {
      await getDb().unsafe(`DROP TABLE u10b_unknown_ref`)
    }
  })

  it('the outcome of the archive is unknown (the connection is dropped after the commit): the anchor stays, the answer says outcomeUnknown, the rows stay dormant; the repeat skips the archive and completes', async () => {
    const { admin, a } = await deletable(true)
    h.deprovision = async () => ({ subsystems: [{ status: 'ok' }] })
    w.kernel.script('updateOrgUnit', { kind: 'commit_then_drop' })
    const res = await del(admin, a.id)
    expect(res.status).toBe(502)
    expect(await body(res)).toMatchObject({ outcomeUnknown: true })
    expect(await getOrgUnit(a.id)).not.toBeNull()
    expect((await idtState(a.id))[0]!.state).toBe('archived')
    const kept = await opsOf(a.id)
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.every((o) => !o.due)).toBe(true)
    w.kernel.calls.length = 0
    const again = await del(admin, a.id)
    expect(again.status).toBe(200)
    expect(ops()).toEqual([])
    expect(await getOrgUnit(a.id)).toBeNull()
  })

  it('a 503 customer-unavailable after the archive committed proves nothing: the unit is archived, the anchor stays, the dormant rows STAY; the repeat completes', async () => {
    const { admin, a, former } = await deletable(true)
    h.deprovision = async () => ({ subsystems: [{ status: 'ok' }] })
    w.kernel.script('updateOrgUnit', { kind: 'commit_then_problem', status: 503, type: 'customer-unavailable' })
    const res = await del(admin, a.id)
    expect(res.status).toBe(503)
    expect(await getOrgUnit(a.id)).not.toBeNull()
    expect((await idtState(a.id))[0]!.state).toBe('archived')
    const rows = await opsOf(a.id)
    expect(rows.filter((o) => o.user_keycloak_id === former).length).toBeGreaterThan(0)
    expect(rows.every((o) => !o.due)).toBe(true)
    w.kernel.calls.length = 0
    expect((await del(admin, a.id)).status).toBe(200)
    expect(ops()).toEqual([])
    expect(await getOrgUnit(a.id)).toBeNull()
  })

  it('a failure AFTER the teardown and BEFORE the commit: the resources are gone, the anchor and its ledger rows stay, the rows are made due once the transaction is rolled back; the repeat (404-tolerant) completes', async () => {
    const { admin, a, former } = await deletable(true)
    const gone: string[] = []
    // the real teardown over adapters that remove a resource and do not mind a second removal (the adapters are 404-tolerant), then it throws
    const adapters = { keycloak: { removeResource: async (e: string) => void gone.push(e) }, matrix: { removeResource: async (e: string) => void gone.push(e) }, nextcloud: { removeResource: async (e: string) => void gone.push(e) } }
    let dies = true
    h.deprovision = async (id) => {
      const { deprovisionOrgUnit } = await vi.importActual<typeof import('$lib/server/governance/provisioning/orchestrator')>('$lib/server/governance/provisioning/orchestrator')
      const report = await deprovisionOrgUnit(id, adapters as never)
      if (dies) throw new Error('process died after the teardown')
      return report
    }
    await expect(del(admin, a.id)).rejects.toThrow('process died after the teardown')
    expect(gone.sort()).toEqual(['ext-keycloak', 'ext-matrix'])
    // the delete was never committed: the anchor and the ledger rows that name the resources are still there, the kernel unit is archived
    expect(await getOrgUnit(a.id)).not.toBeNull()
    expect((await getResources(a.id)).map((r) => r.subsystem).sort()).toEqual(['keycloak', 'matrix'])
    expect((await idtState(a.id))[0]!.state).toBe('archived')
    // nobody keeps access: the rows for the withdrawn placement were made due after the rollback. A real process death at this point runs no
    // handler: the rows stay dormant and wake by themselves (the next case)
    const rows = (await opsOf(a.id)).filter((o) => o.user_keycloak_id === former)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((o) => o.due)).toBe(true)
    // the repeat: no second archive, the teardown meets resources that are gone already and still completes
    dies = false
    w.kernel.calls.length = 0
    expect((await del(admin, a.id)).status).toBe(200)
    expect(ops()).toEqual([])
    expect(gone.sort()).toEqual(['ext-keycloak', 'ext-keycloak', 'ext-matrix', 'ext-matrix'])
    expect(await getOrgUnit(a.id)).toBeNull()
  })

  it('the process dies between the archive and the activation of the rows: the unit is archived, the anchor stays, the rows are dormant and wake by themselves; the repeat completes', async () => {
    const { admin, a, former } = await deletable(true)
    // the teardown throws, the transaction rolls back and the activation that follows fails too: the rows stay as a process death leaves them
    // (the failure of the activation is logged, the error of the teardown is the one thrown)
    h.activate = async () => {
      throw new Error('process died')
    }
    h.deprovision = async () => {
      throw new Error('process died')
    }
    await expect(del(admin, a.id)).rejects.toThrow('process died')
    expect(await getOrgUnit(a.id)).not.toBeNull()
    expect((await idtState(a.id))[0]!.state).toBe('archived')
    expect((await opsOf(a.id)).map((o) => [o.user_keycloak_id, o.due])).toEqual(expect.arrayContaining([[former, false]]))
    // the worker's next pass (the rows have woken): the person is not placed any more, so the resource releases them
    await getDb()`UPDATE provisioning_member_ops SET next_attempt_at = now() - interval '1 second' WHERE org_unit_id = ${a.id}::uuid`
    const removed: string[] = []
    const { drainDueMemberOps } = await import('$lib/server/governance/provisioning/worker')
    await run(admin, () => drainDueMemberOps({ matrix: { removeMember: async (_e: string, u: string) => void removed.push(u) }, keycloak: { removeMember: async (_e: string, u: string) => void removed.push(u) } } as never))
    expect(removed).toContain(former)
    // the repeat
    h.activate = null
    h.deprovision = async () => ({ subsystems: [{ status: 'ok' }] })
    w.kernel.calls.length = 0
    expect((await del(admin, a.id)).status).toBe(200)
    expect(ops()).toEqual([])
    expect(await getOrgUnit(a.id)).toBeNull()
  })

  it('the teardown fails after the archive: 207, the anchor stays (the delete is rolled back), the rows are due so nobody keeps access; the repeat completes', async () => {
    const { admin, a, former } = await deletable(true)
    h.deprovision = async () => ({ subsystems: [{ status: 'failed' }] })
    const res = await del(admin, a.id)
    expect(res.status).toBe(207)
    expect(await getOrgUnit(a.id)).not.toBeNull()
    expect((await idtState(a.id))[0]!.state).toBe('archived')
    const rows = (await opsOf(a.id)).filter((o) => o.user_keycloak_id === former)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((o) => o.due)).toBe(true)
    h.deprovision = async () => ({ subsystems: [{ status: 'ok' }] })
    w.kernel.calls.length = 0
    expect((await del(admin, a.id)).status).toBe(200)
    expect(ops()).toEqual([])
    expect(await getOrgUnit(a.id)).toBeNull()
  })
})

describe('creating a committee or a group in kernel mode', () => {
  it('POST /api/groups: the anchor, the idt.body and the root idt.org_unit carry equal ids; DELETE archives it', async () => {
    const admin = w.account()
    grant(admin, 'idt.groups.manage', 'customer')
    const res = await run(admin, () => groupsPOST(ev(admin, {}, { name: `AG ${randomUUID().slice(0, 6)}` })))
    expect(res.status).toBe(201)
    const id = ((await body(res)).data as { id: string }).id
    expect(ops()).toEqual(['createBody', 'createOrgUnit'])
    expect(id[14]).toBe('7')
    const k = await kernelRead(async (tx) => (await tx<{ org_unit_id: string; app_unit_id: string; kind: string }[]>`SELECT u.org_unit_id::text, u.app_unit_id::text, b.kind_key AS kind FROM idt.org_unit u JOIN idt.body b ON b.body_id = u.body_id WHERE u.app_unit_id = ${id}::uuid`) as { org_unit_id: string; app_unit_id: string; kind: string }[])
    expect(k).toEqual([{ org_unit_id: id, app_unit_id: id, kind: 'initiative' }])
    grant(admin, 'idt.structure.manage', id)
    h.deprovision = async () => ({ subsystems: [] })
    expect((await run(admin, () => DELETE(ev(admin, { id }, undefined, 'DELETE')))).status).toBe(200)
    expect((await idtState(id))[0]!.state).toBe('archived')
  })

  it('POST committees with a committeeId of an unknown outcome completes that committee; an id that has none is 409 and makes no anchor', async () => {
    const admin = w.account()
    grant(admin, 'idt.structure.manage', 'customer')
    const council = await unit(admin)
    const data = { name: `Referat ${randomUUID().slice(0, 6)}`, parentId: council.id }
    w.kernel.script('createOrgUnit', { kind: 'problem', status: 500, type: 'internal' })
    const first = await run(admin, () => committeesPOST(ev(admin, {}, data)))
    expect(first.status).toBe(502)
    const failure = await body(first)
    expect(failure).toMatchObject({ code: 'outcome_unknown', outcomeUnknown: true })
    const committeeId = failure.committeeId as string
    const done = await run(admin, () => committeesPOST(ev(admin, {}, { ...data, committeeId })))
    expect(done.status).toBe(201)
    expect(((await body(done)).data as { unit: { id: string } }).unit.id).toBe(committeeId)
    const unknownId = randomUUID()
    const bad = await run(admin, () => committeesPOST(ev(admin, {}, { ...data, committeeId: unknownId })))
    expect(bad.status).toBe(409)
    expect(await getOrgUnit(unknownId)).toBeNull()
  })

  it('a committee admin of one committee cannot read another committee\'s members through the detail GET only by realm role: the old half still admits a placed realm member (legacy-or-can)', async () => {
    const admin = w.account()
    const a = await unit(admin)
    const sub = w.account()
    const res = await run(sub, () => detailGET({ ...(ev(sub, { id: a.id }, undefined, 'GET') as object), locals: { auth: async () => ({ user: { id: sub, roles: ['member'], groups: [] } }) } } as never))
    expect(res.status).toBe(200)
  })
})

describe('an office title that carries customer-wide groups', () => {
  const office = (admin: string, id: string, name: string) => run(admin, () => rolesPOST(ev(admin, { id }, { name, isElected: false })))

  it('is refused to a role manager of the committee only (422 office_title_reserved, no kernel call) and created by a customer-wide one', async () => {
    const admin = w.account()
    const a = await unit(admin)
    grant(admin, 'idt.role.manage', a.id)
    w.kernel.calls.length = 0
    const refused = await office(admin, a.id, 'Mapped Title')
    expect(refused.status).toBe(422)
    expect(await body(refused)).toMatchObject({ code: 'office_title_reserved' })
    expect(w.kernel.calls).toEqual([])
    expect((await office(admin, a.id, 'Protokoll')).status).toBe(201)
    grant(admin, 'idt.role.manage', 'customer')
    expect((await office(admin, a.id, 'Mapped Title')).status).toBe(201)
  })
})

describe('a process whose cached flag still says `app` after a flip', () => {
  /** the cache holds `app`; the database says `kernel` (the flip, as another process committed it) */
  async function staleApp() {
    await setRollout('roster.source', 'app', 'test')
    resetRolloutCacheForTest()
    expect(await getRollout('roster.source')).toBe('app')
    await getDb()`UPDATE rollout_flag SET value = 'kernel', set_by = 'other process' WHERE key = 'roster.source'`
  }
  /** the gate reads the same cached flag, so the old gate decides: the caller holds the old role */
  const asCouncilAdmin = (admin: string, event: unknown) => ({ ...(event as object), request: (event as { request: Request }).request, locals: { user: { id: admin, roles: ['council-admin'], groups: [], signInAt: Math.floor(Date.now() / 1000) }, auth: async () => ({ user: { id: admin, roles: ['council-admin'], groups: [], email: 'x@example.org', name: 'x' } }) } }) as never

  it('a rename still asks the kernel: the fence decides on the fresh value', async () => {
    const admin = w.account()
    const a = await unit(admin)
    w.kernel.calls.length = 0
    await staleApp()
    expect((await run(admin, () => PATCH(asCouncilAdmin(admin, ev(admin, { id: a.id }, { name: 'Umbenannt' }, 'PATCH'))))).status).toBe(200)
    expect(ops()).toEqual(['updateOrgUnit'])
    expect((await idtState(a.id))[0]!.name).toBe('Umbenannt')
    expect((await getOrgUnit(a.id))!.name).toBe('Umbenannt')
  })

  it('a placement without the vote is still refused (voting_required) and nothing is placed', async () => {
    const admin = w.account()
    const a = await unit(admin)
    const sub = w.account()
    w.kernel.calls.length = 0
    await staleApp()
    const res = await run(admin, () => membersPOST(asCouncilAdmin(admin, ev(admin, { id: a.id }, { userKeycloakId: sub }))))
    expect(res.status).toBe(422)
    expect(await body(res)).toMatchObject({ code: 'voting_required' })
    expect(w.kernel.calls.filter((c) => c.op === 'startMembership')).toEqual([])
    resetRolloutCacheForTest()
    expect(await listOrgUnitMembers(a.id)).toEqual([])
  })
})
