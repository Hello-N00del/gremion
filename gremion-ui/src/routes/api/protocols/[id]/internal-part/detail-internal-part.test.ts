import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'

// GET /api/protocols/[id] and the internal part: who is handed it. The rules of governance/visibility
// run as they are; the roster and the two stores are stand-ins.
const h = vi.hoisted(() => ({
  getProtocol: vi.fn(), getOrgUnit: vi.fn(), isMemberOf: vi.fn(), read: vi.fn(),
}))
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: h.getProtocol, updateProtocol: vi.fn(), upsertAttendance: vi.fn(),
  listAttendance: vi.fn(async () => []), listResolutions: vi.fn(async () => []), listActionItems: vi.fn(async () => []),
  deleteProtocol: vi.fn(),
}))
vi.mock('$lib/server/protocols/protocol-internal-db', () => ({ readInternalPart: h.read }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: h.getOrgUnit, isMemberOf: h.isMemberOf, getOrgUnitIdsForUser: vi.fn(async () => []),
}))
vi.mock('$lib/server/protocols/document-port', () => ({
  resolveTenantProtocolDocumentPort: vi.fn(async () => ({ kind: 'off' })),
}))

import { GET } from '../+server'

const ID = '123e4567-e89b-12d3-a456-426614174001'
const MARKER = 'QUITTENBROT'
const published = {
  id: ID, committee_id: 'c1', title: 'Sitzung', meeting_date: '2026-04-16', status: 'published',
  nextcloud_draft_path: null, body_html: '<p>Öffentlich</p>', created_by: 'author', submitted_by: 'author',
}
const ev = (roles: string[]) => ({ locals: { user: { id: 'viewer', roles } }, params: { id: ID } }) as never

/** The answer as text and as object, or the status of the refusal. */
async function answer(roles: string[]) {
  try {
    const response = await GET(ev(roles))
    const text = await response.text()
    return { status: response.status, text, body: JSON.parse(text) as Record<string, unknown> }
  } catch (e) {
    return { status: (e as { status: number }).status, text: '', body: {} as Record<string, unknown> }
  }
}

let logged: MockInstance[]
beforeEach(() => {
  h.getProtocol.mockReset().mockResolvedValue(published)
  h.getOrgUnit.mockReset().mockResolvedValue({ id: 'c1', visibility: 'all_members' })
  h.isMemberOf.mockReset().mockResolvedValue(false)
  h.read.mockReset().mockResolvedValue(MARKER)
  logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  )
})
afterEach(() => vi.restoreAllMocks())

const loggedText = () => logged.flatMap((spy) => spy.mock.calls).map((call) => call.map(String).join(' ')).join('\n')

describe('who is handed the internal part, published minutes of a unit open to all members', () => {
  it.each([
    ['a council admin', ['council-admin'], false],
    ['an IT admin', ['it-admin'], false],
    ['a member on the roster', ['member'], true],
    ['a guest on the roster', ['guest'], true],
    ['an auditor on the roster', ['auditor'], true],
  ])('%s gets it', async (_name, roles, onRoster) => {
    h.isMemberOf.mockResolvedValue(onRoster)
    expect((await answer(roles)).body.internalPart).toBe(MARKER)
  })

  // the role of one committee's administrator is a grant, not a role of the sign-in: without a
  // roster entry its holder is a member like any other here (the kernel roster: integration test)
  it.each([
    ['a member who is not on the roster', ['member']],
    ['a guest', ['guest']],
    ['an auditor', ['auditor']],
    ['somebody signed in without a role', []],
  ])('%s reads the minutes and is told of no internal part: no field at all', async (_name, roles) => {
    const got = await answer(roles)
    expect(got.status).toBe(200)
    expect(got.body.protocol).toBeDefined()
    expect('internalPart' in got.body).toBe(false)
    expect(got.text).not.toContain(MARKER)
    expect(h.read).not.toHaveBeenCalled()
  })

  it('answers null to a reader when there is none', async () => {
    h.read.mockResolvedValue(null)
    const got = await answer(['council-admin'])
    expect(got.body.internalPart).toBeNull()
  })
})

describe('a closed committee and unpublished minutes', () => {
  it('a member who is not on the roster gets "not found" for a closed committee', async () => {
    h.getOrgUnit.mockResolvedValue({ id: 'c1', visibility: 'committee_only' })
    expect((await answer(['member'])).status).toBe(404)
    expect(h.read).not.toHaveBeenCalled()
  })

  it.each(['draft', 'submitted'])('the roster reads it in %s minutes', async (status) => {
    h.getProtocol.mockResolvedValue({ ...published, status })
    h.isMemberOf.mockResolvedValue(true)
    expect((await answer(['member'])).body.internalPart).toBe(MARKER)
  })
})

describe('a failed look-up', () => {
  const failure = () => Object.assign(new Error(MARKER), { code: '57P01' })
  const expectLoggedWithoutContent = () => {
    expect(loggedText()).toContain('57P01')
    expect(loggedText()).not.toContain(MARKER)
  }

  it.each([
    ['a council admin', ['council-admin'], false],
    ['a member on the roster', ['member'], true],
  ])('of the text tells %s that it cannot be loaded, and nothing else', async (_name, roles, onRoster) => {
    h.isMemberOf.mockResolvedValue(onRoster)
    h.read.mockRejectedValue(failure())
    const got = await answer(roles)
    expect(got.status).toBe(200)
    expect(got.body.internalPartUnavailable).toBe(true)
    expect('internalPart' in got.body).toBe(false)
    expect(got.text).not.toContain(MARKER)
    expect(got.text).not.toContain('57P01')
    expectLoggedWithoutContent()
  })

  it('of the roster gives a member no field at all, and the page still opens', async () => {
    h.isMemberOf.mockRejectedValue(failure())
    const got = await answer(['member'])
    expect(got.status).toBe(200)
    expect('internalPart' in got.body).toBe(false)
    expect('internalPartUnavailable' in got.body).toBe(false)
    expect(h.read).not.toHaveBeenCalled()
    expectLoggedWithoutContent()
  })

  it('never takes the right of an administrator from the roster', async () => {
    h.isMemberOf.mockRejectedValue(failure())
    expect((await answer(['council-admin'])).body.internalPart).toBe(MARKER)
    h.read.mockRejectedValue(failure())
    expect((await answer(['council-admin'])).body.internalPartUnavailable).toBe(true)
  })

  it('says nothing about loading where the text was read', async () => {
    expect('internalPartUnavailable' in (await answer(['council-admin'])).body).toBe(false)
  })
})
