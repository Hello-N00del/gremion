// @vitest-environment node
// POST /api/handover/events/[id]/steps: the outgoing person of the event or an admin completes a module step the
// event HAS; the incoming person is refused (403); who cannot see the event gets 404 not_found.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), completeStep: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() } }))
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
const UNKNOWN = '0192f0c4-0000-7000-8000-0000000000ff'
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const TRACK_ROW = { id: 'track-1', archivedAt: null, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] }
const view = {
  id: EVENT,
  trackId: 'track-1',
  outgoingUserId: 'alice',
  incomingUserId: 'bob',
  signatories: [{ id: 's2', partyKind: 'incoming', userId: 'bob' }],
  steps: [{ key: 'board:archive_cards', moduleId: 'board', stepId: 'archive_cards' }],
}
const post = (user: unknown, id: string, body: unknown) =>
  POST({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'POST', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.client.completeStep.mockReset().mockResolvedValue({ key: 'board:archive_cards', completedAt: '2027-03-01T10:00:00.000Z' })
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
})

describe('POST /api/handover/events/[id]/steps', () => {
  it('the outgoing person completes a step of the event', async () => {
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT, { stepKey: 'board:archive_cards' })
    expect(res.status).toBe(200)
    expect(h.client.completeStep).toHaveBeenCalledWith('alice', EVENT, 'board:archive_cards')
  })

  it('a step the event does not have is 404 not_found', async () => {
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT, { stepKey: 'board:other' })
    expect([res.status, await res.json()]).toEqual([404, { error: 'not_found' }])
    expect(h.client.completeStep).not.toHaveBeenCalled()
  })

  it('the incoming person is 403 forbidden', async () => {
    expect((await post({ id: 'bob', roles: ['member'] }, EVENT, { stepKey: 'board:archive_cards' })).status).toBe(403)
    expect(h.client.completeStep).not.toHaveBeenCalled()
  })

  it('a person who cannot see the event is 404 not_found, the same body as for a random id', async () => {
    const eve = { id: 'eve', roles: ['member'] }
    const hidden = await post(eve, EVENT, { stepKey: 'board:archive_cards' })
    const random = await post(eve, UNKNOWN, { stepKey: 'board:archive_cards' })
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('a body without a step key is 422 invalid_input', async () => {
    expect((await post({ id: 'alice', roles: ['member'] }, EVENT, {})).status).toBe(422)
  })
})
