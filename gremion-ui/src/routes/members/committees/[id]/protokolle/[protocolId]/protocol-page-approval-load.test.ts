// The load of the protocol page and the two-person publish: it hands the page whether THIS
// viewer may approve (the same function the publish route uses), whether anybody else could,
// and the names of who submitted and who approved, read live from Keycloak.
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'

const h = vi.hoisted(() => ({
  listOrgUnitMembers: vi.fn(),
  getUser: vi.fn(),
  listRealmRoleMembers: vi.fn(),
  committeeAdmin: false,
}))
vi.mock('$lib/server/members/address', async (original) => {
  const real = await original<typeof import('$lib/server/members/address')>()
  return { ...real, administersMembersOf: async (...a: Parameters<typeof real.administersMembersOf>) => h.committeeAdmin || real.administersMembersOf(...a) }
})
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnitMembers: h.listOrgUnitMembers }))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClient: () => ({ getUser: h.getUser, listRealmRoleMembers: h.listRealmRoleMembers }),
  KcAdminError: class KcAdminError extends Error {
    readonly status: number
    constructor(status: number, body: string) {
      super(`Keycloak Admin API error: ${status} ${body}`)
      this.name = 'KcAdminError'
      this.status = status
    }
  },
}))

import { load } from './+page.server'
import { KcAdminError } from '$lib/server/keycloak-admin'

const member = (id: string, voting = true) => ({ user_keycloak_id: id, voting })
const person = (id: string, first: string, enabled = true) => ({
  id, username: id, firstName: first, lastName: 'Beispiel', enabled,
})

let protocol: Record<string, unknown>

function run(userId: string, roles: string[]) {
  const fetch = vi.fn(async (url: string) => {
    if (url.startsWith('/api/protocols/22222222-2222-4222-8222-222222222222')) {
      return new Response(JSON.stringify({ protocol, attendance: [], resolutions: [], actionItems: [] }))
    }
    return new Response(JSON.stringify({ protocols: [] }))
  })
  return load({
    params: { id: '11111111-1111-4111-8111-111111111111', protocolId: '22222222-2222-4222-8222-222222222222' },
    fetch,
    locals: { user: { id: userId, roles }, tenant: {} },
    parent: async () => ({}),
  } as never) as Promise<{
    approval: {
      canApprove: boolean
      refusal: string | null
      otherEligibleCount: number | null
      submitted: { name: string; at: string | null } | null
      approved: { name: string; at: string | null } | null
    }
    attendance: { user_id: string; displayName: string }[]
    advisoryAttendance: { user_id: string; displayName: string }[]
  }>
}

beforeEach(() => {
  for (const mock of [h.listOrgUnitMembers, h.getUser, h.listRealmRoleMembers]) mock.mockReset()
  h.committeeAdmin = false
  protocol = {
    id: '22222222-2222-4222-8222-222222222222', committee_id: '11111111-1111-4111-8111-111111111111', status: 'submitted', created_by: 'author',
    submitted_by: 'submitter', submitted_at: '2026-06-22T08:30:00.000Z', approved_by: null, approved_at: null,
  }
  h.listOrgUnitMembers.mockResolvedValue([member('submitter'), member('v2'), member('guest', false)])
  h.getUser.mockImplementation(async (id: string) => person(id, id === 'submitter' ? 'Anna' : 'Ben'))
  h.listRealmRoleMembers.mockImplementation(async (role: string) =>
    role === 'council-admin' ? [person('submitter', 'Anna'), person('admin2', 'Cora'), person('off', 'Dirk', false)] : [],
  )
})

