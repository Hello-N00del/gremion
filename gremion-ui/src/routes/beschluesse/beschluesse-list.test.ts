// The register lists every resolution of published minutes, not only the passed ones, and searches and filters them on the
// server, over everything the viewer may see, through the address of the page.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Role } from '$lib/auth/types'

const h = vi.hoisted(() => ({
  listBeschluesse: vi.fn(),
}))

vi.mock('$lib/server/governance/protocols-db', () => ({
  listBeschluesse: h.listBeschluesse,
  listChallengesForBeschluesse: vi.fn(async () => []),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnitIdsForUser: vi.fn(async () => []),
  isMemberOf: vi.fn(async () => false),
}))

const { load } = await import('./+page.server')

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    globalNr: null,
    sequenceNr: 1,
    text: `Beschluss ${id}`,
    votesYes: 5,
    votesNo: 1,
    votesAbstain: 0,
    adoptionMode: 'tally',
    requiredMajority: 'simple',
    result: 'passed',
    meetingDate: '2026-03-01',
    protocolId: 'p-1',
    protocolTitle: 'Sitzung',
    committeeId: 'u-1',
    committeeName: 'Plenum',
    visibility: 'all_members',
    openChallengeCount: 0,
    ...over,
  }
}

type Loaded = {
  beschluesse: Array<{ id: string; nr: string; outcome: string }>
  found: number
  available: number
  page: number
  pages: number
  committees: Array<{ id: string; name: string }>
  years: string[]
  hasUntallied: boolean
  hasMemberRole: boolean
  objectionsNotice: number
  filters: { objections: string }
}

async function run(query = '', roles: Role[] = [Role.Member]): Promise<Loaded> {
  const event = {
    url: new URL(`http://localhost/beschluesse${query}`),
    locals: { auth: async () => ({ user: { id: 'u1', roles } }) },
  }
  return (await load(event as unknown as Parameters<typeof load>[0])) as unknown as Loaded
}

const ids = (data: Loaded) => data.beschluesse.map((b) => b.id)

const ROWS = [
  row('passed', { text: 'Zuschuss für die Fahrradwerkstatt', globalNr: 'B-2026-014', committeeName: 'Finanzen', committeeId: 'u-fin' }),
  row('rejected', { result: 'rejected', votesYes: 1, votesNo: 5, sequenceNr: 2, text: 'Neue Öffnungszeiten ab 100 % Besetzung' }),
  row('withdrawn', { result: 'withdrawn', votesYes: 0, votesNo: 0, sequenceNr: 3, text: 'Antrag zur Satzung_neu', protocolTitle: 'Klausur Übergabe' }),
  row('untallied', { result: 'rejected', votesYes: 0, votesNo: 0, votesAbstain: 0, sequenceNr: 4, text: 'Noch offen', meetingDate: '2025-11-02' }),
]

beforeEach(() => {
  h.listBeschluesse.mockReset().mockResolvedValue(ROWS)
})

describe('what the register lists', () => {
  it('passed, rejected and withdrawn resolutions, each with what it reads as', async () => {
    const data = await run()
    expect(data.beschluesse.map((b) => [b.id, b.outcome])).toEqual([
      ['passed', 'passed'],
      ['rejected', 'rejected'],
      ['withdrawn', 'withdrawn'],
      ['untallied', 'untallied'],
    ])
    expect(data.found).toBe(4)
    expect(data.available).toBe(4)
  })

  it('a resolution nobody voted on does not read as rejected; consent and acclamation keep their result', async () => {
    h.listBeschluesse.mockResolvedValue([
      row('consent', { requiredMajority: 'consent', votesYes: 0, votesNo: 0, votesAbstain: 0 }),
      row('acclaimed', { adoptionMode: 'acclamation', votesYes: null, votesNo: null, votesAbstain: null, result: 'rejected' }),
      row('untallied', { result: 'rejected', votesYes: 0, votesNo: 0, votesAbstain: 0 }),
    ])
    expect((await run()).beschluesse.map((b) => b.outcome)).toEqual(['passed', 'rejected', 'untallied'])
  })

  it('shows the published number, else the one made from the meeting year and the position', async () => {
    expect((await run()).beschluesse.map((b) => b.nr)).toEqual(['B-2026-014', 'B-2026-002', 'B-2026-003', 'B-2025-004'])
  })
})

const enc = encodeURIComponent

