// R29-F104-KTWIN (kernel twin of F1-FIX-04 / S3#39, D-3): the Beschlussbuch at
// /beschluesse is Guest-reachable, but its loader read the UNFILTERED
// listBeschluesse(), so a Guest -- or a Member outside the unit -- got every
// passed resolution of every committee_only unit (text, vote counts, committee
// name, protocol title).
//
// Operator decision D-3 (R29-I16, binding): a Guest sees nothing of a
// committee_only unit; a Member sees all_members units plus their own units; a
// CouncilAdmin sees everything.
//
// The role helper ($lib/auth) is REAL here on purpose: beschluesse-page.test.ts
// mocks it, which hides exactly this kind of defect.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Role } from '$lib/auth/types'

const MEMBERSHIPS: Record<string, string[]> = { 'unit-member': ['u-closed'] }

const unit = (id: string, over: Record<string, unknown>) => ({
  id,
  globalNr: null,
  sequenceNr: 1,
  votesYes: 5,
  votesNo: 1,
  votesAbstain: 0,
  adoptionMode: 'tally',
  requiredMajority: 'simple',
  result: 'passed',
  protocolId: 'p-1',
  protocolTitle: 'Sitzung',
  openChallengeCount: 0,
  ...over,
})

const ROWS = [
  unit('r-closed', { text: 'Geheimer Beschluss', committeeId: 'u-closed', committeeName: 'Closed', visibility: 'committee_only', meetingDate: '2024-02-01', result: 'rejected', votesYes: 0, votesNo: 0 }),
  unit('r-open', { text: 'Offener Beschluss', committeeId: 'u-open', committeeName: 'Open', visibility: 'all_members', meetingDate: '2026-02-01' }),
]

const h = vi.hoisted(() => ({
  listBeschluesse: vi.fn(),
  listChallengesForBeschluesse: vi.fn(),
  getOrgUnitIdsForUser: vi.fn(),
}))

vi.mock('$lib/server/governance/protocols-db', () => ({
  listBeschluesse: h.listBeschluesse,
  listChallengesForBeschluesse: h.listChallengesForBeschluesse,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: h.getOrgUnitIdsForUser,
  isMemberOf: vi.fn(async (unitId: string, userId: string) => (MEMBERSHIPS[userId] ?? []).includes(unitId)),
}))

const { load } = await import('./+page.server')

const GUEST = { id: 'guest', roles: [Role.Guest] }
const STRANGER = { id: 'stranger', roles: [Role.Member] }
const UNIT_MEMBER = { id: 'unit-member', roles: [Role.Member] }
const ADMIN = { id: 'admin', roles: [Role.CouncilAdmin] }

function evt(user: unknown, query = '') {
  return {
    url: new URL(`http://localhost/beschluesse${query}`),
    locals: { auth: async () => (user ? { user } : null) },
  } as unknown as Parameters<typeof load>[0]
}

async function ids(user: unknown): Promise<string[]> {
  const data = (await load(evt(user))) as unknown as { beschluesse: Array<{ id: string }> }
  return data.beschluesse.map((b) => b.id).sort()
}

let errorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  h.listBeschluesse.mockReset().mockResolvedValue(ROWS)
  h.listChallengesForBeschluesse.mockReset().mockResolvedValue([])
  h.getOrgUnitIdsForUser.mockReset().mockImplementation(async (userId: string) => MEMBERSHIPS[userId] ?? [])
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  errorSpy.mockRestore()
})

describe('/beschluesse load follows D-3', () => {
  it('a Guest gets no resolution of a committee_only unit', async () => {
    expect(await ids(GUEST)).toEqual(['r-open'])
  })

  it('a Member outside the committee_only unit gets none of its resolutions', async () => {
    expect(await ids(STRANGER)).toEqual(['r-open'])
  })

  it('a member of the committee_only unit and a CouncilAdmin see its resolutions', async () => {
    expect(await ids(UNIT_MEMBER)).toEqual(['r-closed', 'r-open'])
    expect(await ids(ADMIN)).toEqual(['r-closed', 'r-open'])
  })

  it('no session sees nothing', async () => {
    expect(await ids(null)).toEqual([])
  })

  it('a failed membership lookup fails CLOSED (only rows that need no membership) and is logged', async () => {
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('db down'))
    expect(await ids(UNIT_MEMBER)).toEqual(['r-open'])
    const record = errorSpy.mock.calls.map((c: unknown[]) => c.map(String).join(' ')).join('\n')
    expect(record).toContain('[beschluesse] membership lookup failed')
    expect(record).toContain('db down')
  })
})

// The count, the search and the filter lists say nothing about what the viewer may not see.
describe('/beschluesse says nothing about hidden resolutions', () => {
  type Said = {
    beschluesse: unknown[]
    found: number
    available: number
    committees: Array<{ id: string; name: string }>
    years: string[]
    hasUntallied: boolean
  }
  const said = async (user: unknown, query = '') => (await load(evt(user, query))) as unknown as Said

  it.each([
    ['a Guest', GUEST],
    ['a Member outside the unit', STRANGER],
  ])('to %s: counts and filter lists hold the visible unit only', async (_who, user) => {
    const data = await said(user)
    expect([data.found, data.available]).toEqual([1, 1])
    expect(data.committees).toEqual([{ id: 'u-open', name: 'Open' }])
    expect(data.years).toEqual(['2026'])
    expect(data.hasUntallied).toBe(false)
    expect(JSON.stringify(data)).not.toMatch(/Geheim|Closed|u-closed/)
  })

  it.each(['?q=Geheim', '?q=Closed', '?committee=u-closed', '?year=2024', '?result=untallied'])(
    'a Guest finds nothing with %s, as with a value nobody knows',
    async (query) => {
      const data = await said(GUEST, query)
      expect(data.beschluesse).toEqual([])
      expect([data.found, data.available]).toEqual([0, 1])
    },
  )

  it('a Guest learns of no hidden objection, by the number or by the filter', async () => {
    // Enough visible rows for two pages, and an objection on the hidden one.
    const visible = Array.from({ length: 51 }, (_, i) => ({ ...ROWS[1]!, id: `r-open-${i}` }))
    h.listBeschluesse.mockResolvedValue([{ ...ROWS[0]!, result: 'passed', openChallengeCount: 1 }, ...visible])
    for (const query of ['', '?objections=open']) {
      const data = (await said(GUEST, query)) as Said & { objectionsNotice: number }
      expect([data.found, data.available, data.objectionsNotice]).toEqual([51, 51, 0])
    }
  })

  it('a member of the unit finds and counts them', async () => {
    const data = await said(UNIT_MEMBER, '?q=Geheim')
    expect([data.found, data.available]).toEqual([1, 2])
    expect(data.committees.map((c) => c.id)).toEqual(['u-closed', 'u-open'])
    expect(data.hasUntallied).toBe(true)
  })

  it('a failed membership lookup keeps the counts and lists closed too', async () => {
    h.getOrgUnitIdsForUser.mockRejectedValue(new Error('db down'))
    const data = await said(UNIT_MEMBER)
    expect([data.found, data.available]).toEqual([1, 1])
    expect(data.committees.map((c) => c.id)).toEqual(['u-open'])
  })
})
