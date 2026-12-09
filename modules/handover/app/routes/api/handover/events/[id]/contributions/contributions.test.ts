// @vitest-environment node
// POST /api/handover/events/[id]/contributions: the outgoing person of the event or an admin asks the modules of
// the track again. The org units are the ones of the track's stored bindings: a body that names others is not
// read. A module that fails is stored as unavailable and the answer is still 200 (the event page still loads).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const h = vi.hoisted(() => ({
  client: { get: vi.fn(), putContributions: vi.fn() },
  tracks: { get: vi.fn(), listSections: vi.fn() },
  provider: vi.fn(),
  getTrack: vi.fn(),
  listVisibleTracks: vi.fn(),
  moduleState: vi.fn(),
}))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<object>()), eventsClient: h.client }))
vi.mock('$lib/server/handover/backend/tracks-client', async (orig) => ({ ...(await orig<object>()), tracksClient: h.tracks }))
vi.mock('$lib/server/modules/runtime-registry', async (orig) => ({ ...(await orig<object>()), getDataProvider: (key: string) => h.provider(key) }))
vi.mock('$lib/server/module-gate', () => ({ moduleStateForCurrentTenant: async (moduleId: string) => h.moduleState(moduleId) }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: [] }) },
}))
vi.mock('$lib/server/handover/tracks-service', async (orig) => ({ ...(await orig<object>()), getTrack: h.getTrack, listVisibleTracks: h.listVisibleTracks }))
vi.mock('$lib/server/handover/kernel-reads', () => ({ displayNamesOf: async () => new Map(), kernelReads: {} }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

import { POST } from './+server'

const EVENT = '0192f0c4-0000-7000-8000-0000000000e1'
const UNKNOWN = '0192f0c4-0000-7000-8000-0000000000ff'
const UNIT = '0192f0c4-1111-7000-8000-00000000000a'
const FOREIGN_UNIT = '0192f0c4-1111-7000-8000-0000000000ff'
const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const view = { id: EVENT, trackId: 'track-1', outgoingUserId: 'alice', incomingUserId: 'bob', signatories: [{ id: 's2', partyKind: 'incoming', userId: 'bob' }] }
const post = (user: unknown, id: string, body?: unknown) =>
  POST({ locals: asUser(user), params: { id }, request: new Request('http://x.invalid', { method: 'POST', body: JSON.stringify(body ?? {}) }) } as never)

beforeEach(() => {
  h.client.get.mockReset().mockImplementation(async (_a: string, id: string) => {
    if (id === EVENT) return view
    throw new HandoverServiceError(404, 'event_not_found')
  })
  h.client.putContributions.mockReset().mockImplementation(async (_a: string, _e: string, moduleId: string, input: { status: string; sections: { sectionType: string }[] }) =>
    input.sections.map((s) => ({ moduleId, sectionType: s.sectionType, status: input.status })),
  )
  h.tracks.get.mockReset().mockResolvedValue({ id: 'track-1', modules: ['board'], bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: UNIT, resolvedOrgUnitId: UNIT }] })
  h.tracks.listSections.mockReset().mockResolvedValue([])
  h.provider.mockReset().mockReturnValue(undefined)
  h.moduleState.mockReset().mockResolvedValue({ served: true })
  h.getTrack.mockReset().mockResolvedValue(null)
  h.listVisibleTracks.mockReset().mockResolvedValue([])
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

describe('POST /api/handover/events/[id]/contributions', () => {
  it('the outgoing person refreshes: the provider is asked for the units of the track bindings, whatever the body says', async () => {
    const seen: unknown[] = []
    h.provider.mockReturnValue(async (req: unknown) => {
      seen.push(req)
      return [{ moduleId: 'board', sectionType: 'open_cards', items: [], totalCount: 0, truncated: false, link: null }]
    })
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT, { orgUnitIds: [FOREIGN_UNIT] })
    expect(res.status).toBe(200)
    expect(h.provider).toHaveBeenCalledWith('board:handover-section')
    expect(seen).toMatchObject([{ orgUnitIds: [UNIT], actorUserId: 'alice', actorRoles: ['member'] }])
    expect((await res.json()).data).toEqual([{ moduleId: 'board', sectionType: 'open_cards', status: 'ok' }])
  })

  it('a provider that fails does not fail the refresh: the module is stored as unavailable and the answer is 200', async () => {
    h.provider.mockReturnValue(async () => Promise.reject(new Error('down')))
    const res = await post({ id: 'root', roles: ['it-admin', 'member'] }, EVENT)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual([{ moduleId: 'board', sectionType: 'open_cards', status: 'unavailable' }])
  })

  it('a module that is off (no provider) is stored as inactive', async () => {
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT)
    expect((await res.json()).data[0].status).toBe('inactive')
  })

  it('a module the tenant switched off is stored as inactive although its provider is still registered, and is not asked', async () => {
    const provider = vi.fn(async () => [])
    h.provider.mockReturnValue(provider)
    h.moduleState.mockResolvedValue({ served: false, reason: 'level2-off' })
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT)
    expect((await res.json()).data[0].status).toBe('inactive')
    expect(provider).not.toHaveBeenCalled()
  })

  it('the incoming person sees the event and is 403 forbidden: the modules are not asked', async () => {
    const res = await post({ id: 'bob', roles: ['member'] }, EVENT)
    expect([res.status, await res.json()]).toEqual([403, { error: 'forbidden' }])
    expect(h.provider).not.toHaveBeenCalled()
    expect(h.client.putContributions).not.toHaveBeenCalled()
  })

  it('a person who cannot see the event is 404 not_found, the same body as for a random id', async () => {
    const eve = { id: 'eve', roles: ['member'] }
    const hidden = await post(eve, EVENT)
    const random = await post(eve, UNKNOWN)
    expect([hidden.status, await hidden.json()]).toEqual([404, { error: 'not_found' }])
    expect([random.status, await random.json()]).toEqual([404, { error: 'not_found' }])
  })

  it('a frozen event is the leaf\'s 409 frozen, passed on', async () => {
    h.client.putContributions.mockRejectedValueOnce(new HandoverServiceError(409, 'frozen'))
    const res = await post({ id: 'alice', roles: ['member'] }, EVENT)
    expect([res.status, await res.json()]).toEqual([409, { error: 'frozen' }])
  })
})
