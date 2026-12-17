// The page guard (user management, U5; Review Focus 3 and 4): a committee admin with no realm role reaches the pages below
// `/members` that their right opens, the old gate keeps admitting everybody it admitted, and nothing new is served before the
// roster is moved. The rights core is real (evaluator and wrapper); only the facts, the rollout flags and the log are stood in.
import { evaluate, vendorRoleFacts, type Facts, type GrantFact } from '@gremion/rights'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import { composePageAccess } from '$lib/modules/registry'
import type { ModulePage } from '$lib/modules/types'

const A = '0192f3e0-1a2b-7c3d-8e4f-00000000000a'
const B = '0192f3e0-1a2b-7c3d-8e4f-00000000000b'
const BODY_A = '0192f3e0-1a2b-7c3d-8e4f-0000000000a1'
const BODY_B = '0192f3e0-1a2b-7c3d-8e4f-0000000000b1'

const h = vi.hoisted(() => ({
  facts: new Map<string, unknown>(),
  loadCalls: 0,
  loadFails: false,
  rollout: new Map<string, string>(),
  logged: [] as Record<string, unknown>[],
}))

vi.mock('./load', () => ({
  loadFacts: async (user: { id: string }) => {
    h.loadCalls++
    if (h.loadFails) throw new Error('facts unreadable')
    return h.facts.get(user.id) ?? floor()
  },
}))
vi.mock('$lib/server/rollout', () => ({
  getRollout: async (key: string) => h.rollout.get(key) ?? (key === 'roster.source' ? 'app' : 'shadow'),
}))
vi.mock('./shadow', () => ({
  shadowLog: async (e: Record<string, unknown>) => void h.logged.push(e),
  reportOnce: () => {},
}))

import { matchPathPage, pageVerdict } from './page-guard'

function floor(): Facts {
  return { grants: [], unitBody: new Map(), verwaltungBodyId: null, roles: new Map(), now: new Date(), disabledModules: new Set(), votingUnits: new Set(), officeUnits: new Set(), accountActive: false }
}
function withGrant(roleKey: string, bodyId: string, resourceId: string | null): Facts {
  const grant: GrantFact = { kind: 'role', roleKey, bodyId, resourceId, validFrom: new Date(Date.now() - 86_400_000), validUntil: null, state: 'active' }
  return { ...floor(), accountActive: true, grants: [grant], unitBody: new Map([[A, BODY_A], [B, BODY_B]]), roles: vendorRoleFacts() }
}

const pageAccess = composePageAccess()
const NEW_PAGE: ModulePage = { segment: 'members/roles', right: 'idt.role.manage' }
const INVITE_PAGE: ModulePage = { segment: 'members/invite', right: 'idt.invite.send' }
const COMMITTEE_PAGE: ModulePage = { segment: 'members/committees/[id]', right: 'idt.membership.manage', rightMode: 'legacy-or-can', unitParam: 'id' }
const MEMBERS_PAGE: ModulePage = { segment: 'members', minRole: Role.Member, right: 'idt.members.view', rightMode: 'legacy-or-can' }
const PLAIN_PAGE: ModulePage = { segment: 'protokolle', minRole: Role.Guest }

const ev = (routeId: string, params: Record<string, string> = {}) => ({ locals: {}, route: { id: routeId }, params })
const input = (roles: Role[], routeId: string, path: string, params: Record<string, string> = {}, id = 'u1') => ({
  event: ev(routeId, params), user: { id, roles }, path, pageAccess,
  pages: [MEMBERS_PAGE, PLAIN_PAGE], pathPages: [NEW_PAGE, INVITE_PAGE, COMMITTEE_PAGE],
})

beforeEach(() => {
  h.facts.clear()
  h.loadCalls = 0
  h.loadFails = false
  h.rollout.clear()
  h.logged.length = 0
})

describe('matching the route id', () => {
  it('the longest path entry that is a prefix wins; a sibling literal route does not match a parameter entry', () => {
    const deeper: ModulePage = { segment: 'members/committees/[id]/protokolle', right: 'idt.members.view' }
    expect(matchPathPage('/members/committees/[id]/protokolle/new', [COMMITTEE_PAGE, deeper])?.segment).toBe('members/committees/[id]/protokolle')
    expect(matchPathPage('/members/committees/[id]', [COMMITTEE_PAGE, deeper])?.segment).toBe('members/committees/[id]')
    expect(matchPathPage('/members/committees/new', [COMMITTEE_PAGE])).toBeUndefined()
    expect(matchPathPage('/members/rolesx', [NEW_PAGE])).toBeUndefined()
    expect(matchPathPage(null, [NEW_PAGE])).toBeUndefined()
  })
})

