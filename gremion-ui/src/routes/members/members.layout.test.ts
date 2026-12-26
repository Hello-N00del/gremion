// @vitest-environment node
//
// The pre-existing gates of the members pages (user management): the old role admits as it did, and once the roster is in the kernel a committee admin
// without that role is admitted by the right. Nobody the old gate admitted is ever turned away, and while the roster is in the app nothing changes.
// The committee page's loader hands the page the roster controls of the kernel roster and never an id where a name is missing.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'

const h = vi.hoisted(() => ({
  source: 'app' as 'app' | 'kernel' | 'unreadable',
  rights: new Set<string>(),
  asked: [] as string[],
  visibility: 'all_members' as 'all_members' | 'committee_only',
  unitMember: false,
  members: [] as unknown[],
  resources: [] as unknown[],
  roles: [] as unknown[],
  assignments: {} as Record<string, unknown>,
  directory: {} as Record<string, { firstName: string; lastName: string; username: string }>,
  units: [] as Array<{ id: string; parent_id: string | null; kind: string; name: string }>,
  unitsRead: 0,
  catalogue: 'readable' as 'readable' | 'broken',
}))
const holds = (right: string, scope: unknown) => {
  const unit = typeof scope === 'object' && scope !== null ? (scope as { unit: string }).unit : null
  return h.rights.has(unit === null ? right : `${right}@${unit}`)
}

vi.mock('$lib/server/rollout', () => ({
  getRollout: vi.fn(async (key: string) => {
    if (h.source === 'unreadable') throw new Error('unreadable')
    return key === 'roster.source' ? h.source : 'shadow'
  }),
}))
vi.mock('$lib/rights/can', () => ({
  canStrict: vi.fn(async (_u: unknown, right: string, scope: unknown) => {
    h.asked.push(right)
    return holds(right, scope)
  }),
  can: vi.fn(async (_u: unknown, right: string, scope: unknown) => {
    h.asked.push(right)
    return holds(right, scope)
  }),
}))
vi.mock('$lib/rights/shadow', () => ({ shadowLog: vi.fn(async () => {}), reportOnce: vi.fn() }))
// the group setting's read has its own integration test; here: who the loader reads it for
const groupRead = vi.hoisted(() => vi.fn(async (_unit: string) => ({ current: 'helper', roles: [] })))
vi.mock('$lib/server/members-admin/terms', async (importOriginal) => ({ ...(await importOriginal<typeof import('$lib/server/members-admin/terms')>()), groupMemberSetting: groupRead }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: vi.fn(async (id: string) => ({ id, name: 'Vorstand', kind: 'committee', visibility: h.visibility })),
  isMemberOf: vi.fn(async () => h.unitMember),
  listOrgUnitMembers: vi.fn(async () => [...h.members]),
  listOrgUnits: vi.fn(async () => {
    h.unitsRead++
    return [...h.units]
  }),
}))
vi.mock('$lib/server/governance/governance-db', () => ({
  listRoles: vi.fn(async () => [...h.roles]),
  listHistory: vi.fn(async () => []),
  getActiveAssignment: vi.fn(async (roleId: string) => h.assignments[roleId] ?? null),
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({ getResources: vi.fn(async () => [...h.resources]) }))
vi.mock('$lib/server/protocols/protocol-db', () => ({ countPublishedProtocols: vi.fn(async () => 0) }))
vi.mock('$lib/server/governance/org-schema', () => ({
  loadOrgSchema: async () => {
    if (h.catalogue === 'broken') throw new TypeError('a value the log must not carry')
    return { kinds: { committee: { label: 'Referat', allowedParentKinds: ['council', 'committee'] } } }
  },
}))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClient: () => ({
    getUser: async (id: string) => {
      const user = h.directory[id]
      if (!user) throw new Error('unknown user')
      return user
    },
  }),
  getKeycloakAdminClientForCurrentTenant: () => ({}),
}))

import { load as membersLayout } from './+layout.server'
import { load as committeeLayout } from './committees/[id]/+layout.server'
import { load as committeePage } from './committees/[id]/+page.server'

const UNIT = '00000000-0000-7000-8000-000000000001'
const OTHER = '00000000-0000-7000-8000-000000000002'

const locals = (roles: Role[] | null) => ({ auth: async () => (roles === null ? null : { user: { id: 'p1', roles, groups: [] } }) })
const openMembers = (roles: Role[] | null) => membersLayout({ locals: locals(roles), url: new URL('http://x/members') } as never) as Promise<Record<string, unknown>>
const openCommittee = (roles: Role[] | null, routeId = '/members/committees/[id]') =>
  committeeLayout({ locals: locals(roles), params: { id: UNIT }, route: { id: routeId } } as never) as Promise<Record<string, unknown>>
const openPage = (roles: Role[]) =>
  committeePage({ params: { id: UNIT }, locals: locals(roles), parent: async () => ({ committee: { id: UNIT, name: 'Vorstand', kind: 'committee' } }) } as never) as Promise<any>

