// assign.holder.test.ts -- who may hold an office, and what a refusal of the kernel leaves behind (user management, U10b).
//  * kernel mode: the holder must be an active member (holder_not_member), an elected office takes an elected member (holder_not_elected), and a
//    Helios election must belong to the committee (election_unknown); in each case nothing is written;
//  * app mode: any holder and any election text are taken (201), and a reminder is scheduled for the holder and every member;
//  * a refusal of the replacement (same_day_restart, a fresh login) leaves NOTHING app-side: no group reconcile, no notification, no audit entry;
//  * the erasure marker of an erased holder is never handed to the group reconcile;
//  * one audit entry per act, ids and a result code only.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth'
import { KernelWriteError } from '$lib/server/roster/kernel-writes'
import { RosterPortError } from '$lib/server/roster/write-fence'
import { registerDataProvider, _resetRuntimeRegistryForTests } from '$lib/server/modules/runtime-registry'

const h = vi.hoisted(() => ({
  replaceAssignment: vi.fn(),
  getActiveAssignment: vi.fn(),
  getRoleInUnit: vi.fn(),
  scheduleNotifications: vi.fn(),
  listOrgUnitMembers: vi.fn(),
  reconcile: vi.fn(),
  kc: vi.fn(),
  writeAuditEntry: vi.fn(),
  moduleState: vi.fn(),
  source: 'app' as 'app' | 'kernel' | null,
  /** the one statement the route runs itself: is the start day after the database's today? */
  startQuery: vi.fn(),
}))
vi.mock('$lib/server/db', async (orig) => ({ ...(await orig<typeof import('$lib/server/db')>()), getDb: () => h.startQuery }))
vi.mock('$lib/server/governance/committee-route', async (orig) => ({ ...(await orig<typeof import('$lib/server/governance/committee-route')>()), rosterSource: async () => h.source }))

vi.mock('$lib/server/governance/governance-db', () => ({
  replaceAssignment: h.replaceAssignment,
  getActiveAssignment: h.getActiveAssignment,
  getRoleInUnit: h.getRoleInUnit,
  scheduleNotifications: h.scheduleNotifications,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnitMembers: h.listOrgUnitMembers }))
vi.mock('$lib/server/governance/role-group-reconcile', () => ({ reconcileUserRoleGroups: h.reconcile }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: h.kc }))
vi.mock('$lib/server/module-gate', async (orig) => ({ ...(await orig<typeof import('$lib/server/module-gate')>()), moduleStateForCurrentTenant: h.moduleState }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: h.writeAuditEntry }))
vi.mock('$lib/server/rollout', async (orig) => (await import('$lib/server/governance/testing/route-gate')).rolloutAsApp(await orig()))
vi.mock('$lib/rights/can', async () => (await import('$lib/server/governance/testing/route-gate')).canNothing())
vi.mock('$lib/rights/shadow', async (orig) => (await import('$lib/server/governance/testing/route-gate')).shadowSilent(await orig()))

const { POST } = await import('./+server')

const UNIT = '00000000-0000-4000-8000-0000000000a1'
const ROLE = '00000000-0000-4000-8000-0000000000b1'
const ADMIN = { id: 'caller', roles: [Role.CouncilAdmin], groups: [], email: 'c@example.org', name: 'c' }
const body = (o: Record<string, unknown> = {}) => ({ userKeycloakId: 'u-ben', startDate: '2026-11-11', endDate: '2027-11-11', ...o })

