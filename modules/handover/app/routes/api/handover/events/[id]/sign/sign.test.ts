// @vitest-environment node
// POST /api/handover/events/[id]/sign: the designated signatory themself, with a fresh step-up. A stale one is 401
// STEP_UP_REQUIRED with the required level (the page sends the person to the step-up and back); somebody else's
// signatory id is 403; an event the person cannot see is 404 not_found. The last signature of the floor finishes.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), sign: vi.fn(), freeze: vi.fn(), finalize: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() }, audit: vi.fn() }))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<object>()), eventsClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { id: string; roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: u.id === 'dan' ? ['unit-1'] : [] }) },
}))
vi.mock('$lib/server/handover/backend/tracks-client', async (orig) => ({ ...(await orig<object>()), tracksClient: h.tracks }))
vi.mock('$lib/server/handover/kernel-reads', () => ({ displayNamesOf: async () => new Map(), kernelReads: {} }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: (...a: unknown[]) => h.audit(...a) }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

import { POST } from './+server'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const UNKNOWN = '0192f0c4-0000-7000-8000-0000000000ff'
const S_ALICE = '0192f0c4-0000-7000-8000-0000000000a1'
const S_BOB = '0192f0c4-0000-7000-8000-0000000000b1'
const nowSec = () => Date.now() / 1000
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const TRACK_ROW = { id: 'track-1', archivedAt: null, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] }
const session = (id: string, over: Record<string, unknown> = {}) => ({ id, roles: ['member'], loa: 2, authTime: nowSec() - 60, ...over })
const view = (over: Record<string, unknown> = {}) => ({
  id: EVENT,
  trackId: 'track-1',
  state: 'HANDOFF',
  outgoingUserId: 'alice',
  incomingUserId: 'bob',
  signatories: [
    { id: S_ALICE, partyKind: 'outgoing', userId: 'alice', signedAt: null },
    { id: S_BOB, partyKind: 'incoming', userId: 'bob', signedAt: null },
  ],
  floor: { ok: false, missing: ['incoming'] },
  ...over,
})
const post = (user: unknown, id: string, body: unknown) =>
  POST({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'POST', body: JSON.stringify(body) }) } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view()
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.client.sign.mockReset().mockResolvedValue({ id: S_ALICE })
  h.client.freeze.mockReset().mockResolvedValue({ snapshotId: 'snap', contentHash: 'hash' })
  h.client.finalize.mockReset().mockResolvedValue(view({ state: 'SIGNED' }))
  h.audit.mockReset().mockResolvedValue({ id: 7, rowHash: 'row-hash' })
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('POST /api/handover/events/[id]/sign', () => {
  it('the signatory signs with a fresh step-up; the leaf gets the time of the authentication', async () => {
    const user = session('alice')
    const res = await post(user, EVENT, { signatoryId: S_ALICE, capacity: 'Referentin Finanzen' })
    expect(res.status).toBe(200)
    expect(h.client.sign).toHaveBeenCalledWith('alice', EVENT, S_ALICE, { stepUpAt: new Date(user.authTime * 1000).toISOString(), capacity: 'Referentin Finanzen' })
    expect(h.audit).not.toHaveBeenCalled()
  })

  it('a stale step-up is 401 STEP_UP_REQUIRED with requiredLoa 2, and nothing is signed', async () => {
    const res = await post(session('alice', { authTime: nowSec() - 301 }), EVENT, { signatoryId: S_ALICE, capacity: 'x' })
    expect([res.status, await res.json()]).toEqual([401, { requiredLoa: 2, error: 'STEP_UP_REQUIRED' }])
    expect(h.client.sign).not.toHaveBeenCalled()
    const lowLoa = await post(session('alice', { loa: 1 }), EVENT, { signatoryId: S_ALICE, capacity: 'x' })
    expect(lowLoa.status).toBe(401)
  })

  it('somebody else\'s signatory is 403 forbidden', async () => {
    const res = await post(session('alice'), EVENT, { signatoryId: S_BOB, capacity: 'x' })
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.client.sign).not.toHaveBeenCalled()
  })

  it('a person who cannot see the event is 404 not_found, the same body as for a random id', async () => {
    const eve = session('eve')
    const hidden = await post(eve, EVENT, { signatoryId: S_ALICE, capacity: 'x' })
    const random = await post(eve, UNKNOWN, { signatoryId: S_ALICE, capacity: 'x' })
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('the last signature of the floor finishes the event: freeze, one audit entry, finalize; the answer is the signed event', async () => {
    h.client.get.mockImplementation(async (_a: string, id: string) => {
      if (id !== EVENT) throw new HandoverServiceError(404, 'event_not_found')
      return view({ floor: { ok: true, missing: [] } })
    })
    const res = await post(session('bob'), EVENT, { signatoryId: S_BOB, capacity: 'Nachfolger' })
    expect(res.status).toBe(200)
    expect((await res.json()).data.state).toBe('SIGNED')
    expect(h.client.freeze).toHaveBeenCalledTimes(1)
    expect(h.audit).toHaveBeenCalledTimes(1)
    expect(h.audit).toHaveBeenCalledWith({ userId: 'bob', field: 'handover.signed', oldValue: null, newValue: `${EVENT}:hash` }, EVENT)
    expect(h.client.finalize).toHaveBeenCalledWith('bob', EVENT, { auditLogId: 7, auditRowHash: 'row-hash' })
  })

  it('a body without a signatory id or a capacity is 422 invalid_input', async () => {
    expect((await post(session('alice'), EVENT, { capacity: 'x' })).status).toBe(422)
    expect((await post(session('alice'), EVENT, { signatoryId: S_ALICE })).status).toBe(422)
  })
})
