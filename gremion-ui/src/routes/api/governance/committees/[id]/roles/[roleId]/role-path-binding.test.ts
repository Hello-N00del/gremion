// role-path-binding.test.ts -- assign and revoke act only on the roles of the
// committee named in the path. A role id that belongs to another committee
// answers 404 before any assignment is read or written, and nothing happens:
// no archive, no new holder, no notification, no group reconcile, no audit act.
// The governance store is a small in-memory fake so the assertions are about
// the resulting state (holders, history, notifications), not about call order.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth'

const UNIT_A = '00000000-0000-4000-8000-0000000000a1'
const UNIT_B = '00000000-0000-4000-8000-0000000000a2'
const ROLE_A = '00000000-0000-4000-8000-0000000000b1'
const ROLE_B = '00000000-0000-4000-8000-0000000000b2'
const ROLE_NOBODY = '00000000-0000-4000-8000-0000000000b9'

type Assignment = {
  id: string
  role_id: string
  user_keycloak_id: string
  start_date: Date
  end_date: Date
  status: 'active'
}

const store = vi.hoisted(() => ({
  roles: new Map<string, { id: string; org_unit_id: string; name: string }>(),
  assignments: new Map<string, unknown>(),
  history: [] as Array<{ roleId: string; reason: string }>,
  audit: [] as Array<{ field: string; payload: Record<string, unknown> }>,
  notifications: [] as Array<{ assignmentId: string; recipients: readonly string[] }>,
  members: new Map<string, string[]>(),
  reconciled: [] as string[],
  // the entries the ROUTE writes for its own act (the recall's `mandate.revoked` is the governance store's, above)
  routeAudit: [] as Array<{ field: string; newValue: string }>,
}))

// the unit project has no database: the rollout flag reads `app` (the old gate decides), can() answers nothing, the shadow log is silent
vi.mock('$lib/server/rollout', async (orig) => (await import('$lib/server/governance/testing/route-gate')).rolloutAsApp(await orig()))
vi.mock('$lib/rights/can', async () => (await import('$lib/server/governance/testing/route-gate')).canNothing())
vi.mock('$lib/rights/shadow', async (orig) => (await import('$lib/server/governance/testing/route-gate')).shadowSilent(await orig()))
vi.mock('$lib/server/governance/governance-db', () => ({
  getRoleInUnit: vi.fn(async (orgUnitId: string, roleId: string) => {
    const role = store.roles.get(roleId)
    return role && role.org_unit_id === orgUnitId ? role : null
  }),
  getActiveAssignment: vi.fn(async (roleId: string) => store.assignments.get(roleId) ?? null),
  archiveAssignment: vi.fn(async (a: Assignment, reason: string) => {
    store.assignments.delete(a.role_id)
    store.history.push({ roleId: a.role_id, reason })
  }),
  // one step: the holder (when there is one) is archived as removed, the successor created
  replaceAssignment: vi.fn(async (existing: Assignment | null, d: { roleId: string; userKeycloakId: string }) => {
    if (existing) {
      store.assignments.delete(existing.role_id)
      store.history.push({ roleId: existing.role_id, reason: 'removed' })
    }
    const a = {
      id: `assignment-${store.assignments.size + 1}`,
      role_id: d.roleId,
      user_keycloak_id: d.userKeycloakId,
      start_date: new Date('2026-01-01'),
      end_date: new Date('2027-01-01'),
      status: 'active' as const,
    }
    store.assignments.set(d.roleId, a)
    return a
  }),
  scheduleNotifications: vi.fn(async (a: Assignment, recipients: readonly string[]) => {
    store.notifications.push({ assignmentId: a.id, recipients })
  }),
  revokeMandate: vi.fn(async (a: Assignment, reason: string, revokedBy: string, orgUnitId: string) => {
    store.assignments.delete(a.role_id)
    store.history.push({ roleId: a.role_id, reason: 'recalled' })
    store.audit.push({
      field: 'mandate.revoked',
      payload: { assignmentId: a.id, reason, revokedBy, orgUnitId },
    })
  }),
  UnarchivableAssignmentError: class extends Error {},
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnitMembers: vi.fn(async (unitId: string) =>
    (store.members.get(unitId) ?? []).map((id) => ({ user_keycloak_id: id, membership_type: 'unelected' }))),
}))
vi.mock('$lib/server/audit-db', () => ({
  writeAuditEntry: vi.fn(async (e: { field: string; newValue: string }) => {
    store.routeAudit.push({ field: e.field, newValue: e.newValue })
  }),
}))
vi.mock('$lib/server/governance/role-group-reconcile', () => ({
  reconcileUserRoleGroups: vi.fn(async (userId: string) => {
    store.reconciled.push(userId)
  }),
}))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({ listGroups: async () => [] }),
}))

const { POST: assignPOST } = await import('./assign/+server')
const { POST: revokePOST } = await import('./revoke/+server')

