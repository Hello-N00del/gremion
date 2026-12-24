// @vitest-environment node
//
// The member area of a committee admin without a realm role (user management): the rail and the member page lead to the invite pages for who may use
// them, and the layout and the page guard admit the pages of the area. The rights are evaluated by the real rules over made-up facts. In app mode
// nothing of it is offered or served.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { vendorRoleFacts, type Facts, type GrantFact } from '@gremion/rights'

const V = '00000000-0000-7000-8000-0000000000b0'
const B1 = '00000000-0000-7000-8000-0000000000b1'
const U1 = '00000000-0000-7000-8000-0000000000c1'

const h = vi.hoisted(() => ({
  source: 'kernel' as 'app' | 'kernel' | 'down',
  grants: [] as unknown[],
  mode: 'shadow' as 'shadow' | 'decide' | 'down',
}))

vi.mock('$lib/server/rollout', () => ({
  getRollout: vi.fn(async (key: string) => {
    if (key !== 'roster.source') {
      if (h.mode === 'down') throw new Error('unreadable')
      return h.mode
    }
    if (h.source === 'down') throw new Error('unreadable')
    return h.source
  }),
  getRolloutFresh: vi.fn(async () => h.source),
}))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/rights/shadow', () => ({ shadowLog: vi.fn(async () => {}), reportOnce: vi.fn() }))
vi.mock('$lib/rights/load', () => ({
  loadFacts: vi.fn(async (): Promise<Facts> => ({
    grants: h.grants as GrantFact[],
    unitBody: new Map([[U1, B1]]),
    verwaltungBodyId: V,
    roles: vendorRoleFacts(),
    now: new Date('2026-12-16T12:00:00Z'),
    disabledModules: new Set(),
    votingUnits: new Set(),
    officeUnits: new Set(),
    accountActive: true,
  })),
}))
vi.mock('$lib/server/members/member-view', () => ({ listMembers: vi.fn(async () => []) }))

import { filterNavForSession, navSchema, type NavItem } from '$lib/components/layout/nav-schema'
import { makeAuthHelpers } from '$lib/auth/group-helpers'
import { Role } from '$lib/auth/types'
import { filterNavByRights } from '$lib/rights/nav'
import { pageVerdict } from '$lib/rights/page-guard'
import { load as layoutLoad } from './+layout.server'
import { load as pageLoad } from './+page.server'

const role = (roleKey: string, resourceId: string | null): GrantFact => ({ kind: 'role', roleKey, bodyId: B1, resourceId, validFrom: new Date(0), validUntil: null, state: 'active' }) as GrantFact

const COMMITTEE_ADMIN = [role('body_admin', U1)]
const MEMBER_ONLY = [role('member', U1)]
const person = { id: 'sub-admin', roles: [] as Role[] }
const locals = () => ({ auth: async () => ({ user: person }) })

const hrefs = (nav: readonly NavItem[]): string[] => nav.flatMap((i) => (i.kind === 'section' ? hrefs(i.children) : [i.href]))
const rail = async (): Promise<string[]> => hrefs(await filterNavByRights(filterNavForSession(navSchema, makeAuthHelpers({ user: { groups: [] } }), [Role.Guest]), person))

beforeEach(() => {
  h.source = 'kernel'
  h.grants = COMMITTEE_ADMIN
})

describe('the rail of a committee admin without a realm role', () => {
  it('leads to the invite page and to the open invitations once the roster is in the kernel', async () => {
    expect(await rail()).toEqual(expect.arrayContaining(['/members/roles', '/members/offices', '/members/invite', '/members/pending']))
  })

  it.each([
    ['a member without the invite right', 'kernel' as const, MEMBER_ONLY],
    ['the roster kept in the app', 'app' as const, COMMITTEE_ADMIN],
    ['a roster source that cannot be read', 'down' as const, COMMITTEE_ADMIN],
  ])('shows neither for %s', async (_case, source, grants) => {
    h.source = source
    h.grants = grants
    const shown = await rail()
    expect(shown).not.toContain('/members/invite')
    expect(shown).not.toContain('/members/pending')
  })
})

describe('the member page', () => {
  const load = async () => (await pageLoad({ locals: locals() } as never)) as Record<string, unknown>

  it('says that this person may invite, so the page links to the invite pages', async () => {
    expect((await load()).canInvite).toBe(true)
  })

  it.each([
    ['a member without the invite right', 'kernel' as const, MEMBER_ONLY],
    ['the roster kept in the app', 'app' as const, COMMITTEE_ADMIN],
    ['a roster source that cannot be read', 'down' as const, COMMITTEE_ADMIN],
  ])('loads as before for %s', async (_case, source, grants) => {
    h.source = source
    h.grants = grants
    expect(await load()).toEqual({ members: [], isAdmin: false })
  })
})

// the layout above every page of the area, and the guard of the request hook that runs before it
const PAGES = [
  ['/members', '/members', {}],
  ['/members/committees/[id]', `/members/committees/${U1}`, { id: U1 }],
  ['/members/roles', '/members/roles', {}],
  ['/members/offices', '/members/offices', {}],
  ['/members/invite', '/members/invite', {}],
  ['/members/pending', '/members/pending', {}],
] as const

const guard = (route: string, path: string, params: Record<string, string>) =>
  pageVerdict({ event: { locals: {}, route: { id: route }, params }, user: person, path, pageAccess: { members: Role.Member } })

const layout = () => layoutLoad({ locals: locals(), url: new URL('http://fixture.test/members') } as never)

describe('the pages of the area', () => {
  it.each(PAGES)('admit the committee admin to %s on the kernel roster', async (route, path, params) => {
    expect((await guard(route, path, params)).allow).toBe(true)
    await expect(layout()).resolves.toMatchObject({ isAdmin: false })
  })

  it.each(PAGES)('do not serve %s to the same person while the roster is kept in the app', async (route, path, params) => {
    h.source = 'app'
    expect((await guard(route, path, params)).allow).toBe(false)
    await expect(layout()).rejects.toMatchObject({ status: 303, location: '/auth/login' })
  })
})

describe('the account switch of the member list', () => {
  const load = async () => {
    const session = { user: { id: 'sub-admin', roles: [Role.CouncilAdmin], preferredUsername: 'admin' } }
    return (await (pageLoad as (e: unknown) => Promise<Record<string, unknown>>)({ locals: { auth: async () => session } })) as Record<string, unknown>
  }

  it('is left to the old role while that role decides the route', async () => {
    h.source = 'kernel'
    h.mode = 'shadow'
    h.grants = MEMBER_ONLY
    expect(await load()).not.toHaveProperty('mayToggle')
  })

  it('is left to the old role, and the failure logged, while the mode cannot be read', async () => {
    h.source = 'kernel'
    h.mode = 'down'
    h.grants = MEMBER_ONLY
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await load()).not.toHaveProperty('mayToggle')
    expect(logged.mock.calls).toEqual([['[members] the account switches are not told apart (Error)']])
    logged.mockRestore()
    h.mode = 'shadow'
  })

  it('is taken away where the right decides and is missing', async () => {
    h.source = 'kernel'
    h.mode = 'decide'
    h.grants = MEMBER_ONLY
    expect(await load()).toMatchObject({ isAdmin: true, mayToggle: false })
    h.grants = [{ ...role('council_admin', null), bodyId: V }]
    expect(await load()).not.toHaveProperty('mayToggle')
    h.mode = 'shadow'
  })
})