function event(b: unknown) {
  return {
    params: { id: UNIT, roleId: ROLE },
    request: new Request('http://stura.test/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }),
    locals: { auth: async () => ({ user: ADMIN }) },
  } as never
}

beforeEach(() => {
  vi.clearAllMocks()
  _resetRuntimeRegistryForTests()
  h.source = 'app'
  h.getRoleInUnit.mockResolvedValue({ id: ROLE, org_unit_id: UNIT, is_elected: false })
  h.getActiveAssignment.mockResolvedValue(null)
  h.listOrgUnitMembers.mockResolvedValue([{ user_keycloak_id: 'u-ben', membership_type: 'unelected' }])
  h.kc.mockReturnValue({ listGroups: async () => [] })
  h.reconcile.mockResolvedValue(undefined)
  h.scheduleNotifications.mockResolvedValue(undefined)
  h.writeAuditEntry.mockResolvedValue(undefined)
  h.moduleState.mockResolvedValue({ served: true })
  h.replaceAssignment.mockImplementation(async (_e: unknown, d: { roleId: string; userKeycloakId: string }) => ({ id: 'a-1', role_id: d.roleId, user_keycloak_id: d.userKeycloakId, status: 'active' }))
})

describe('app mode takes the holder and the election text as given', () => {
  it('app mode gives an elected office to an unelected member (201)', async () => {
    h.getRoleInUnit.mockResolvedValue({ id: ROLE, org_unit_id: UNIT, is_elected: true })
    const res = await POST(event(body()))
    expect(res.status).toBe(201)
    expect(h.replaceAssignment).toHaveBeenCalledTimes(1)
  })

  it('app mode gives an office to a person who is not on the committee (201)', async () => {
    h.listOrgUnitMembers.mockResolvedValue([{ user_keycloak_id: 'someone-else', membership_type: 'elected' }])
    const res = await POST(event(body()))
    expect(res.status).toBe(201)
    expect(h.replaceAssignment.mock.calls[0]![1]).toMatchObject({ userKeycloakId: 'u-ben' })
  })

  it('app mode stores the election text without asking the elections module', async () => {
    const provider = vi.fn(async () => 'another-unit')
    registerDataProvider('elections:org-unit-of-election', provider)
    const res = await POST(event(body({ heliosElectionId: 'helios-abc' })))
    expect(res.status).toBe(201)
    expect(h.replaceAssignment.mock.calls[0]![1]).toMatchObject({ heliosElectionId: 'helios-abc' })
    expect(h.moduleState).not.toHaveBeenCalled()
    expect(provider).not.toHaveBeenCalled()
  })

  it('app mode schedules for the holder and then every member, the holder included', async () => {
    h.listOrgUnitMembers.mockResolvedValue([{ user_keycloak_id: 'u-ben', membership_type: 'unelected' }, { user_keycloak_id: 'u-cleo', membership_type: 'elected' }])
    await POST(event(body()))
    expect(h.scheduleNotifications.mock.calls[0]![1]).toEqual(['u-ben', 'u-ben', 'u-cleo'])
  })
})

describe('holder checks in kernel mode (before anything is written)', () => {
  beforeEach(() => {
    h.source = 'kernel'
  })

  it('a person who is no member of the committee: 422 holder_not_member, replaceAssignment is not called', async () => {
    h.listOrgUnitMembers.mockResolvedValue([{ user_keycloak_id: 'someone-else', membership_type: 'elected' }])
    const res = await POST(event(body()))
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ success: false, code: 'holder_not_member' })
    expect(h.replaceAssignment).not.toHaveBeenCalled()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('an unelected member on an elected office: 422 holder_not_elected', async () => {
    h.getRoleInUnit.mockResolvedValue({ id: ROLE, org_unit_id: UNIT, is_elected: true })
    const res = await POST(event(body()))
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('holder_not_elected')
    expect(h.replaceAssignment).not.toHaveBeenCalled()
  })

  it('an elected member on an elected office, and anybody who is a member on a plain office, pass', async () => {
    h.getRoleInUnit.mockResolvedValue({ id: ROLE, org_unit_id: UNIT, is_elected: true })
    h.listOrgUnitMembers.mockResolvedValue([{ user_keycloak_id: 'u-ben', membership_type: 'elected' }])
    expect((await POST(event(body()))).status).toBe(201)
  })

  it('a Helios election that is no election of this committee (or that no module can vouch for): 422 election_unknown', async () => {
    // no provider registered
    let res = await POST(event(body({ heliosElectionId: 'helios-abc' })))
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('election_unknown')
    // a provider that names ANOTHER committee
    registerDataProvider('elections:org-unit-of-election', async () => '00000000-0000-4000-8000-0000000000ff')
    res = await POST(event(body({ heliosElectionId: 'helios-abc' })))
    expect(res.status).toBe(422)
    // a provider that cannot answer
    registerDataProvider('elections:org-unit-of-election', async () => {
      throw new Error('down')
    })
    res = await POST(event(body({ heliosElectionId: 'helios-abc' })))
    expect(res.status).toBe(422)
    expect(h.replaceAssignment).not.toHaveBeenCalled()
  })

  it.each(['level2-off', 'unavailable'] as const)('the elections module is not served (%s): 422 election_unknown, the provider is not asked', async (reason) => {
    h.moduleState.mockResolvedValue({ served: false, reason })
    const provider = vi.fn(async () => UNIT)
    registerDataProvider('elections:org-unit-of-election', provider)
    const res = await POST(event(body({ heliosElectionId: 'helios-abc' })))
    expect(res.status).toBe(422)
    expect((await res.json()).code).toBe('election_unknown')
    expect(h.moduleState.mock.calls[0]![0]).toBe('elections')
    expect(provider).not.toHaveBeenCalled()
    expect(h.replaceAssignment).not.toHaveBeenCalled()
  })

  it('an election of this committee passes and is handed on', async () => {
    registerDataProvider('elections:org-unit-of-election', async () => UNIT)
    const res = await POST(event(body({ heliosElectionId: 'helios-abc' })))
    expect(res.status).toBe(201)
    expect(h.replaceAssignment.mock.calls[0]![1]).toMatchObject({ heliosElectionId: 'helios-abc' })
  })
})

describe('a roster source that cannot be read', () => {
  it('503 roster_source_unreadable, nothing written', async () => {
    h.source = null
    const res = await POST(event(body()))
    expect(res.status).toBe(503)
    expect((await res.json()).code).toBe('roster_source_unreadable')
    expect(h.replaceAssignment).not.toHaveBeenCalled()
  })
})

describe('the answer and the audit of a valid assignment', () => {
  it('201, one office.assign entry that starts with the committee id and carries no address', async () => {
    const res = await POST(event(body()))
    expect(res.status).toBe(201)
    expect(h.writeAuditEntry).toHaveBeenCalledTimes(1)
    const entry = h.writeAuditEntry.mock.calls[0]![0] as { userId: string; field: string; newValue: string }
    expect(entry).toMatchObject({ userId: 'caller', field: 'office.assign' })
    expect(entry.newValue.startsWith(`${UNIT}:`)).toBe(true)
    expect(entry.newValue).toBe(`${UNIT}:${ROLE}:u-ben:ok`)
    expect(entry.newValue).not.toContain('@')
  })

  it('a replaced holder is ended in the audit as well, once', async () => {
    h.getActiveAssignment.mockResolvedValue({ id: 'a-0', role_id: ROLE, user_keycloak_id: 'u-old', status: 'active' })
    await POST(event(body()))
    expect(h.writeAuditEntry.mock.calls.map((c) => [(c[0] as { field: string }).field, (c[0] as { newValue: string }).newValue])).toEqual([
      ['office.end', `${UNIT}:${ROLE}:u-old:replaced`],
      ['office.assign', `${UNIT}:${ROLE}:u-ben:ok`],
    ])
    expect(h.reconcile).toHaveBeenCalledWith('u-old', expect.anything(), expect.anything())
  })

  it('the erasure marker of an erased holder is never passed to the group reconcile', async () => {
    h.getActiveAssignment.mockResolvedValue({ id: 'a-0', role_id: ROLE, user_keycloak_id: 'erased', status: 'active' })
    await POST(event(body()))
    expect(h.reconcile.mock.calls.map((c) => c[0])).toEqual(['u-ben'])
  })
})

describe('the audit of a hand-over in kernel mode', () => {
  const ended = async () => {
    h.source = 'kernel'
    h.getActiveAssignment.mockResolvedValue({ id: 'a-0', role_id: ROLE, user_keycloak_id: 'u-old', status: 'active' })
    expect((await POST(event(body()))).status).toBe(201)
    return h.writeAuditEntry.mock.calls.map((c) => c[0] as { field: string; newValue: string }).find((e) => e.field === 'office.end')!.newValue
  }

  it.each([
    [true, 'scheduled'],
    [false, 'replaced'],
  ])('a start after today: %s records the end of the holder before as %s', async (later, code) => {
    h.startQuery.mockResolvedValue([{ later }])
    expect(await ended()).toBe(`${UNIT}:${ROLE}:u-old:${code}`)
  })

  it('a start day that cannot be compared is recorded as unread, not as either answer, and logged by its class only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.startQuery.mockRejectedValue(Object.assign(new TypeError('connection to u-old lost'), { code: '08006' }))
    expect(await ended()).toBe(`${UNIT}:${ROLE}:u-old:start_unread`)
    expect(log.mock.calls).toEqual([['[governance/roles/assign] the start day could not be compared with today (TypeError 08006)']])
    log.mockRestore()
  })
})

