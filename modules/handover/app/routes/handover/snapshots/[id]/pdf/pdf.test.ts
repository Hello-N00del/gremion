// @vitest-environment node
// GET /handover/snapshots/[id]/pdf: the sealed snapshot as an attachment. A snapshot the person cannot see answers 404, the
// same as an id that does not exist; a visible one is a real PDF with the day the retention clock starts in its file name.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'
import { EVENT, OTHER_UNIT, SNAP, TRACK, eventView, trackView } from '$lib/server/handover/screen.testkit'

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

vi.mock('$lib/server/handover/pdf', async (orig) => {
  const real = await orig<typeof import('$lib/server/handover/pdf')>()
  return { ...real, renderSnapshotPdf: vi.fn(real.renderSnapshotPdf) }
})

import { renderSnapshotPdf } from '$lib/server/handover/pdf'
import { GET } from './+server'

const document = (anchorDate: string | null = '2027-03-31') => ({
  v: 1,
  frozenAt: '2027-03-31T10:00:00.000Z',
  track: { id: TRACK, key: 'k', name: 'Finanzreferat Übergabe 🙂' },
  event: { id: EVENT, outgoingUserId: 'alice', incomingUserId: 'bob', termEnd: '2027-03-31', createdAt: '2027-03-01T10:00:00.000Z' },
  sections: [{ id: 's', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'Ansprechpersonen', body: 'Frau Muster', required: true, sortOrder: 1 }],
  signatories: [{ id: 'g', partyKind: 'outgoing', userId: 'alice', displayName: 'Alice Example', capacity: 'Finanzreferentin', stepUpAt: null, signedAt: '2027-03-31T10:15:00.000Z' }],
  gaps: [],
  steps: [],
  contributions: [],
  questions: [],
  retention: { rowId: 'RC-HND-TRACK', snapshotRowId: 'RC-HND-SNAP', years: 2, anchor: 'term_end', anchorDate, retainUntil: '2029-03-31' },
})
const snapshot = (anchorDate: string | null = '2027-03-31') => ({
  id: SNAP,
  eventId: EVENT,
  contentHash: 'abc',
  auditLogId: '7',
  auditRowHash: 'r',
  finalizedAt: '2027-03-31T10:20:00.000Z',
  createdAt: '2027-03-31T10:00:00.000Z',
  document: document(anchorDate),
  redactions: [],
  verification: { ok: true, badPaths: [] },
})

const call = (user: unknown, id = SNAP) => (GET as unknown as (e: unknown) => Promise<Response>)({ locals: { auth: async () => (user ? { user } : null) }, params: { id } })
const alice = { id: 'alice', roles: ['member'] }
const carla = { id: 'carla', roles: ['member'] }

beforeEach(() => {
  for (const fn of [...Object.values(h.events), ...Object.values(h.tracks)]) fn.mockReset()
  h.scope = { admin: false, unitIds: [] }
  h.events.getSnapshot.mockImplementation(async (_a: string, id: string) => {
    if (id === SNAP) return snapshot()
    throw new HandoverServiceError(404, 'snapshot_not_found')
  })
  h.events.get.mockResolvedValue(eventView({ state: 'SIGNED', frozen: true, snapshotId: SNAP }))
  h.tracks.get.mockResolvedValue(trackView())
})

describe('GET /handover/snapshots/[id]/pdf', () => {
  it('answers a party of the event with a PDF attachment named after the anchor day', async () => {
    const res = await call(alice)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="handover-2027-03-31.pdf"')
    expect(res.headers.get('cache-control')).toContain('no-store')
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect(new TextDecoder('latin1').decode(bytes.slice(0, 5))).toBe('%PDF-')
  })

  it('hands the leaf verdict, the content hash and the audit entry id to the renderer', async () => {
    await call(alice)
    expect(vi.mocked(renderSnapshotPdf).mock.calls.at(-1)?.[2]).toEqual({ verified: true, contentHash: 'abc', auditLogId: '7' })
  })

  it('a snapshot whose integrity check failed is not archived as a clean file: the renderer is told it is not verified', async () => {
    h.events.getSnapshot.mockResolvedValue({ ...snapshot(), verification: { ok: false, badPaths: ['/sections/0/body'] } })
    const res = await call(alice)
    expect(res.status).toBe(200)
    expect(vi.mocked(renderSnapshotPdf).mock.calls.at(-1)?.[2]).toMatchObject({ verified: false, contentHash: 'abc' })
  })

  it('a snapshot of an event the person cannot see is 404, the same as an unknown id, and no PDF', async () => {
    h.scope = { admin: false, unitIds: [OTHER_UNIT] }
    const hidden = await call(carla)
    expect(hidden.status).toBe(404)
    expect(hidden.headers.get('content-type')).not.toBe('application/pdf')
    const unknown = await call(carla, '0192f0c4-0000-7000-8000-0000000000ff')
    expect(unknown.status).toBe(404)
    expect(await hidden.json()).toEqual(await unknown.json())
  })

  it('an id that is no guid is 404 and never reaches the leaf', async () => {
    expect((await call(alice, '../x')).status).toBe(404)
    expect(h.events.getSnapshot).not.toHaveBeenCalled()
  })

  it('is 403 for somebody who is not signed in as a member', async () => {
    expect((await call(null)).status).toBe(403)
  })

  it('a document whose anchor is no calendar day still downloads, under a plain name', async () => {
    h.events.getSnapshot.mockResolvedValue(snapshot('../../etc'))
    const res = await call(alice)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="handover.pdf"')
  })

  it('a leaf that is down is a 503, not a PDF', async () => {
    h.events.getSnapshot.mockRejectedValue(new TypeError('fetch failed'))
    expect((await call(alice)).status).toBe(503)
  })
})
