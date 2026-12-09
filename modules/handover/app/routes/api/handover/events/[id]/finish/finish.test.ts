// @vitest-environment node
// POST /api/handover/events/[id]/finish: repeats the last step of a signature, safe at any point. A failed audit
// write is 502 audit_pending (the snapshot is frozen and waits); audit_mismatch is surfaced; an event the person
// cannot see is 404 not_found; somebody who can see it but is neither admin, outgoing nor signatory is 403.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({ client: { get: vi.fn(), freeze: vi.fn(), finalize: vi.fn() }, tracks: { get: vi.fn(), list: vi.fn() }, audit: vi.fn() }))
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
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const TRACK_ROW = { id: 'track-1', archivedAt: null, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: 'unit-1', resolvedOrgUnitId: 'unit-1' }] }
const view = { id: EVENT, trackId: 'track-1', state: 'HANDOFF', outgoingUserId: 'alice', incomingUserId: 'bob', signatories: [{ id: 's2', partyKind: 'incoming', userId: 'bob' }] }
const post = (user: unknown, id: string) => POST({ locals: asUser(user), params: { id } } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.client.freeze.mockReset().mockResolvedValue({ snapshotId: 'snap', contentHash: 'hash' })
  h.client.finalize.mockReset().mockResolvedValue({ ...view, state: 'SIGNED' })
  h.audit.mockReset().mockResolvedValue({ id: 7, rowHash: 'row-hash' })
  h.tracks.get.mockReset().mockResolvedValue(TRACK_ROW)
  h.tracks.list.mockReset().mockResolvedValue([TRACK_ROW])
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('POST /api/handover/events/[id]/finish', () => {
  it.each([
    ['the outgoing person', { id: 'alice', roles: ['member'] }],
    ['a signatory', { id: 'bob', roles: ['member'] }],
    ['an admin', { id: 'root', roles: ['it-admin', 'member'] }],
  ])('%s finishes it: freeze, audit entry, finalize', async (_who, user) => {
    const res = await post(user, EVENT)
    expect(res.status).toBe(200)
    expect((await res.json()).data.state).toBe('SIGNED')
    expect(h.client.finalize).toHaveBeenCalledWith(user.id, EVENT, { auditLogId: 7, auditRowHash: 'row-hash' })
  })

  it('a failed audit write is 502 audit_pending, and the next call finishes it', async () => {
    h.audit.mockRejectedValueOnce(new Error('connection terminated'))
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT)
    expect([res.status, await res.json()]).toEqual([502, { error: 'audit_pending' }])
    expect(h.client.finalize).not.toHaveBeenCalled()
    expect((await post({ id: 'alice', roles: ['member'] }, EVENT)).status).toBe(200)
  })

  it('audit_mismatch of the leaf is surfaced as 409', async () => {
    h.client.finalize.mockRejectedValueOnce(new HandoverServiceError(409, 'audit_mismatch'))
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT)
    expect([res.status, await res.json()]).toEqual([409, { error: 'audit_mismatch' }])
  })

  it('a member of the unit the track is bound to sees the event and is 403 forbidden', async () => {
    const res = await post({ id: 'dan', roles: ['member'] }, EVENT)
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.client.freeze).not.toHaveBeenCalled()
  })

  it('a person who cannot see the event is 404 not_found, the same body as for a random id', async () => {
    const eve = { id: 'eve', roles: ['member'] }
    const hidden = await post(eve, EVENT)
    const random = await post(eve, UNKNOWN)
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
    expect(h.client.freeze).not.toHaveBeenCalled()
  })
})