beforeEach(() => {
  h.source = 'app'
  h.rights = new Set()
  h.asked = []
  h.visibility = 'all_members'
  h.unitMember = false
  h.members = []
  h.resources = []
  h.roles = []
  h.assignments = {}
  h.directory = {}
  h.units = []
  h.unitsRead = 0
  h.catalogue = 'readable'
})

const OLD_MEMBERS: Role[] = [Role.Member, Role.Finance, Role.CouncilAdmin, Role.ITAdmin]

describe('/members', () => {
  it.each(OLD_MEMBERS)('roster in the app: %s opens it and gets exactly what it got', async (role) => {
    const data = await openMembers([role])
    expect(Object.keys(data).sort()).toEqual(['isAdmin', 'user'])
    expect(data.isAdmin).toBe(role === Role.CouncilAdmin || role === Role.ITAdmin)
    expect(h.asked).toEqual([])
  })

  it('a guest and a visitor are sent to the sign-in as before, in both modes', async () => {
    for (const source of ['app', 'kernel', 'unreadable'] as const) {
      h.source = source
      await expect(openMembers([Role.Guest])).rejects.toMatchObject({ status: 303, location: '/auth/login' })
      await expect(openMembers(null)).rejects.toMatchObject({ status: 303, location: '/auth/login' })
    }
  })

  it('roster in the kernel: a member whose standing carries no members right (a helper) still opens it', async () => {
    h.source = 'kernel'
    await expect(openMembers([Role.Member])).resolves.toMatchObject({ isAdmin: false })
  })

  it('roster in the kernel: a committee admin without the realm role is admitted by the right', async () => {
    h.source = 'kernel'
    h.rights = new Set(['idt.members.view'])
    await expect(openMembers([])).resolves.toMatchObject({ isAdmin: false })
  })

  it('an unreadable roster source leaves the old gate alone', async () => {
    h.source = 'unreadable'
    await expect(openMembers([Role.Member])).resolves.toMatchObject({ isAdmin: false })
  })
})

describe('/members/committees/[id]', () => {
  it.each(OLD_MEMBERS)('roster in the app: %s opens an open committee as before', async (role) => {
    await expect(openCommittee([role])).resolves.toMatchObject({ committee: { id: UNIT } })
    expect(h.asked).toEqual([])
  })

  it('roster in the app: a closed committee stays closed to a member who is not in it', async () => {
    h.visibility = 'committee_only'
    h.rights = new Set([`idt.membership.manage@${UNIT}`, `idt.members.view@${UNIT}`])
    await expect(openCommittee([Role.Member])).rejects.toMatchObject({ status: 404 })
  })

  it('a guest is sent to the sign-in as before', async () => {
    for (const source of ['app', 'kernel'] as const) {
      h.source = source
      await expect(openCommittee([Role.Guest])).rejects.toMatchObject({ status: 303, location: '/auth/login' })
    }
  })

  it('roster in the kernel: a committee admin without the realm role opens their own committee page, not another one', async () => {
    h.source = 'kernel'
    h.rights = new Set([`idt.members.view@${UNIT}`, `idt.membership.manage@${UNIT}`])
    await expect(openCommittee([])).resolves.toMatchObject({ committee: { id: UNIT } })
    h.visibility = 'committee_only'
    await expect(openCommittee([])).resolves.toMatchObject({ committee: { id: UNIT } })
    h.rights = new Set([`idt.members.view@${OTHER}`, `idt.membership.manage@${OTHER}`])
    await expect(openCommittee([])).rejects.toMatchObject({ status: 303 })
  })

  it('the admin right opens the committee page only, never the minutes or resolutions below it', async () => {
    h.source = 'kernel'
    h.visibility = 'committee_only'
    h.rights = new Set([`idt.members.view@${UNIT}`, `idt.membership.manage@${UNIT}`])
    for (const route of ['/members/committees/[id]/protokolle', '/members/committees/[id]/beschluesse']) {
      await expect(openCommittee([Role.Member], route)).rejects.toMatchObject({ status: 404 })
    }
  })
})

