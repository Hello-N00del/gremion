// R29-F104-KTWIN (kernel twin of F1-FIX-04 / H19, S3#27, S3#28; ledger K2#4):
// committee_only visibility and draft status were never enforced on the kernel
// protocol read surfaces, so any signed-in user -- Guests included -- read every
// committee's drafts, attendance, resolutions and action items, and any Member
// could mint a Collabora edit token for another committee's draft.
//
// The rule: published minutes of an all_members unit are read by everybody who is
// signed in. Every other minutes -- of a committee_only unit, and drafts and
// submitted ones of ANY unit -- are read by the unit's members and by council and
// IT administrators; anybody else gets "not found". Editing a draft (wopi-token)
// needs unit membership or CouncilAdmin, whatever the unit's visibility.
//
// The role helper ($lib/auth) is REAL here on purpose: the existing route tests
// mock hasRole, which makes every caller an admin and is exactly why no test
// ever saw this defect.
import { describe, it, expect, vi, beforeEach } from 'vitest'

// The protocol routes read the CURRENT tenant's files switch (protocols/document-port.ts): this tenant has it on.
vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))
import { Role } from '$lib/auth/types'

type Status = 'draft' | 'submitted' | 'published'
interface Unit { id: string; visibility: 'all_members' | 'committee_only' }
interface Proto { id: string; committee_id: string; status: Status }

const UNITS: Record<string, Unit> = {
  'c0a1b2c3-0000-4000-8000-0000000000c1': { id: 'c0a1b2c3-0000-4000-8000-0000000000c1', visibility: 'committee_only' },
  'c0a1b2c3-0000-4000-8000-0000000000a1': { id: 'c0a1b2c3-0000-4000-8000-0000000000a1', visibility: 'all_members' },
}
const PROTOCOLS: Proto[] = [
  { id: '00000000-0000-4000-8000-000000000001', committee_id: 'c0a1b2c3-0000-4000-8000-0000000000c1', status: 'draft' },
  { id: '00000000-0000-4000-8000-000000000002', committee_id: 'c0a1b2c3-0000-4000-8000-0000000000c1', status: 'published' },
  { id: '00000000-0000-4000-8000-000000000003', committee_id: 'c0a1b2c3-0000-4000-8000-0000000000a1', status: 'draft' },
  { id: '00000000-0000-4000-8000-000000000004', committee_id: 'c0a1b2c3-0000-4000-8000-0000000000a1', status: 'published' },
  { id: '00000000-0000-4000-8000-000000000005', committee_id: 'c0a1b2c3-0000-4000-8000-0000000000c1', status: 'submitted' },
  { id: '00000000-0000-4000-8000-000000000006', committee_id: 'c0a1b2c3-0000-4000-8000-0000000000a1', status: 'submitted' },
]
// user id -> org units the user is a member of
const MEMBERSHIPS: Record<string, string[]> = {
  'unit-member': ['c0a1b2c3-0000-4000-8000-0000000000c1'],
  'open-member': ['c0a1b2c3-0000-4000-8000-0000000000a1'],
  'guest-on-both': ['c0a1b2c3-0000-4000-8000-0000000000c1', 'c0a1b2c3-0000-4000-8000-0000000000a1'],
  'member-on-both': ['c0a1b2c3-0000-4000-8000-0000000000c1', 'c0a1b2c3-0000-4000-8000-0000000000a1'],
  'admin-on-both': ['c0a1b2c3-0000-4000-8000-0000000000c1', 'c0a1b2c3-0000-4000-8000-0000000000a1'],
  'it-on-both': ['c0a1b2c3-0000-4000-8000-0000000000c1', 'c0a1b2c3-0000-4000-8000-0000000000a1'],
}

const h = vi.hoisted(() => ({
  getDraftWopiToken: vi.fn(),
  listAttendance: vi.fn(),
}))

vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: vi.fn(async (id: string) => {
    const p = PROTOCOLS.find((x) => x.id === id)
    return p ? { ...p, title: p.id, guest_edit_enabled: false, nextcloud_draft_path: `/drafts/${p.id}.odt` } : null
  }),
  listProtocols: vi.fn(async (params: { committeeId: string; status?: Status }) =>
    PROTOCOLS.filter((p) => p.committee_id === params.committeeId && (!params.status || p.status === params.status))
      .map((p) => ({ ...p, title: p.id })),
  ),
  listAttendance: h.listAttendance,
  listResolutions: vi.fn(async () => []),
  listActionItems: vi.fn(async () => []),
  createProtocol: vi.fn(),
  updateProtocol: vi.fn(),
  deleteProtocol: vi.fn(),
  upsertAttendance: vi.fn(),
}))

vi.mock('$lib/server/governance/protocols-db', () => ({
  listProtocols: vi.fn(async () =>
    PROTOCOLS.map((p) => ({
      id: p.id,
      title: p.id,
      meetingDate: '2026-09-01',
      status: p.status,
      committeeId: p.committee_id,
      committeeName: p.committee_id,
      visibility: UNITS[p.committee_id]!.visibility,
      attended: 0,
      total: 0,
      tops: 0,
    })),
  ),
}))

vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: vi.fn(async (id: string) => UNITS[id] ?? null),
  isMemberOf: vi.fn(async (unitId: string, userId: string) => (MEMBERSHIPS[userId] ?? []).includes(unitId)),
  getOrgUnitIdsForUser: vi.fn(async (userId: string) => MEMBERSHIPS[userId] ?? []),
}))

import { GET as listGET } from './+server'
import { GET as oneGET } from './[id]/+server'
import { GET as wopiGET } from './[id]/wopi-token/+server'
import { load as pageLoad } from '../../protokolle/+page.server'
import {
  registerProtocolDocumentPort,
  _resetRuntimeRegistryForTests,
} from '$lib/server/modules/runtime-registry'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'

const GUEST = { id: 'guest', roles: [Role.Guest], groups: [], email: 'g@example.org', name: 'g' }
const STRANGER = { id: 'stranger', roles: [Role.Member], groups: [], email: 's@example.org', name: 's' }
const UNIT_MEMBER = { id: 'unit-member', roles: [Role.Member], groups: [], email: 'm@example.org', name: 'm' }
const ADMIN = { id: 'admin', roles: [Role.CouncilAdmin], groups: [], email: 'a@example.org', name: 'a' }
type Viewer = typeof GUEST

function ev(user: Viewer, opts: { params?: Record<string, string>; search?: Record<string, string> } = {}) {
  return {
    locals: { user },
    params: opts.params ?? {},
    url: new URL(`http://localhost/api/protocols?${new URLSearchParams(opts.search ?? {})}`),
    request: new Request('http://localhost/api/protocols'),
  } as never
}

async function statusOf(run: () => Promise<Response> | Response): Promise<number> {
  try {
    return (await run()).status
  } catch (e) {
    return (e as { status?: number })?.status ?? -1
  }
}

async function listIds(user: Viewer, committeeId: string): Promise<string[]> {
  const res = (await listGET(ev(user, { search: { committeeId } }))) as Response
  if (res.status !== 200) return []
  const body = (await res.json()) as { protocols: Array<{ id: string }> }
  return body.protocols.map((p) => p.id).sort()
}

async function pageIds(user: Viewer): Promise<string[]> {
  const out = (await pageLoad(ev(user))) as unknown as { protocols: Array<{ id: string }> }
  return out.protocols.map((p) => p.id).sort()
}

beforeEach(() => {
  _resetRuntimeRegistryForTests()
  h.listAttendance.mockReset().mockResolvedValue([])
  h.getDraftWopiToken.mockReset().mockResolvedValue({ editorUrl: 'http://collabora/edit', tokenTtl: 60 })
  registerProtocolDocumentPort({
    getDraftWopiToken: h.getDraftWopiToken,
    createDraftFile: vi.fn(),
    deleteDraftFile: vi.fn(),
    downloadDraft: vi.fn(),
    publishFile: vi.fn(),
    uploadPublishedPdf: vi.fn(),
    downloadPublishedPdf: vi.fn(),
  } as unknown as ProtocolDocumentPort)
})