describe('search and filters in the address', () => {
  it.each([
    ['a word of the text', 'fahrradwerkstatt', ['passed']],
    ['the published number', 'B-2026-014', ['passed']],
    ['a made-up number', 'b-2025-004', ['untallied']],
    ['the title of the minutes', 'klausur', ['withdrawn']],
    ['the committee name', 'finanzen', ['passed']],
    ['an umlaut in another case', 'ÖFFNUNGSZEITEN', ['rejected']],
    ['an umlaut in the title', 'übergabe', ['withdrawn']],
    ['a percent sign', '%', ['rejected']],
    ['an underscore', '_', ['withdrawn']],
    ['two words from two fields', 'zuschuss finanzen', ['passed']],
    ['two words that do not meet in one resolution', 'zuschuss klausur', []],
  ])('finds %s', async (_what, q, want) => {
    const data = await run(`?q=${enc(q)}`)
    expect(ids(data)).toEqual(want)
    expect(data.found).toBe(want.length)
    expect(data.available).toBe(4)
  })

  it('takes a decomposed umlaut for the same letter', async () => {
    expect(ids(await run(`?q=${enc('Öffnungszeiten'.normalize('NFD'))}`))).toEqual(['rejected'])
  })

  it.each([
    ['committee=u-fin', ['passed']],
    ['result=passed', ['passed']],
    // "rejected" must not list the resolution that reads "keine Abstimmung"
    ['result=rejected', ['rejected']],
    ['result=withdrawn', ['withdrawn']],
    ['result=untallied', ['untallied']],
    ['year=2025', ['untallied']],
    ['year=2026&result=passed', ['passed']],
    ['committee=u-fin&result=rejected', []],
    ['committee=nobody', []],
  ])('filters by %s', async (query, want) => {
    expect(ids(await run(`?${query}`))).toEqual(want)
  })

  it('offers the committees, the years and "no vote" from what the viewer sees, not from the hits', async () => {
    const data = await run('?q=fahrrad')
    expect(data.committees).toEqual([
      { id: 'u-fin', name: 'Finanzen' },
      { id: 'u-1', name: 'Plenum' },
    ])
    expect(data.years).toEqual(['2026', '2025'])
    expect(data.hasUntallied).toBe(true)
  })
})

describe('many entries come in pages', () => {
  const many = Array.from({ length: 120 }, (_, i) => row(`r${i}`, { text: i === 119 ? 'Das letzte Stück' : 'Haushalt' }))

  beforeEach(() => {
    h.listBeschluesse.mockResolvedValue(many)
  })

  it('counts all of them and shows one page', async () => {
    const data = await run()
    expect(data.found).toBe(120)
    expect(data.beschluesse).toHaveLength(50)
    expect([data.page, data.pages]).toEqual([1, 3])
  })

  it('the last page holds the rest, and a page outside the range is the nearest one', async () => {
    expect((await run('?page=3')).beschluesse).toHaveLength(20)
    expect((await run('?page=99')).page).toBe(3)
    expect((await run('?page=-1')).page).toBe(1)
    expect((await run('?page=x')).page).toBe(1)
  })

  it('searches before the pages are cut', async () => {
    expect(ids(await run(`?q=${enc('letzte')}`))).toEqual(['r119'])
  })
})

describe('open objections for an administrator', () => {
  // 120 entries, two objections on one of the last page and one on one of the second. r30 was rejected and carries
  // one too, which counts nowhere: the page offers objections on passed resolutions only.
  const many = Array.from({ length: 120 }, (_, i) =>
    row(`r${i}`, {
      openChallengeCount: i === 119 ? 2 : i === 60 || i === 30 ? 1 : 0,
      ...(i === 30 ? { result: 'rejected', votesYes: 1, votesNo: 5 } : {}),
    }),
  )
  const asAdmin = (query = '') => run(query, [Role.CouncilAdmin])

  beforeEach(() => {
    h.listBeschluesse.mockResolvedValue(many)
  })

  it('page 1 of several says how many there are', async () => {
    expect((await asAdmin()).objectionsNotice).toBe(3)
  })

  it('says nothing on a later page, with everything on one page, or with none open', async () => {
    expect((await asAdmin('?page=2')).objectionsNotice).toBe(0)
    h.listBeschluesse.mockResolvedValue(many.slice(100))
    expect((await asAdmin()).objectionsNotice).toBe(0)
    h.listBeschluesse.mockResolvedValue(many.slice(0, 60))
    expect((await asAdmin()).objectionsNotice).toBe(0)
  })

  it('the filter in the address lists what the number counts', async () => {
    const data = await asAdmin('?objections=open')
    expect(ids(data)).toEqual(['r60', 'r119'])
    expect([data.found, data.available]).toEqual([2, 120])
    expect(data.filters.objections).toBe('open')
    expect(data.objectionsNotice).toBe(0)
  })

  it('others get neither the number nor the filter', async () => {
    const data = await run('?objections=open')
    expect(data.objectionsNotice).toBe(0)
    expect(data.filters.objections).toBe('')
    expect(data.found).toBe(120)
  })
})

describe('the link to the minutes and the objection', () => {
  it('are for the member role and above, not for a guest', async () => {
    expect((await run('', [Role.Member])).hasMemberRole).toBe(true)
    expect((await run('', [Role.CouncilAdmin])).hasMemberRole).toBe(true)
    expect((await run('', [Role.Guest])).hasMemberRole).toBe(false)
  })
})