describe('the committee page loader', () => {
  const assignment = (userId: string) => ({ id: 't1', role_id: 'r1', user_keycloak_id: userId, start_date: '2026-01-01', end_date: null, status: 'active' })

  it('roster in the app: no roster flags, no right asked, names as before', async () => {
    h.members = [{ id: 'm1', user_keycloak_id: 'gone', membership_type: 'elected', voting: true }]
    const data = await openPage([Role.CouncilAdmin])
    expect('roster' in data).toBe(false)
    expect('rights' in data).toBe(false)
    expect(data.members[0].displayName).toBe('gone')
    expect(h.asked).toEqual([])
  })

  it('gives the error text of a service to a council admin only, and the state of the service to every reader', async () => {
    h.resources = [{ subsystem: 'matrix', status: 'failed', last_error: 'PUT /users/ada.example failed', updated_at: '2030-01-01', external_id: '!r:x' }]
    const admin = await openPage([Role.CouncilAdmin])
    expect(admin.resources[0]).toMatchObject({ status: 'failed', made: true, last_error: 'PUT /users/ada.example failed' })
    const reader = await openPage([Role.Member])
    expect(reader.resources[0]).toMatchObject({ status: 'failed', made: true, last_error: null })
    expect(JSON.stringify(reader)).not.toContain('ada.example')
  })

  it('roster in the kernel: the controls follow the rights in this committee', async () => {
    h.source = 'kernel'
    h.rights = new Set([`idt.membership.manage@${UNIT}`])
    const data = await openPage([])
    expect(data.roster).toBe('kernel')
    expect(data.rights).toEqual({ editRoster: true, editRoles: false, editStructure: false, editUnit: false })
  })

  it('hands the group setting to a person who manages the roles of this committee, and to nobody else', async () => {
    groupRead.mockClear()
    h.rights = new Set([`idt.role.manage@${UNIT}`])
    expect('groupSetting' in (await openPage([Role.CouncilAdmin]))).toBe(false)
    h.source = 'kernel'
    h.rights = new Set([`idt.membership.manage@${UNIT}`])
    expect('groupSetting' in (await openPage([Role.CouncilAdmin]))).toBe(false)
    expect(groupRead).not.toHaveBeenCalled()
    h.rights = new Set([`idt.role.manage@${UNIT}`])
    expect((await openPage([])).groupSetting).toEqual({ current: 'helper', roles: [] })
    expect(groupRead).toHaveBeenCalledWith(UNIT)
  })

  it('roster in the kernel: an erased holder and an unknown account show a marker, never an id', async () => {
    h.source = 'kernel'
    h.members = [{ id: 'm1', user_keycloak_id: '00000000-0000-7000-8000-00000000dead', membership_type: 'elected', voting: true }]
    h.roles = [{ id: 'r1', name: 'Vorsitz' }]
    h.assignments = { r1: assignment('erased') }
    const data = await openPage([Role.CouncilAdmin])
    expect(data.members[0].displayName).toBe('Name nicht verfügbar')
    expect(data.roles[0].currentAssignment.displayName).toBe('[gelöschtes Mitglied]')
  })
})

// Where the committee can be moved. The server asks for the right over the new parent as well as over the committee, so the page is only sent units
// the person can really choose, and no other unit's name.
describe('the committee page loader: move choices', () => {
  const TOP = '00000000-0000-7000-8000-00000000000a'
  const SIBLING = '00000000-0000-7000-8000-00000000000b'
  const FOREIGN = '00000000-0000-7000-8000-00000000000c'
  const manages = (...units: string[]) => new Set(units.map((u) => `idt.structure.manage@${u}`))
  const open = (parentId: string | null = TOP) =>
    committeePage({ params: { id: UNIT }, locals: locals([]), parent: async () => ({ committee: { id: UNIT, parent_id: parentId, name: 'Vorstand', kind: 'committee' } }) } as never) as Promise<any>

  beforeEach(() => {
    h.source = 'kernel'
    h.units = [
      { id: TOP, parent_id: null, kind: 'council', name: 'Council' },
      { id: UNIT, parent_id: TOP, kind: 'committee', name: 'Vorstand' },
      { id: SIBLING, parent_id: TOP, kind: 'committee', name: 'Finance' },
      { id: FOREIGN, parent_id: TOP, kind: 'committee', name: 'Closed' },
    ]
  })

  it('says whether the person manages the structure here', async () => {
    h.rights = manages(UNIT)
    expect((await open()).rights.editStructure).toBe(true)
    h.rights = manages(SIBLING)
    expect((await open()).rights.editStructure).toBe(false)
  })

  it('offers the parent it has and the units the person manages, and names no other unit', async () => {
    h.rights = manages(UNIT, SIBLING)
    expect((await open()).moveParents).toEqual([{ id: TOP, name: 'Council' }, { id: SIBLING, name: 'Finance' }])
  })

  it('offers every unit to a person who manages them all', async () => {
    h.rights = manages(UNIT, TOP, SIBLING, FOREIGN)
    expect((await open()).moveParents.map((u: { name: string }) => u.name)).toEqual(['Council', 'Finance', 'Closed'])
  })

  it('offers no move when the parent it has is the only choice', async () => {
    h.rights = manages(UNIT, TOP)
    expect('moveParents' in (await open())).toBe(false)
  })

  it('reads no unit for a top unit, without the right, or while the roster is kept in the app', async () => {
    h.rights = manages(UNIT, SIBLING)
    expect('moveParents' in (await open(null))).toBe(false)
    h.rights = manages(SIBLING)
    expect('moveParents' in (await open())).toBe(false)
    h.source = 'app'
    h.rights = manages(UNIT, SIBLING)
    expect('moveParents' in (await open())).toBe(false)
    expect(h.unitsRead).toBe(0)
  })

  it('offers no move when the kind catalogue cannot be read, and logs the error by its name only', async () => {
    h.rights = manages(UNIT, SIBLING)
    h.catalogue = 'broken'
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const data = await open()
    expect('moveParents' in data).toBe(false)
    expect(data.rights.editStructure).toBe(true)
    expect(JSON.stringify(log.mock.calls)).toContain('TypeError')
    expect(JSON.stringify(log.mock.calls)).not.toContain('a value the log must not carry')
    log.mockRestore()
  })
})