describe('D-3 Guest: nothing of committee_only, no drafts, only published all_members protocols', () => {
  it('/protokolle load shows the Guest only the published protocol of the all_members unit', async () => {
    expect(await pageIds(GUEST)).toEqual(['00000000-0000-4000-8000-000000000004'])
  })

  it('GET /api/protocols lists nothing of the committee_only unit and no draft of the open unit', async () => {
    expect(await listIds(GUEST, 'c0a1b2c3-0000-4000-8000-0000000000c1')).toEqual([])
    expect(await listIds(GUEST, 'c0a1b2c3-0000-4000-8000-0000000000a1')).toEqual(['00000000-0000-4000-8000-000000000004'])
  })

  it('GET /api/protocols/[id] refuses committee_only protocols and drafts (404), allows the public one', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003']) {
      expect(await statusOf(() => oneGET(ev(GUEST, { params: { id } }))), id).toBe(404)
    }
    expect(h.listAttendance).not.toHaveBeenCalled()
    expect(await statusOf(() => oneGET(ev(GUEST, { params: { id: '00000000-0000-4000-8000-000000000004' } })))).toBe(200)
  })
})

describe('Member who is not in the committee_only unit', () => {
  it('/protokolle load omits every protocol of the committee_only unit', async () => {
    expect(await pageIds(STRANGER)).toEqual(['00000000-0000-4000-8000-000000000004'])
  })

  it('GET /api/protocols and /api/protocols/[id] hide the committee_only unit with a 404', async () => {
    const res = (await listGET(ev(STRANGER, { search: { committeeId: 'c0a1b2c3-0000-4000-8000-0000000000c1' } }))) as Response
    expect(res.status).toBe(404)
    expect(await statusOf(() => oneGET(ev(STRANGER, { params: { id: '00000000-0000-4000-8000-000000000001' } })))).toBe(404)
    expect(await statusOf(() => oneGET(ev(STRANGER, { params: { id: '00000000-0000-4000-8000-000000000003' } })))).toBe(404)
  })

  it('wopi-token: "not found" for another committee draft, whatever the unit visibility (S3#28)', async () => {
    expect(await statusOf(() => wopiGET(ev(STRANGER, { params: { id: '00000000-0000-4000-8000-000000000001' } })))).toBe(404)
    expect(await statusOf(() => wopiGET(ev(STRANGER, { params: { id: '00000000-0000-4000-8000-000000000003' } })))).toBe(404)
    expect(h.getDraftWopiToken).not.toHaveBeenCalled()
  })
})

describe('unit member and CouncilAdmin still see and edit the committee_only draft', () => {
  it('the unit member sees every protocol of their own unit plus the open unit', async () => {
    expect(await pageIds(UNIT_MEMBER)).toEqual(['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000005'])
    expect(await listIds(UNIT_MEMBER, 'c0a1b2c3-0000-4000-8000-0000000000c1')).toEqual(['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000005'])
    expect(await statusOf(() => oneGET(ev(UNIT_MEMBER, { params: { id: '00000000-0000-4000-8000-000000000001' } })))).toBe(200)
    expect(await statusOf(() => wopiGET(ev(UNIT_MEMBER, { params: { id: '00000000-0000-4000-8000-000000000001' } })))).toBe(200)
  })

  it('an unknown unit is a 404 for every role, the CouncilAdmin included', async () => {
    for (const user of [ADMIN, UNIT_MEMBER, STRANGER]) {
      const res = (await listGET(ev(user, { search: { committeeId: 'u-missing' } }))) as Response
      expect(res.status).toBe(404)
    }
  })

  it('the CouncilAdmin sees everything', async () => {
    expect(await pageIds(ADMIN)).toEqual(PROTOCOLS.map((p) => p.id).sort())
    expect(await listIds(ADMIN, 'c0a1b2c3-0000-4000-8000-0000000000c1')).toEqual(['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000005'])
    expect(await statusOf(() => oneGET(ev(ADMIN, { params: { id: '00000000-0000-4000-8000-000000000001' } })))).toBe(200)
    expect(await statusOf(() => wopiGET(ev(ADMIN, { params: { id: '00000000-0000-4000-8000-000000000001' } })))).toBe(200)
  })
})

