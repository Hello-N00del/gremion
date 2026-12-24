// @vitest-environment node
//
// The person search of the add-member panel on the kernel roster (user management): the right that shows the panel and that the add route asks
// (idt.membership.manage in this committee) opens it, with no realm role. The rights are evaluated by the real rules over made-up facts.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { vendorRoleFacts, type Facts, type GrantFact } from '@gremion/rights'

const V = '00000000-0000-7000-8000-0000000000b0'
const B1 = '00000000-0000-7000-8000-0000000000b1'
const B2 = '00000000-0000-7000-8000-0000000000b2'
const U1 = '00000000-0000-7000-8000-0000000000c1'
const U2 = '00000000-0000-7000-8000-0000000000c2'
const NOBODY = '00000000-0000-7000-8000-0000000000c9'

const h = vi.hoisted(() => ({
  source: 'kernel' as 'app' | 'kernel',
  grants: [] as unknown[],
  found: [] as { id: string; username: string; email?: string; firstName?: string; lastName?: string }[],
  listUsers: vi.fn(),
  /** the committees: each with who is in it */
  committees: [] as { id: string; name: string; visibility: 'all_members' | 'committee_only'; members: string[] }[],
  committeesDown: false,
  committeeReads: vi.fn(),
}))

vi.mock('$lib/server/rollout', () => ({
  getRollout: vi.fn(async (key: string) => (key === 'roster.source' ? h.source : 'shadow')),
  getRolloutFresh: vi.fn(async () => h.source),
}))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/rights/shadow', () => ({ shadowLog: vi.fn(async () => {}), reportOnce: vi.fn() }))
vi.mock('$lib/rights/load', () => ({
  loadFacts: vi.fn(async (): Promise<Facts> => ({
    grants: h.grants as GrantFact[],
    unitBody: new Map([[U1, B1], [U2, B2]]),
    verwaltungBodyId: V,
    roles: vendorRoleFacts(),
    now: new Date('2026-12-16T12:00:00Z'),
    disabledModules: new Set(),
    votingUnits: new Set(),
    officeUnits: new Set(),
    accountActive: true,
  })),
}))
vi.mock('$lib/server/roster/ids', () => ({
  unitIdFor: vi.fn(),
  // the one read of the route: which committee an id names
  rosterRead: vi.fn(async (_o: unknown, fn: (tx: unknown) => unknown) =>
    fn(async (_s: TemplateStringsArray, id: string) => {
      const body = id === U1 ? B1 : id === U2 ? B2 : null
      return body === null ? [] : [{ app_unit_id: id, org_unit_id: id, body_id: body, kind_key: 'committee', state: 'active' }]
    }),
  ),
}))
vi.mock('$lib/server/members-admin/audit', () => ({ audit: vi.fn(async () => true), customerScopeId: vi.fn(async () => V) }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => ({ listUsers: h.listUsers }) }))
vi.mock('$lib/server/governance/org-units-db', () => {
  const unitsOf = (user: string) => h.committees.filter((c) => c.members.includes(user)).map((c) => c.id)
  return {
    listOrgUnits: vi.fn(async () => h.committees),
    getOrgUnitIdsForUser: vi.fn(async (id: string) => unitsOf(id)),
    getOrgUnitIdsForUsers: vi.fn(async (ids: string[]) => {
      h.committeeReads(ids)
      if (h.committeesDown) throw new Error('roster down')
      return new Map(ids.map((id) => [id, unitsOf(id)]))
    }),
  }
})

import { pageVerdict } from '$lib/rights/page-guard'
import { personMark } from '$lib/server/members/person-mark'
import { __resetRateLimits } from '$lib/server/rate-limit'
import { Role } from '$lib/auth/types'
import { GET } from './+server'

const role = (roleKey: string, bodyId: string, resourceId: string | null): GrantFact => ({ kind: 'role', roleKey, bodyId, resourceId, validFrom: new Date(0), validUntil: null, state: 'active' }) as GrantFact

