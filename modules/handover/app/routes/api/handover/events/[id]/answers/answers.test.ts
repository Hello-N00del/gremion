// @vitest-environment node
// POST /api/handover/events/[id]/answers: the OUTGOING person answers a question of THIS event; the incoming
// person, who asks, does not answer. A question id of another event is 404 not_found, never answered through
// this one (the leaf answers by question id alone). Who cannot see the event gets 404 not_found.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), answerQuestion: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() } }))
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
const QUESTION = '0192f0c4-0000-7000-8000-0000000000c1'
const FOREIGN = '0192f0c4-0000-7000-8000-0000000000c2'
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
  questions: [{ id: QUESTION, question: 'Wo?' }],
}
const post = (user: unknown, id: string, body: unknown) =>
  POST({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'POST', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.client.answerQuestion.mockReset().mockResolvedValue({ id: QUESTION, answer: 'Im Schrank' })
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
})

describe('POST /api/handover/events/[id]/answers', () => {
  it('the outgoing person answers a question of the event', async () => {
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT, { questionId: QUESTION, answer: 'Im Schrank' })
    expect(res.status).toBe(200)
    expect(h.client.answerQuestion).toHaveBeenCalledWith('alice', QUESTION, 'Im Schrank')
  })

  it('the incoming person, who asks, does not answer: 403 forbidden', async () => {
    const res = await post({ id: 'bob', roles: ['member'] }, EVENT, { questionId: QUESTION, answer: 'x' })
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.client.answerQuestion).not.toHaveBeenCalled()
  })

  it('a question of another event is 404 not_found and the leaf is not asked to answer it', async () => {
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT, { questionId: FOREIGN, answer: 'x' })
    expect([res.status, await res.json()]).toEqual([404, { error: 'not_found' }])
    expect(h.client.answerQuestion).not.toHaveBeenCalled()
  })

  it('a person who cannot see the event is 404 not_found, the same body as for a random id', async () => {
    const eve = { id: 'eve', roles: ['member'] }
    const hidden = await post(eve, EVENT, { questionId: QUESTION, answer: 'x' })
    const random = await post(eve, UNKNOWN, { questionId: QUESTION, answer: 'x' })
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('a body without a question id or an answer is 422 invalid_input', async () => {
    const alice = { id: 'alice', roles: ['member'] }
    expect((await post(alice, EVENT, { answer: 'x' })).status).toBe(422)
    expect((await post(alice, EVENT, { questionId: QUESTION })).status).toBe(422)
  })
})
