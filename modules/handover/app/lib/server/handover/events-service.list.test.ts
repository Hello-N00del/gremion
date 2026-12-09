// @vitest-environment node
// The event list of a person who is not an admin: the tracks they see, plus the events they are a party of.
// A trackId filter for a track they cannot see lists nothing of that track (empty, never data).
import { describe, expect, it, vi } from 'vitest'
import { createEventsService, type EventsServiceDeps } from './events-service'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [] }))

const VISIBLE_TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const HIDDEN_TRACK = '0192f0c4-0000-7000-8000-0000000000a2'
const summary = (id: string, trackId: string) => ({ id, trackId, state: 'READY', createdAt: '2027-03-01T10:00:00.000Z' })

type Filter = { trackId?: string; userId?: string }

function setup() {
  // the leaf lists by the filter it gets: a track's events for anybody who asks per track, the person's own with userId
  const list = vi.fn(async (_actor: string, f: Filter) => {
    if (f.userId !== undefined) return []
    if (f.trackId === HIDDEN_TRACK) return [summary('0192f0c4-0000-7000-8000-0000000000e2', HIDDEN_TRACK)]
    if (f.trackId === VISIBLE_TRACK) return [summary('0192f0c4-0000-7000-8000-0000000000e1', VISIBLE_TRACK)]
    return []
  })
  const deps = {
    events: { list },
    tracks: {},
    access: { visibleUnitIds: vi.fn(async () => ({ admin: false, unitIds: [] })) },
    visibleTrackIds: vi.fn(async () => new Set([VISIBLE_TRACK])),
    names: vi.fn(async () => new Map()),
    now: () => new Date('2027-03-01T10:00:00.000Z'),
  }
  return { list, svc: createEventsService(deps as unknown as EventsServiceDeps) }
}

const person = { id: 'carla', roles: ['member'] }

describe('listEvents for a person who is not an admin', () => {
  it('a trackId filter for a track they cannot see lists none of its events and never asks the leaf for it by track', async () => {
    const { svc, list } = setup()
    expect(await svc.listEvents(person, { trackId: HIDDEN_TRACK })).toEqual([])
    const byTrack = list.mock.calls.filter(([, f]) => (f as Filter).trackId === HIDDEN_TRACK && (f as Filter).userId === undefined)
    expect(byTrack).toEqual([])
  })

  it('a trackId filter for a visible track lists its events', async () => {
    const { svc } = setup()
    const out = await svc.listEvents(person, { trackId: VISIBLE_TRACK })
    expect(out.map((e) => e.trackId)).toEqual([VISIBLE_TRACK])
  })

  it('without a filter they get the visible tracks only', async () => {
    const { svc } = setup()
    const out = await svc.listEvents(person, {})
    expect(out.map((e) => e.trackId)).toEqual([VISIBLE_TRACK])
  })
})