describe('protocol page load: approval', () => {
  it('does not let the submitter approve, and names the submitter', async () => {
    const { approval } = await run('submitter', ['council-admin'])
    expect(approval.canApprove).toBe(false)
    expect(approval.refusal).toBe('submitter')
    expect(approval.submitted).toEqual({ name: 'Anna Beispiel', at: '2026-06-22T08:30:00.000Z' })
    expect(approval.approved).toBeNull()
  })

  it('lets a second admin approve', async () => {
    const { approval } = await run('admin2', ['council-admin'])
    expect(approval.canApprove).toBe(true)
    expect(approval.refusal).toBeNull()
  })

  it('lets a voting member who is not an admin approve, but not a non-voting member', async () => {
    expect((await run('v2', ['member'])).approval.canApprove).toBe(true)
    expect((await run('guest', ['member'])).approval).toMatchObject({ canApprove: false, refusal: 'not-eligible' })
  })

  it('counts the other people who could approve: admins and voting members, once each, enabled only, without the submitter and the creator', async () => {
    // admin2 (admin) + v2 (voting member); the submitter, the creator and the disabled admin do not count
    expect((await run('submitter', ['council-admin'])).approval.otherEligibleCount).toBe(2)
  })

  it('reports that nobody else could approve when the submitter is the only eligible person', async () => {
    h.listOrgUnitMembers.mockResolvedValue([member('submitter')])
    h.listRealmRoleMembers.mockResolvedValue([person('submitter', 'Anna')])
    expect((await run('submitter', ['council-admin'])).approval.otherEligibleCount).toBe(0)
  })

  it('makes no claim about other approvers when Keycloak cannot be asked', async () => {
    h.listRealmRoleMembers.mockRejectedValue(new Error('down'))
    expect((await run('submitter', ['council-admin'])).approval.otherEligibleCount).toBeNull()
  })

  it('names both people on a published protocol and offers no approval', async () => {
    protocol = { ...protocol, status: 'published', approved_by: 'admin2', approved_at: '2026-06-23T10:15:00.000Z' }
    const { approval } = await run('admin2', ['council-admin'])
    expect(approval.canApprove).toBe(false)
    expect(approval.submitted?.name).toBe('Anna Beispiel')
    expect(approval.approved).toEqual({ name: 'Ben Beispiel', at: '2026-06-23T10:15:00.000Z' })
  })

  it('gives a committee administrator the user name of a person of the committee, and no address of an approver outside it', async () => {
    protocol = { ...protocol, status: 'published', submitted_by: 'v2', approved_by: 'admin2', approved_at: '2026-06-23T10:15:00.000Z' }
    h.getUser.mockImplementation(async (id: string) => ({ id, username: `${id}@example.org`, enabled: true }))
    h.committeeAdmin = true
    const { approval } = await run('ca', ['member'])
    expect(approval.submitted?.name).toBe('v2@example.org')
    expect(approval.approved?.name).toBeTruthy()
    expect(approval.approved?.name).not.toContain('@')
    h.committeeAdmin = false
    expect((await run('admin3', ['council-admin'])).approval.approved?.name).toBe('admin2@example.org')
  })

  it('has no record for a protocol from before the two people were recorded', async () => {
    protocol = { id: '22222222-2222-4222-8222-222222222222', committee_id: '11111111-1111-4111-8111-111111111111', status: 'published', created_by: 'author' }
    const { approval } = await run('admin2', ['council-admin'])
    expect(approval.submitted).toBeNull()
    expect(approval.approved).toBeNull()
  })
})

type Lifecycle = {
  canWithdraw: boolean
  canDelete: boolean
  eligibleApprovers: { name: string; roles: string[] }[] | null
  unnamedApprovers: number
}
const lifecycle = async (userId: string, roles: string[]) =>
  (await run(userId, roles)).approval as unknown as Lifecycle

describe('protocol page load: withdraw, delete and who could approve', () => {
  it('offers the submitter and an admin the withdrawal of a submitted protocol, and nobody else', async () => {
    expect((await lifecycle('submitter', ['member'])).canWithdraw).toBe(true)
    expect((await lifecycle('admin2', ['council-admin'])).canWithdraw).toBe(true)
    // a voting member who may approve is not thereby allowed to take the submission back
    expect((await lifecycle('v2', ['member'])).canWithdraw).toBe(false)
    expect((await lifecycle('author', ['member'])).canWithdraw).toBe(false)
  })

  it('offers no withdrawal on a draft or on published minutes', async () => {
    protocol = { ...protocol, status: 'draft', submitted_by: null, submitted_at: null }
    expect((await lifecycle('admin2', ['council-admin'])).canWithdraw).toBe(false)
    protocol = { ...protocol, status: 'published', submitted_by: 'submitter' }
    expect((await lifecycle('admin2', ['council-admin'])).canWithdraw).toBe(false)
  })

  it('offers the deletion of a draft to an admin and to its author, never of a submitted or published record', async () => {
    protocol = { ...protocol, status: 'draft', submitted_by: null, submitted_at: null }
    expect((await lifecycle('admin2', ['council-admin'])).canDelete).toBe(true)
    expect((await lifecycle('author', ['member'])).canDelete).toBe(true)
    expect((await lifecycle('v2', ['member'])).canDelete).toBe(false)
    protocol = { ...protocol, status: 'submitted', submitted_by: 'submitter' }
    expect((await lifecycle('admin2', ['council-admin'])).canDelete).toBe(false)
    protocol = { ...protocol, status: 'published' }
    expect((await lifecycle('admin2', ['council-admin'])).canDelete).toBe(false)
  })

  it('names the people who could approve with the way they may, in the order of the count', async () => {
    const out = await lifecycle('submitter', ['council-admin'])
    expect(out.eligibleApprovers).toEqual([
      { name: 'Cora Beispiel', roles: ['admin'] },
      { name: 'Ben Beispiel', roles: ['voting'] },
    ])
    expect(out.unnamedApprovers).toBe(0)
  })

  it('counts a person without a real name instead of showing an account name or an address', async () => {
    h.listRealmRoleMembers.mockImplementation(async (role: string) =>
      role === 'council-admin'
        ? [person('submitter', 'Anna'), { id: 'admin3', username: 'dana@example.org', enabled: true }]
        : [],
    )
    const out = await lifecycle('submitter', ['council-admin'])
    expect(out.eligibleApprovers).toEqual([{ name: 'Ben Beispiel', roles: ['voting'] }])
    expect(out.unnamedApprovers).toBe(1)
    expect(JSON.stringify(out)).not.toContain('example.org')
  })

  it('counts a roster member whose only name is an address instead of showing it', async () => {
    // a voting member whose account has no first or last name: the lookup falls back to the account
    // name, which here is an e-mail address and must not reach the list of approvers
    h.listOrgUnitMembers.mockResolvedValue([member('submitter'), member('v2'), member('v3'), member('guest', false)])
    h.getUser.mockImplementation(async (id: string) =>
      id === 'v3' ? { id, username: 'x@example.org', enabled: true } : person(id, id === 'submitter' ? 'Anna' : 'Ben'),
    )
    const out = await lifecycle('submitter', ['council-admin'])
    expect(out.eligibleApprovers).toEqual([
      { name: 'Cora Beispiel', roles: ['admin'] },
      { name: 'Ben Beispiel', roles: ['voting'] },
    ])
    expect(out.unnamedApprovers).toBe(1)
    expect(JSON.stringify(out)).not.toContain('example.org')
  })

  it('counts an admin outside the roster who has no first or last name, whatever the account name looks like', async () => {
    h.listRealmRoleMembers.mockImplementation(async (role: string) =>
      role === 'council-admin'
        ? [person('submitter', 'Anna'), { id: 'admin3', username: 'dana', enabled: true }]
        : [],
    )
    const out = await lifecycle('submitter', ['council-admin'])
    expect(out.eligibleApprovers).toEqual([{ name: 'Ben Beispiel', roles: ['voting'] }])
    expect(out.unnamedApprovers).toBe(1)
    expect(JSON.stringify(out)).not.toContain('dana')
  })

  it('names nobody when Keycloak cannot be asked, and when the protocol is not submitted', async () => {
    h.listRealmRoleMembers.mockRejectedValue(new Error('down'))
    expect((await lifecycle('submitter', ['council-admin'])).eligibleApprovers).toBeNull()
    h.listRealmRoleMembers.mockResolvedValue([])
    protocol = { ...protocol, status: 'published' }
    expect((await lifecycle('submitter', ['council-admin'])).eligibleApprovers).toBeNull()
  })
})