const ask = async (unit: string, search: string | null = 'mia', user: unknown = { id: 'sub-admin', roles: [] }) => {
  const url = new URL(`http://fixture.test/members/committees/${unit}/candidates`)
  if (search !== null) url.searchParams.set('search', search)
  url.searchParams.set('max', '10')
  const res = await GET({ url, params: { id: unit }, locals: { user, tenant: { id: 't', realmName: 'r' } } } as never)
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  __resetRateLimits()
  h.source = 'kernel'
  h.grants = [role('body_admin', B1, U1)]
  h.found = [
    { id: 'u-mia', username: 'm.neu', email: 'mia@example.org', firstName: 'Mia', lastName: 'Neu' },
    { id: 'u-bare', username: 'bare@example.org', email: 'bare@example.org' },
    { id: 'u-sa', username: 'service-account-kernel-admin' },
  ]
  h.listUsers.mockReset()
  h.listUsers.mockImplementation(async () => h.found)
  h.committees = []
  h.committeesDown = false
  h.committeeReads.mockReset()
})

describe('GET /members/committees/[id]/candidates', () => {
  it('answers the admin of this committee, who has no realm role, with the handle and the display name and nothing else', async () => {
    const res = await ask(U1)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      success: true,
      data: [
        { id: 'u-mia', name: 'Mia Neu' },
        // no display name: the sign-in name and the address do not stand in for it
        { id: 'u-bare', name: '' },
      ],
    })
    expect(JSON.stringify(res.body)).not.toMatch(/@|m\.neu/)
    expect(h.listUsers).toHaveBeenCalledWith({ search: '*mia*', max: 5, first: 0, enabled: true })
  })

  it('answers the same to someone who also manages people', async () => {
    h.grants = [role('council_admin', V, null)]
    const res = await ask(U1)
    expect(res.status).toBe(200)
    expect(res.body.data[0]).toEqual({ id: 'u-mia', name: 'Mia Neu' })
  })

  it('leaves out a display name that holds an address', async () => {
    h.found = [{ id: 'u-odd', username: 'odd', firstName: 'odd@example.org' }]
    expect((await ask(U1)).body.data).toEqual([{ id: 'u-odd', name: '' }])
  })

  it.each(['mi', 'a b c', ' *m* ', 'x'])('asks the directory nothing for %j: at least one word of three characters', async (term) => {
    const res = await ask(U1, term)
    expect(res.status).toBe(400)
    expect(res.body.success).toBe(false)
    expect(h.listUsers).not.toHaveBeenCalled()
  })

  it('takes a short word beside a long one, which narrows the search', async () => {
    expect((await ask(U1, 'mia li')).status).toBe(200)
    expect(h.listUsers).toHaveBeenCalledWith({ search: '*mia* *li*', max: 5, first: 0, enabled: true })
  })

  it.each([['100', 5], ['3', 3], ['0', 1], ['many', 5]])('asks for max=%s as %i results', async (asked, sent) => {
    const url = new URL(`http://fixture.test/members/committees/${U1}/candidates?search=mia&max=${asked}`)
    await GET({ url, params: { id: U1 }, locals: { user: { id: 'sub-admin', roles: [] }, tenant: { id: 't', realmName: 'r' } } } as never)
    expect(h.listUsers).toHaveBeenCalledWith({ search: '*mia*', max: sent, first: 0, enabled: true })
  })

  it('answers 429 once a person has used up the searches of a minute, and asks the directory no more', async () => {
    for (let i = 0; i < 60; i++) expect((await ask(U1)).status).toBe(200)
    const res = await ask(U1)
    expect(res.status).toBe(429)
    expect(res.body.success).toBe(false)
    expect(h.listUsers).toHaveBeenCalledTimes(60)
  })

  it.each([
    ['another committee', U2, [role('body_admin', B1, U1)], 'unit_scope'],
    ['a committee that does not exist', NOBODY, [role('body_admin', B1, U1)], 'unit_scope'],
    ['a member of the committee', U1, [role('member', B1, U1)], 'forbidden'],
    ['someone with no grant', U1, [], 'forbidden'],
  ])('refuses %s and asks the directory nothing', async (_who, unit, grants, code) => {
    h.grants = grants
    const res = await ask(unit)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe(code)
    expect(h.listUsers).not.toHaveBeenCalled()
  })

  it('answers 403 without a signed-in person', async () => {
    expect((await ask(U1, 'mia', null)).status).toBe(403)
    expect(h.listUsers).not.toHaveBeenCalled()
  })

  it('answers 409 while the roster is kept in the app', async () => {
    h.source = 'app'
    const res = await ask(U1)
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('roster_not_cut_over')
    expect(h.listUsers).not.toHaveBeenCalled()
  })

  it('keeps the bounds of the member search', async () => {
    expect((await ask(U1, null)).body).toEqual({ success: true, data: [] })
    expect((await ask(U1, ' * ')).body).toEqual({ success: true, data: [] })
    expect((await ask(U1, 'a'.repeat(101))).status).toBe(400)
    expect((await ask(U1, 'a b c d e f g h i')).status).toBe(400)
    expect(h.listUsers).not.toHaveBeenCalled()
  })

  it('answers 502 when the directory cannot be asked', async () => {
    h.listUsers.mockRejectedValueOnce(new Error('down'))
    const res = await ask(U1)
    expect(res.status).toBe(502)
    expect(res.body.success).toBe(false)
  })
})

