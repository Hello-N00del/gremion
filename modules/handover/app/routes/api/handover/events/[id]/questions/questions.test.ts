// @vitest-environment node
// POST /api/handover/events/[id]/questions: the INCOMING person asks, nobody else: not the outgoing person, not an
// admin who is neither. Who cannot see the event gets 404 not_found.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), addQuestion: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() } }))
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
  signatories: [
    { id: 's1', partyKind: 'outgoing', userId: 'alice' },
    { id: 's2', partyKind: 'incoming', userId: 'bob' },
  ],
}
const post = (user: unknown, id: string, body: unknown) =>
  POST({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'POST', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.client.addQuestion.mockReset().mockResolvedValue({ id: 'q1', question: 'Wo?' })
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
})

describe('POST /api/handover/events/[id]/questions', () => {
  it('the incoming person asks (201)', async () => {
    const res = await post({ id: 'bob', roles: ['member'] }, EVENT, { question: 'Wo liegt der Schluessel?' })
    expect(res.status).toBe(201)
    expect(h.client.addQuestion).toHaveBeenCalledWith('bob', EVENT, 'Wo liegt der Schluessel?')
  })

  it('the outgoing person does not ask: 403 forbidden', async () => {
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT, { question: 'x' })
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.client.addQuestion).not.toHaveBeenCalled()
  })

  it('an admin who is neither party does not ask either: 403', async () => {
    expect((await post({ id: 'root', roles: ['it-admin', 'member'] }, EVENT, { question: 'x' })).status).toBe(403)
  })

  it('a person who cannot see the event is 404 not_found, the same body as for a random id', async () => {
    const eve = { id: 'eve', roles: ['member'] }
    const hidden = await post(eve, EVENT, { question: 'x' })
    const random = await post(eve, UNKNOWN, { question: 'x' })
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('a body without a question is 422 invalid_input; the frozen event is the leaf\'s 409', async () => {
    const bob = { id: 'bob', roles: ['member'] }
    expect((await post(bob, EVENT, {})).status).toBe(422)
    h.client.addQuestion.mockRejectedValueOnce(new HandoverServiceError(409, 'frozen'))
    const res = await post(bob, EVENT, { question: 'x' })
    expect([res.status, await res.json()]).toEqual([409, { error: 'frozen' }])
  })
})
