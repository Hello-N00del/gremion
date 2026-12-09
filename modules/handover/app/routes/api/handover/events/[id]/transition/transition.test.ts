// @vitest-environment node
// POST /api/handover/events/[id]/transition over the REAL service and role matrix with a fake leaf client: the
// outgoing person or an admin; the incoming person sees the event and is refused (403); a person who cannot see it
// gets 404 not_found with the body of an id that does not exist.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), transition: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() } }))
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
const alice = { id: 'alice', roles: ['member'] }
const bob = { id: 'bob', roles: ['member'] }
const eve = { id: 'eve', roles: ['member'] }
const root = { id: 'root', roles: ['it-admin', 'member'] }
const view = {
  id: EVENT,
  trackId: 'track-1',
  state: 'PREPARING',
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
  h.client.transition.mockReset().mockResolvedValue({ ...view, state: 'READY' })
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
})

describe('POST /api/handover/events/[id]/transition', () => {
  it('the outgoing person moves the event on', async () => {
    const res = await post(alice, EVENT, { to: 'READY' })
    expect(res.status).toBe(200)
    expect((await res.json()).data.state).toBe('READY')
    expect(h.client.transition).toHaveBeenCalledWith('alice', EVENT, 'READY')
  })

  it('an admin does too', async () => {
    expect((await post(root, EVENT, { to: 'READY' })).status).toBe(200)
  })

  it('the incoming person can see the event and is 403 forbidden; nothing is sent', async () => {
    const res = await post(bob, EVENT, { to: 'READY' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
    expect(h.client.transition).not.toHaveBeenCalled()
  })

  it('a person who cannot see the event gets 404 not_found, the same body as for an id that does not exist', async () => {
    const hidden = await post(eve, EVENT, { to: 'READY' })
    const random = await post(eve, UNKNOWN, { to: 'READY' })
    expect(hidden.status).toBe(404)
    expect(random.status).toBe(404)
    expect(await hidden.json()).toEqual({ error: 'not_found' })
    expect(await random.json()).toEqual({ error: 'not_found' })
    expect(h.client.transition).not.toHaveBeenCalled()
  })

  it('an admin on an id that does not exist is 404 too', async () => {
    const res = await post(root, UNKNOWN, { to: 'READY' })
    expect([res.status, await res.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('a state that does not exist is 422 invalid_input', async () => {
    const res = await post(alice, EVENT, { to: 'DONE' })
    expect([res.status, await res.json()]).toEqual([422, { field: 'to', error: 'invalid_input' }])
    expect((await post(alice, EVENT, undefined)).status).toBe(422)
  })

  it('the refusal of the leaf is passed on (the gate is open: 422 gate_open with what blocks)', async () => {
    h.client.transition.mockRejectedValueOnce(new HandoverServiceError(422, 'gate_open', { blocking: ['x'] }))
    const res = await post(alice, EVENT, { to: 'READY' })
    expect([res.status, await res.json()]).toEqual([422, { blocking: ['x'], error: 'gate_open' }])
  })

  it('403 for a guest, and the leaf is not asked', async () => {
    expect((await post({ id: 'g', roles: ['guest'] }, EVENT, { to: 'READY' })).status).toBe(403)
    expect(h.client.get).not.toHaveBeenCalled()
  })
})