// Every role, on and off the roster, open and closed unit, draft, submitted and published,
// through each route that reads minutes. S = sees it, - = does not; the columns are
// draft, submitted, published.
const CLOSED_UNIT = 'c0a1b2c3-0000-4000-8000-0000000000c1'
const OPEN_UNIT = 'c0a1b2c3-0000-4000-8000-0000000000a1'
const person = (id: string, role: Role) => ({ id, roles: [role], groups: [], email: `${id}@example.org`, name: id })
const EVERYBODY: ReadonlyArray<readonly [name: string, user: Viewer, open: string, closed: string]> = [
  ['Guest, not on the roster', GUEST, '--S', '---'],
  ['Guest on the roster', person('guest-on-both', Role.Guest), 'SSS', 'SSS'],
  ['Member, not on the roster', STRANGER, '--S', '---'],
  ['Member on the roster', person('member-on-both', Role.Member), 'SSS', 'SSS'],
  ['Member on the roster of the closed unit only', UNIT_MEMBER, '--S', 'SSS'],
  ['Member on the roster of the open unit only', person('open-member', Role.Member), 'SSS', '---'],
  ['council admin, not on the roster', ADMIN, 'SSS', 'SSS'],
  ['council admin on the roster', person('admin-on-both', Role.CouncilAdmin), 'SSS', 'SSS'],
  ['IT admin, not on the roster', person('it', Role.ITAdmin), 'SSS', 'SSS'],
  ['IT admin on the roster', person('it-on-both', Role.ITAdmin), 'SSS', 'SSS'],
]

const STATUSES: readonly Status[] = ['draft', 'submitted', 'published']
const idOf = (unit: string, status: Status) => PROTOCOLS.find((p) => p.committee_id === unit && p.status === status)!.id
const seen = (unit: string, pattern: string) => STATUSES.filter((_s, i) => pattern[i] === 'S').map((s) => idOf(unit, s)).sort()

describe('who reads which minutes, through each route', () => {
  it.each(EVERYBODY)('%s', async (_name, user, open, closed) => {
    expect(await pageIds(user), '/protokolle').toEqual([...seen(OPEN_UNIT, open), ...seen(CLOSED_UNIT, closed)].sort())
    for (const [unit, pattern] of [[OPEN_UNIT, open], [CLOSED_UNIT, closed]] as const) {
      expect(await listIds(user, unit), 'GET /api/protocols').toEqual(seen(unit, pattern))
      // asking for one status by name gives no more
      for (const status of STATUSES) {
        const res = (await listGET(ev(user, { search: { committeeId: unit, status } }))) as Response
        const got = res.status === 200 ? ((await res.json()) as { protocols: unknown[] }).protocols.length : 0
        expect(got, `GET /api/protocols?status=${status}`).toBe(pattern[STATUSES.indexOf(status)] === 'S' ? 1 : 0)
      }
      for (const status of STATUSES) {
        const may = pattern[STATUSES.indexOf(status)] === 'S'
        expect(await statusOf(() => oneGET(ev(user, { params: { id: idOf(unit, status) } }))), `GET /api/protocols/[id] ${status}`)
          .toBe(may ? 200 : 404)
        // an edit token exists for drafts only, and not for a Guest while guest editing is off; who may not read
        // the minutes is told there are none
        const editor = status === 'draft' && !user.roles.includes(Role.Guest)
        expect(await statusOf(() => wopiGET(ev(user, { params: { id: idOf(unit, status) } }))), `wopi-token ${status}`)
          .toBe(!may ? 404 : editor ? 200 : 403)
      }
    }
  })
})

describe('a failed membership look-up', () => {
  it('shows no unpublished minutes on /protokolle', async () => {
    const { getOrgUnitIdsForUser } = await import('$lib/server/governance/org-units-db')
    vi.mocked(getOrgUnitIdsForUser).mockRejectedValueOnce(new Error('down'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await pageIds(person('open-member', Role.Member))).toEqual([idOf(OPEN_UNIT, 'published')])
    logged.mockRestore()
  })
})