describe("roster.source = 'kernel': a committee admin with no realm role", () => {
  beforeEach(() => {
    h.rollout.set('roster.source', 'kernel')
    h.facts.set('admin-a', withGrant('body_admin', BODY_A, A))
  })

  it('opens /members/roles and the page of their own committee', async () => {
    expect(await pageVerdict(input([Role.Guest], '/members/roles', '/members/roles', {}, 'admin-a'))).toEqual({ allow: true })
    expect(await pageVerdict(input([Role.Guest], '/members/committees/[id]', `/members/committees/${A}`, { id: A }, 'admin-a'))).toEqual({ allow: true })
  })

  it('the new pages are asked as "held in any unit": a body admin passes, a plain member and a committee admin of nothing do not', async () => {
    h.facts.set('member', withGrant('member', BODY_A, null))
    for (const [route, path] of [['/members/roles', '/members/roles'], ['/members/invite', '/members/invite']] as const) {
      expect(await pageVerdict(input([Role.Guest], route, path, {}, 'admin-a')), route).toEqual({ allow: true })
      expect((await pageVerdict(input([Role.Member], route, path, {}, 'member'))).allow, route).toBe(false)
      expect((await pageVerdict(input([Role.Member], route, path, {}, 'nobody'))).allow, route).toBe(false)
    }
  })

  it('is turned away from the page of another committee', async () => {
    expect((await pageVerdict(input([Role.Guest], '/members/committees/[id]', `/members/committees/${B}`, { id: B }, 'admin-a'))).allow).toBe(false)
  })

  it('opens /members through the right (can-only admission), and that admission is logged once', async () => {
    expect(await pageVerdict(input([Role.Guest], '/members', '/members', {}, 'admin-a'))).toEqual({ allow: true })
    expect(h.logged).toHaveLength(1)
    expect(h.logged[0]).toMatchObject({ oldAllow: false, newAllow: true, tag: 'legacy_or_can' })
  })

  it('a plain member without grants still opens /members (the old half); the old admission can() would not give is logged', async () => {
    expect(await pageVerdict(input([Role.Member], '/members', '/members'))).toEqual({ allow: true })
    expect(h.logged).toHaveLength(1)
    expect(h.logged[0]).toMatchObject({ oldAllow: true, newAllow: false, tag: 'legacy_or_can' })
  })

  it('a helper (no members.view right) still opens /members while the projection gives the realm role member', async () => {
    h.facts.set('helper', withGrant('helper', BODY_A, A))
    expect(evaluate(h.facts.get('helper') as Facts, 'idt.members.view', 'customer')).toBe(false)
    expect(await pageVerdict(input([Role.Member], '/members', '/members', {}, 'helper'))).toEqual({ allow: true })
  })

  it('a person with no grants and no role is turned away from the new pages and from /members', async () => {
    expect((await pageVerdict(input([Role.Guest], '/members/roles', '/members/roles'))).allow).toBe(false)
    expect((await pageVerdict(input([Role.Guest], '/members', '/members'))).allow).toBe(false)
  })
})

describe("roster.source = 'app' (every customer until its own cutover)", () => {
  it('the new pages are not served: the visitor is sent to /members, whatever they hold', async () => {
    h.facts.set('admin-a', withGrant('body_admin', BODY_A, A))
    expect(await pageVerdict(input([Role.ITAdmin], '/members/roles', '/members/roles', {}, 'admin-a'))).toEqual({ allow: false, to: '/members' })
  })

  it('/members and the committee page are decided by the old gate alone: can() is not asked, nothing is logged', async () => {
    h.loadFails = true
    expect(await pageVerdict(input([Role.Member], '/members', '/members'))).toEqual({ allow: true })
    expect((await pageVerdict(input([Role.Guest], '/members', '/members'))).allow).toBe(false)
    expect(await pageVerdict(input([Role.Member], '/members/committees/[id]', `/members/committees/${A}`, { id: A }))).toEqual({ allow: true })
    expect((await pageVerdict(input([Role.Guest], '/members/committees/[id]', `/members/committees/${A}`, { id: A }))).allow).toBe(false)
    expect(h.loadCalls).toBe(0)
    expect(h.logged).toEqual([])
  })
})

describe('segment pages', () => {
  it('a page with a right goes through the wrapper once per request: shadow keeps the old answer, deny still denies', async () => {
    const page: ModulePage = { segment: 'members', minRole: Role.Member, right: 'idt.members.view' }
    const base = { ...input([Role.Guest], '/members', '/members'), pages: [page], pathPages: [] }
    expect((await pageVerdict(base)).allow).toBe(false)
    expect(h.loadCalls).toBe(1)
    h.loadCalls = 0
    expect((await pageVerdict({ ...base, user: { id: 'u1', roles: [Role.Member] } })).allow).toBe(true)
    expect(h.loadCalls).toBe(1)
  })

  it('a page without a right is decided exactly as before and reads nothing', async () => {
    h.loadFails = true
    expect(await pageVerdict(input([Role.Guest], '/protokolle', '/protokolle'))).toEqual({ allow: true })
    expect((await pageVerdict(input([Role.Guest], '/members', '/members'))).allow).toBe(false)
  })

  it('a failing rights read never takes an old admission away, for every role, on a page that carries a right', async () => {
    h.loadFails = true
    const page: ModulePage = { segment: 'members', minRole: Role.Member, right: 'idt.members.view' }
    for (const r of [Role.Guest, Role.Member, Role.Finance, Role.CouncilAdmin, Role.Vorstand, Role.ITAdmin, Role.Auditor]) {
      const verdict = await pageVerdict({ ...input([r], '/members', '/members'), pages: [page], pathPages: [] })
      expect(verdict.allow, String(r)).toBe([Role.Member, Role.Finance, Role.CouncilAdmin, Role.Vorstand, Role.ITAdmin].includes(r))
    }
  })
})