describe('protocol page load: names that cannot be resolved', () => {
  let warn: MockInstance<typeof console.warn>
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => warn.mockRestore())

  const lines = () => warn.mock.calls.map((c) => c.map(String).join(' '))

  it('answers "Unbekannt" and logs one line for a submitter outside the roster whose lookup fails', async () => {
    protocol = { ...protocol, submitted_by: 'gone-user' }
    h.getUser.mockImplementation(async (id: string) => {
      if (id === 'gone-user') throw new KcAdminError(404, 'User not found')
      return person(id, 'Ben')
    })
    const { approval } = await run('admin2', ['council-admin'])
    expect(approval.submitted?.name).toBe('Unbekannt')
    const mine = lines().filter((l) => l.includes('gone-user'))
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatch(/submitter/)
    expect(mine[0]).toMatch(/404/)
  })

  it('never hands a member the raw id: a roster member whose lookup fails is "Unbekannt" in the record and the roster, logged once', async () => {
    h.getUser.mockImplementation(async (id: string) => {
      if (id === 'submitter') throw new KcAdminError(503, 'down')
      return person(id, 'Ben')
    })
    const out = await run('admin2', ['council-admin'])
    expect(out.approval.submitted?.name).toBe('Unbekannt')
    const names = [...out.attendance, ...out.advisoryAttendance].map((a) => a.displayName)
    expect(names).not.toContain('submitter')
    expect(names).toContain('Unbekannt')
    expect(lines().filter((l) => l.includes('submitter'))).toHaveLength(1)
    expect(JSON.stringify(out)).not.toMatch(/"name":"submitter"/)
  })

  it('names an approver whose lookup fails "Unbekannt" and logs which lookup it was, without a token or a message body', async () => {
    protocol = { ...protocol, status: 'published', approved_by: 'gone-approver', approved_at: '2026-06-23T10:15:00.000Z' }
    h.getUser.mockImplementation(async (id: string) => {
      if (id === 'gone-approver') throw new Error('Bearer abc.def secret body')
      return person(id, 'Ben')
    })
    const { approval } = await run('admin2', ['council-admin'])
    expect(approval.approved?.name).toBe('Unbekannt')
    const mine = lines().filter((l) => l.includes('gone-approver'))
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatch(/approver/)
    expect(mine[0]).not.toMatch(/Bearer|secret/)
  })

  it('logs nothing when every name resolves', async () => {
    await run('admin2', ['council-admin'])
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('protocol page load: an account without a name whose user name is an address', () => {
  beforeEach(() => {
    h.getUser.mockImplementation(async (id: string) => (id === 'v2' ? { id, username: 'x.person@example.org', enabled: true } : person(id, 'Ben')))
  })
  const nameOfV2 = async (roles: string[]) => (await run('guest', roles)).attendance.find((a) => a.user_id === 'v2')!.displayName

  it('is shown to an ordinary member by a mark', async () => {
    expect(await nameOfV2(['member'])).toMatch(/^#[2-9A-Z]{4}$/)
  })

  it('keeps the user name for a council admin', async () => {
    expect(await nameOfV2(['council-admin'])).toBe('x.person@example.org')
  })
})