describe('two people with the same name', () => {
  const namesake = (id: string) => ({ id, username: id, email: `${id}@example.org`, firstName: 'Mia', lastName: 'Neu' })
  const committee = (id: string, name: string, members: string[], visibility: 'all_members' | 'committee_only' = 'all_members') => ({ id, name, visibility, members })

  beforeEach(() => {
    h.found = [namesake('u-one'), namesake('u-two'), { ...namesake('u-three'), firstName: 'Mira' }]
    h.committees = [committee('c-fin', 'Finance', ['u-one']), committee('c-closed', 'Closed', ['u-one', 'u-two'], 'committee_only')]
  })

  it('are told apart by the committees the viewer may see and a mark, and the answer holds nothing else', async () => {
    const res = await ask(U1, 'neu', { id: 'sub-admin', roles: [Role.Member] })
    expect(res.body.data).toEqual([
      { id: 'u-one', name: `Mia Neu (Finance, ${personMark('u-one')})` },
      { id: 'u-two', name: `Mia Neu (${personMark('u-two')})` },
      { id: 'u-three', name: 'Mira Neu' },
    ])
    expect(JSON.stringify(res.body)).not.toContain('@')
    expect(h.committeeReads).toHaveBeenCalledWith(['u-one', 'u-two'])
  })

  it('a committee admin without the member role is told no committee they are not in', async () => {
    const res = await ask(U1, 'neu', { id: 'sub-admin', roles: [] })
    expect(res.body.data.map((x: { name: string }) => x.name)).toEqual([`Mia Neu (${personMark('u-one')})`, `Mia Neu (${personMark('u-two')})`, 'Mira Neu'])
    expect(JSON.stringify(res.body)).not.toMatch(/Closed|Finance/)
  })

  it('when the committees cannot be read the search still answers, with the marks alone', async () => {
    h.committeesDown = true
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const res = await ask(U1, 'neu', { id: 'sub-admin', roles: [Role.Member] })
    expect(res.status).toBe(200)
    expect(res.body.data[0]).toEqual({ id: 'u-one', name: `Mia Neu (${personMark('u-one')})` })
    log.mockRestore()
  })

  it('with no two alike the committees are not asked at all', async () => {
    h.found = [namesake('u-one'), { ...namesake('u-three'), firstName: 'Mira' }]
    expect((await ask(U1, 'neu')).body.data.map((x: { name: string }) => x.name)).toEqual(['Mia Neu', 'Mira Neu'])
    expect(h.committeeReads).not.toHaveBeenCalled()
  })
})

// the lookup is no /api route, so the page guard of the request hook runs before it: it has to admit the same person
describe('the page guard in front of the lookup', () => {
  const guard = (unit: string) =>
    pageVerdict({
      event: { locals: {}, route: { id: '/members/committees/[id]/candidates' }, params: { id: unit } },
      user: { id: 'sub-admin', roles: [] },
      path: `/members/committees/${unit}/candidates`,
      pageAccess: { members: Role.Member },
    })

  it('admits the admin of this committee, who has no realm role, and not to another one', async () => {
    expect((await guard(U1)).allow).toBe(true)
    expect((await guard(U2)).allow).toBe(false)
  })
})
