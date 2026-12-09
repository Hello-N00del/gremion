// @vitest-environment node
// POST /api/handover/events/[id]/gaps: the outgoing person of the event or an admin documents why something is
// missing; the incoming person is refused (403); who cannot see the event gets 404 not_found.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), addGap: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() } }))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<object>()), eventsClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { id: string; roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: u.id === 'dan' ? ['unit-1'] : [] }) },
}))
vi.mock('$lib/server/handover/backend/tracks-client', async (orig) => ({ ...(await orig<object>()), tracksClient: h.tracks }))
vi.mock('$lib/server/handover/kernel-reads', () => ({ displayNamesOf: async () => new Map(), kernelReads: {} }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

import { POST } from './+server'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const SECTION = '0192f0c4-0000-7000-8000-0000000000b1'
const UNKNOWN = '0192f0c4-0000-7000-8000-0000000000ff'
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const TRACK_ROW = { id: 'track-1', archivedAt: null, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] }
const view = { id: EVENT, trackId: 'track-1', outgoingUserId: 'alice', incomingUserId: 'bob', signatories: [{ id: 's2', partyKind: 'incoming', userId: 'bob' }] }
const post = (user: unknown, id: string, body: unknown) =>
  POST({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'POST', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.client.addGap.mockReset().mockResolvedValue({ id: 'g1', code: 'later' })
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
})

describe('POST /api/handover/events/[id]/gaps', () => {
  it('the outgoing person and an admin document a gap', async () => {
    expect((await post({ id: 'alice', roles: ['member'] }, EVENT, { sectionId: SECTION, code: 'later', note: 'folgt' })).status).toBe(200)
    expect((await post({ id: 'root', roles: ['it-admin', 'member'] }, EVENT, { code: 'no_successor' })).status).toBe(200)
    expect(h.client.addGap).toHaveBeenNthCalledWith(1, 'alice', EVENT, { sectionId: SECTION, code: 'later', note: 'folgt' })
  })

  it('the incoming person is 403 forbidden', async () => {
    const res = await post({ id: 'bob', roles: ['member'] }, EVENT, { code: 'later' })
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.client.addGap).not.toHaveBeenCalled()
  })

  it('a person who cannot see the event is 404 not_found, the same body as for a random id', async () => {
    const eve = { id: 'eve', roles: ['member'] }
    const hidden = await post(eve, EVENT, { code: 'later' })
    const random = await post(eve, UNKNOWN, { code: 'later' })
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('a body that is none is 422 invalid_input; a secret in the note is the leaf\'s 422 looks_like_secret, with its reason', async () => {
    const alice = { id: 'alice', roles: ['member'] }
    expect((await post(alice, EVENT, { note: 'x' })).status).toBe(422)
    expect((await post(alice, EVENT, { code: 'later', sectionId: 'nope' })).status).toBe(422)
    h.client.addGap.mockRejectedValueOnce(new HandoverServiceError(422, 'looks_like_secret', { reason: 'password' }))
    const res = await post(alice, EVENT, { code: 'later', note: 'pw' })
    expect([res.status, await res.json()]).toEqual([422, { reason: 'password', error: 'looks_like_secret' }])
  })
})
