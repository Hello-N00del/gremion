// @vitest-environment node
// The end-of-term view: the events whose term ends in the period, with their states. A view only. What a person sees is
// what the event list of the service gives them (an admin: all; anybody else: the events of the tracks they see and the
// ones they are a party of), so an event of a track nobody told them about is not in the overview either.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OTHER_UNIT, TRACK, UNIT, trackView } from '$lib/server/handover/screen.testkit'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => [], {}) }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))

const SECOND_TRACK = '0192f0c4-0000-7000-8000-0000000000a2'
const h = vi.hoisted(() => ({
  events: { list: vi.fn() },
  tracks: { get: vi.fn(), list: vi.fn() },
  scope: { admin: true, unitIds: [] as string[] },
}))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<typeof import('$lib/server/handover/backend/events-client')>()), eventsClient: h.events }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.tracks }))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async () => h.scope }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds, HANDOVER_ADMIN_ROLE: 'it-admin' }
})
vi.mock('$lib/server/handover/kernel-reads', () => ({
  displayNamesOf: async (ids: string[]) => new Map(ids.map((id) => [id, id === 'alice' ? 'Alice Example' : id])),
  kernelReads: {},
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [], listOrgUnits: async () => [], listOrgUnitMembers: async () => [] }))

import { load } from './+page.server'

type Data = Awaited<ReturnType<typeof import('$lib/server/handover/event-screens').loadTermScreen>>
const run = (user: unknown, query = '') =>
  (load as unknown as (e: unknown) => Promise<Data>)({ locals: { auth: async () => (user ? { user } : null) }, url: new URL(`https://x.example.org/handover/term${query}`) })

const root = { id: 'root', roles: ['member', 'it-admin'] }
const carla = { id: 'carla', roles: ['member'] }

const summary = (id: string, state: string, over: Record<string, unknown> = {}) => ({
  id,
  trackId: TRACK,
  state,
  outgoingUserId: 'alice',
  incomingUserId: 'bob',
  termEnd: '2027-03-31',
  frozen: state === 'SIGNED',
  snapshotId: state === 'SIGNED' ? `snap-${id}` : null,
  createdAt: '2027-03-01T10:00:00.000Z',
  signedAt: state === 'SIGNED' ? '2027-03-31T10:00:00.000Z' : null,
  ...over,
})

beforeEach(() => {
  for (const fn of [...Object.values(h.events), ...Object.values(h.tracks)]) fn.mockReset()
  h.scope = { admin: true, unitIds: [] }
  h.tracks.list.mockResolvedValue([trackView(), trackView({ id: SECOND_TRACK, name: 'Schriftführung' })])
  h.events.list.mockResolvedValue([summary('e1', 'PREPARING'), summary('e2', 'HANDOFF', { trackId: SECOND_TRACK }), summary('e3', 'SIGNED')])
})

describe('term page load', () => {
  it('lists the events of the term with their state, the track name and the names of the people', async () => {
    const d = await run(root, '?from=2027-01-01&to=2027-12-31')
    expect(d.events.map((e) => [e.id, e.state])).toEqual([['e1', 'PREPARING'], ['e2', 'HANDOFF'], ['e3', 'SIGNED']])
    expect(d.events[1]!.trackName).toBe('Schriftführung')
    expect(d.events[0]!.outgoingName).toBe('Alice Example')
    expect(d.events[2]!.snapshotId).toBe('snap-e3')
    expect(d.from).toBe('2027-01-01')
    expect(d.to).toBe('2027-12-31')
    expect(d.badRange).toBe(false)
  })

  it('asks the leaf for the period and nothing else', async () => {
    await run(root, '?from=2027-01-01&to=2027-12-31')
    expect(h.events.list).toHaveBeenCalledWith('root', { termFrom: '2027-01-01', termTo: '2027-12-31' })
  })

  it('a period with only one end is a period with only that end', async () => {
    await run(root, '?from=2027-01-01')
    expect(h.events.list).toHaveBeenCalledWith('root', { termFrom: '2027-01-01' })
  })

  it('a period that is no calendar day, or runs backwards, is shown without a filter and says so', async () => {
    for (const q of ['?from=2027-02-30', '?from=abc&to=2027-01-01', '?from=2027-12-31&to=2027-01-01']) {
      h.events.list.mockClear()
      const d = await run(root, q)
      expect(d.badRange, q).toBe(true)
      expect(h.events.list, q).toHaveBeenCalledWith('root', {})
      expect(d.from).toBe('')
    }
  })

  it('without a period it lists everything, with no filter and no complaint', async () => {
    const d = await run(root)
    expect(d.badRange).toBe(false)
    expect(h.events.list).toHaveBeenCalledWith('root', {})
  })

  it('a person who is no admin gets the events of the tracks they see and those they are a party of, not the rest', async () => {
    h.scope = { admin: false, unitIds: [UNIT] }
    h.tracks.list.mockResolvedValue([trackView(), trackView({ id: SECOND_TRACK, name: 'Schriftführung', bindings: [{ id: 'b2', kind: 'org_unit', roleId: null, orgUnitId: OTHER_UNIT, resolvedOrgUnitId: OTHER_UNIT }] })])
    h.events.list.mockImplementation(async (_a: string, f: { trackId?: string; userId?: string }) => {
      if (f.trackId === TRACK) return [summary('e1', 'PREPARING')]
      if (f.userId === 'carla') return []
      return [summary('hidden', 'HANDOFF', { trackId: SECOND_TRACK })]
    })
    const d = await run(carla)
    expect(d.events.map((e) => e.id)).toEqual(['e1'])
  })

  it('is 403 for somebody who is not signed in as a member', async () => {
    await expect(run(null)).rejects.toMatchObject({ status: 403 })
  })

  it('a leaf that is down is a 503 page', async () => {
    h.events.list.mockRejectedValue(new TypeError('fetch failed'))
    await expect(run(root)).rejects.toMatchObject({ status: 503 })
  })
})
