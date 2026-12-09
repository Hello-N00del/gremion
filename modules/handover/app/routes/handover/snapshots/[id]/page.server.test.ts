// @vitest-environment node
// The sealed snapshot page load: a snapshot of an event the person cannot see is 404 (the same as an unknown id, never 403,
// never data); a visible one is read-only data with the integrity verdict, and never says who erased what.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'
import { EVENT, OTHER_UNIT, SNAP, UNIT, eventView, signatory, trackView } from '$lib/server/handover/screen.testkit'

vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => [], {}) }))
vi.mock('$lib/server/audit-db', () => ({ appendAuditOnce: vi.fn() }))

const h = vi.hoisted(() => ({
  events: { get: vi.fn(), getSnapshot: vi.fn() },
  tracks: { get: vi.fn(), list: vi.fn() },
  scope: { admin: false, unitIds: [] as string[] },
}))
vi.mock('$lib/server/handover/backend/events-client', async (orig) => ({ ...(await orig<typeof import('$lib/server/handover/backend/events-client')>()), eventsClient: h.events }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.tracks }))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async () => h.scope }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds, HANDOVER_ADMIN_ROLE: 'it-admin' }
})
vi.mock('$lib/server/handover/kernel-reads', () => ({ displayNamesOf: async () => new Map(), kernelReads: {} }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, getOrgUnitIdsForUser: async () => [], listOrgUnits: async () => [], listOrgUnitMembers: async () => [] }))

import { load } from './+page.server'

type Data = Awaited<ReturnType<typeof import('$lib/server/handover/event-screens').loadSnapshotScreen>>
const run = (user: unknown, id = SNAP) => (load as unknown as (e: unknown) => Promise<Data>)({ locals: { auth: async () => (user ? { user } : null) }, params: { id } })
const alice = { id: 'alice', roles: ['member'] }
const carla = { id: 'carla', roles: ['member'] }

const stored = (over: Record<string, unknown> = {}) => ({
  id: SNAP,
  eventId: EVENT,
  contentHash: 'abc',
  auditLogId: '7',
  auditRowHash: 'r',
  finalizedAt: '2027-03-31T10:20:00.000Z',
  createdAt: '2027-03-31T10:00:00.000Z',
  document: { v: 1, sections: [{ title: 'Ansprechpersonen', body: null }] },
  redactions: [] as { path: string; reason: string; actor: string; createdAt: string }[],
  verification: { ok: true, badPaths: [] as string[] },
  ...over,
})

beforeEach(() => {
  for (const fn of [...Object.values(h.events), ...Object.values(h.tracks)]) fn.mockReset()
  h.scope = { admin: false, unitIds: [] }
  h.events.getSnapshot.mockImplementation(async (_a: string, id: string) => {
    if (id === SNAP) return stored()
    throw new HandoverServiceError(404, 'snapshot_not_found')
  })
  h.events.get.mockResolvedValue(eventView({ state: 'SIGNED', frozen: true, snapshotId: SNAP, signatories: [signatory()] }))
  h.tracks.get.mockResolvedValue(trackView())
})

describe('snapshot page load', () => {
  it('a party of the event reads the snapshot, with the checksum verdict', async () => {
    const d = await run(alice)
    expect(d.snapshot.id).toBe(SNAP)
    expect(d.snapshot.contentHash).toBe('abc')
    expect(d.verified).toBe(true)
  })

  it('a member of a unit the track is bound to reads it too', async () => {
    h.scope = { admin: false, unitIds: [UNIT] }
    expect((await run(carla)).snapshot.id).toBe(SNAP)
  })

  it('a snapshot of an event the person cannot see is 404, the same as an unknown id', async () => {
    h.scope = { admin: false, unitIds: [OTHER_UNIT] }
    await expect(run(carla)).rejects.toMatchObject({ status: 404 })
    await expect(run(carla, '0192f0c4-0000-7000-8000-0000000000ff')).rejects.toMatchObject({ status: 404 })
  })

  it('an id that is no guid is 404 and never reaches the leaf', async () => {
    for (const id of ['a/b', '..', '']) await expect(run(alice, id), id).rejects.toMatchObject({ status: 404 })
    expect(h.events.getSnapshot).not.toHaveBeenCalled()
  })

  it('a person who is not signed in as a member gets 403', async () => {
    await expect(run(null)).rejects.toMatchObject({ status: 403 })
  })

  it('a checksum the leaf failed is not verified', async () => {
    h.events.getSnapshot.mockResolvedValue(stored({ verification: { ok: false, badPaths: ['/sections/0/body'] } }))
    expect((await run(alice)).verified).toBe(false)
  })

  it('an erased text is listed by its path only: who erased it and why stay with the admin', async () => {
    h.events.getSnapshot.mockResolvedValue(stored({ redactions: [{ path: '/sections/0/body', reason: 'erasure_request', actor: 'root', createdAt: '2027-05-01T00:00:00.000Z' }] }))
    const d = await run(alice)
    expect(d.snapshot.redactedPaths).toEqual(['/sections/0/body'])
    expect(JSON.stringify(d)).not.toContain('erasure_request')
    expect(JSON.stringify(d)).not.toContain('root')
  })

  it('an erased text inside a contribution the reader may not read is not a false tamper warning', async () => {
    h.events.getSnapshot.mockResolvedValue(
      stored({
        document: {
          v: 1,
          contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'ok', fetchedAt: null, payload: { items: [{ id: 'i1', title: null, detail: null, dueDate: null, assignee: null }], totalCount: 1, truncated: false, link: null } }],
        },
        redactions: [{ path: '/contributions/0/payload/items/0/title', reason: 'person_erasure', actor: 'root', createdAt: '2027-05-01T00:00:00.000Z' }],
      }),
    )
    // a party who belongs to no unit the answer covers gets the content cut out of the document: the path is gone with it
    const d = await run(alice)
    expect(JSON.stringify(d.snapshot.document)).toContain('withheld')
    expect(d.verified).toBe(true)
  })

  it('a leaf that is down is a 503 page', async () => {
    h.events.getSnapshot.mockRejectedValue(new TypeError('fetch failed'))
    await expect(run(alice)).rejects.toMatchObject({ status: 503 })
  })
})