const ADMIN = { id: 'admin', roles: [Role.CouncilAdmin], groups: [], email: 'a@example.org', name: 'a' }

function event(unitId: string, roleId: string, body: unknown) {
  return {
    params: { id: unitId, roleId },
    request: new Request('http://stura.test/api/governance/committees/x/roles/y/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    locals: { user: { ...ADMIN, signInAt: Math.floor(Date.now() / 1000) }, auth: async () => ({ user: ADMIN }) },
  } as never
}

const ASSIGN_BODY = { userKeycloakId: 'incoming', startDate: '2026-01-01', endDate: '2027-01-01' }
const REVOKE_BODY = { reason: 'Beschluss 2026/42' }

function seedAssignment(roleId: string, userId: string): Assignment {
  const a: Assignment = {
    id: `seed-${roleId.slice(-2)}`,
    role_id: roleId,
    user_keycloak_id: userId,
    start_date: new Date('2026-01-01'),
    end_date: new Date('2027-01-01'),
    status: 'active',
  }
  store.assignments.set(roleId, a)
  return a
}

beforeEach(() => {
  store.roles.clear()
  store.assignments.clear()
  store.history.length = 0
  store.audit.length = 0
  store.notifications.length = 0
  store.members.clear()
  store.reconciled.length = 0
  store.routeAudit.length = 0
  store.roles.set(ROLE_A, { id: ROLE_A, org_unit_id: UNIT_A, name: 'Vorsitz' })
  store.roles.set(ROLE_B, { id: ROLE_B, org_unit_id: UNIT_B, name: 'Kassenwart' })
  store.members.set(UNIT_A, ['member-of-a'])
  store.members.set(UNIT_B, ['member-of-b'])
})

describe('revoke binds the role to the committee in the path', () => {
  it('answers 404 for a role of another committee and leaves the holder, history and audit untouched', async () => {
    const holder = seedAssignment(ROLE_B, 'holder-b')
    const res = await revokePOST(event(UNIT_A, ROLE_B, REVOKE_BODY))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ success: false, error: 'Not found' })
    expect(store.assignments.get(ROLE_B)).toBe(holder)
    expect(store.history).toEqual([])
    expect(store.audit).toEqual([])
    expect(store.reconciled).toEqual([])
  })

  it('answers 404 for a role that does not exist at all', async () => {
    const res = await revokePOST(event(UNIT_A, ROLE_NOBODY, REVOKE_BODY))
    expect(res.status).toBe(404)
    expect(store.audit).toEqual([])
  })

  it('still recalls a role of the committee in the path and records that committee in the audit act', async () => {
    seedAssignment(ROLE_A, 'holder-a')
    const res = await revokePOST(event(UNIT_A, ROLE_A, REVOKE_BODY))
    expect(res.status).toBe(200)
    expect(store.assignments.has(ROLE_A)).toBe(false)
    expect(store.history).toEqual([{ roleId: ROLE_A, reason: 'recalled' }])
    expect(store.audit).toHaveLength(1)
    expect(store.audit[0]!.field).toBe('mandate.revoked')
    expect(store.audit[0]!.payload).toMatchObject({ orgUnitId: UNIT_A, revokedBy: 'admin' })
    expect(store.reconciled).toEqual(['holder-a'])
    // and the act's own entry: ids and a result code, starting with the committee
    expect(store.routeAudit).toEqual([{ field: 'office.end', newValue: `${UNIT_A}:${ROLE_A}:holder-a:recalled` }])
  })
})

describe('assign binds the role to the committee in the path', () => {
  it('answers 404 for a role of another committee: the current holder stays, nobody new is created, nobody is notified', async () => {
    const holder = seedAssignment(ROLE_B, 'holder-b')
    const res = await assignPOST(event(UNIT_A, ROLE_B, ASSIGN_BODY))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ success: false, error: 'Not found' })
    expect(store.assignments.get(ROLE_B)).toBe(holder)
    expect(store.history).toEqual([])
    expect(store.notifications).toEqual([])
    expect(store.reconciled).toEqual([])
  })

  it('answers 404 for a role that does not exist at all, even with no current holder', async () => {
    const res = await assignPOST(event(UNIT_A, ROLE_NOBODY, ASSIGN_BODY))
    expect(res.status).toBe(404)
    expect(store.assignments.size).toBe(0)
    expect(store.notifications).toEqual([])
  })

  it('still assigns a role of the committee in the path and notifies that committee', async () => {
    seedAssignment(ROLE_A, 'old-holder')
    const res = await assignPOST(event(UNIT_A, ROLE_A, ASSIGN_BODY))
    expect(res.status).toBe(201)
    expect(store.history).toEqual([{ roleId: ROLE_A, reason: 'removed' }])
    expect(store.assignments.get(ROLE_A)).toMatchObject({ user_keycloak_id: 'incoming' })
    expect(store.notifications).toHaveLength(1)
    expect(store.notifications[0]!.recipients).toEqual(['incoming', 'member-of-a'])
  })
})