describe('a refusal leaves nothing app-side', () => {
  it.each([
    ['same_day_restart', new KernelWriteError('same_day_restart', 409, { problem: 'same-day-restart' }), 409],
    ['holder_not_replaceable', new RosterPortError('holder_not_replaceable', { endedOn: '2027-01-01' }), 409],
    ['self_grant', new KernelWriteError('self_grant', 403, { problem: 'self-grant' }), 403],
  ])('%s: the status and code of the refusal, no reconcile, no notification, no audit entry', async (code, err, status) => {
    h.getActiveAssignment.mockResolvedValue({ id: 'a-0', role_id: ROLE, user_keycloak_id: 'u-old', status: 'active' })
    h.replaceAssignment.mockRejectedValue(err)
    const res = await POST(event(body()))
    expect(res.status).toBe(status)
    expect((await res.json()).code).toBe(code)
    expect(h.reconcile).not.toHaveBeenCalled()
    expect(h.scheduleNotifications).not.toHaveBeenCalled()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('a fresh login is required: 401 with { error: STEP_UP_REQUIRED, requiredLoa: 2 } (never 403, 502 or a generic failure), nothing app-side', async () => {
    h.replaceAssignment.mockRejectedValue(new KernelWriteError('STEP_UP_REQUIRED', 401, { problem: 'insufficient-user-authentication' }))
    const res = await POST(event(body()))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'STEP_UP_REQUIRED', requiredLoa: 2 })
    expect(h.reconcile).not.toHaveBeenCalled()
    expect(h.scheduleNotifications).not.toHaveBeenCalled()
    expect(h.writeAuditEntry).not.toHaveBeenCalled()
  })

  it('an error that nobody maps stays an error (not a success)', async () => {
    h.replaceAssignment.mockRejectedValue(new Error('boom'))
    await expect(POST(event(body()))).rejects.toThrow('boom')
  })
})
