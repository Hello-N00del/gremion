// @vitest-environment node
// The track page load over the REAL service and the real screen gate, with a fake leaf client: a track the
// person cannot see is 404 (the same as an id that does not exist, never 403, never data), a member sees it, an
// editor only where the service says so (a signatory reads, a bound member and the admin edit, an archived
// track nobody edits).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const ROLE = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const UNIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_UNIT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'

const h = vi.hoisted(() => ({
  client: { get: vi.fn(), listSections: vi.fn() },
  roleRows: [] as Array<{ id: string; name: string; org_unit_id: string }>,
  scope: { admin: false, unitIds: [] as string[] },
}))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => {
  const access = { visibleUnitIds: async () => h.scope }
  return { handoverAccess: access, visibleUnitIds: access.visibleUnitIds }
})
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => h.roleRows, {}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null, listOrgUnits: async () => [{ id: UNIT, name: 'StuRa' }] }))

import { load } from './+page.server'

type Data = { track: Record<string, unknown>; sections: Array<Record<string, unknown>>; canEdit: boolean; admin: boolean }
const run = (user: unknown, id = TRACK) =>
  (load as unknown as (e: unknown) => Promise<Data>)({ locals: { auth: async () => (user ? { user } : null) }, params: { id } })
const alice = { id: 'alice', roles: ['member'] }

const track = (over: Record<string, unknown> = {}) => ({
  id: TRACK,
  key: 'finanzreferat',
  name: 'Finanzreferat',
  description: 'Alles rund ums Geld',
  countersignRequired: true,
  proposalWindowDays: 60,
  createdBy: 'root',
  createdAt: '2026-12-01T00:00:00.000Z',
  archivedAt: null,
  bindings: [{ id: 'b1', kind: 'role', roleId: ROLE, orgUnitId: null, resolvedOrgUnitId: UNIT }],
  modules: [],
  ...over,
})
const section = (over: Record<string, unknown> = {}) => ({
  id: '0192f0c4-0000-7000-8000-0000000000b1',
  trackId: TRACK,
  sectionType: 'contacts',
  sourceKind: 'guided',
  moduleId: null,
  title: 'Ansprechpersonen',
  body: 'Frau Muster, alice@example.org',
  required: true,
  sortOrder: 10,
  updatedBy: 'alice',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-02T00:00:00.000Z',
  ...over,
})

beforeEach(() => {
  h.client.get.mockReset()
  h.client.listSections.mockReset()
  h.roleRows = [{ id: ROLE, name: 'Finanzreferentin', org_unit_id: UNIT }]
  h.scope = { admin: false, unitIds: [UNIT] }
  h.client.get.mockResolvedValue(track())
  h.client.listSections.mockResolvedValue([section()])
})

describe('handover track page load', () => {
  it.each([[null], [{ id: 'g', roles: ['guest'] }]])('%j is refused with 403 and nothing is read', async (user) => {
    await expect(run(user)).rejects.toMatchObject({ status: 403 })
    expect(h.client.get).not.toHaveBeenCalled()
  })

  it('a person who cannot see the track gets 404, the same as for an id that does not exist', async () => {
    h.scope = { admin: false, unitIds: [OTHER_UNIT] }
    h.client.get.mockRejectedValueOnce(new HandoverServiceError(404, 'not_found'))
    await expect(run(alice)).rejects.toMatchObject({ status: 404 })
    h.client.get.mockRejectedValueOnce(new HandoverServiceError(404, 'not_found'))
    await expect(run(alice, '0192f0c4-0000-7000-8000-0000000000ff')).rejects.toMatchObject({ status: 404 })
    expect(h.client.listSections).not.toHaveBeenCalled()
  })

  it('an id that is no guid is 404 and never reaches the leaf', async () => {
    for (const id of ['a/b', '..', 'x', '']) await expect(run(alice, id), id).rejects.toMatchObject({ status: 404 })
    expect(h.client.get).not.toHaveBeenCalled()
  })

  it('a playbook the leaf does not give is 404 too, not an empty page', async () => {
    h.client.listSections.mockRejectedValueOnce(new HandoverServiceError(404, 'not_found'))
    await expect(run(alice)).rejects.toMatchObject({ status: 404 })
  })

  it('a member of the bound unit sees the track, its sections (narrowed) and may edit', async () => {
    const data = await run(alice)
    expect(data.canEdit).toBe(true)
    expect(data.admin).toBe(false)
    expect(data.track).toMatchObject({ id: TRACK, name: 'Finanzreferat', countersignRequired: true, archived: false })
    expect((data.track.bindings as Array<Record<string, unknown>>)[0]).toMatchObject({ roleName: 'Finanzreferentin', unitName: 'StuRa' })
    expect(data.sections).toEqual([
      { id: '0192f0c4-0000-7000-8000-0000000000b1', sectionType: 'contacts', sourceKind: 'guided', moduleId: null, title: 'Ansprechpersonen', body: 'Frau Muster, alice@example.org', required: true, sortOrder: 10 },
    ])
    expect(JSON.stringify(data)).not.toMatch(/createdBy|updatedBy|trackId/)
  })

  it('a signatory of an event (the leaf shows them the track, they sit in no bound unit) reads and gets no editor', async () => {
    h.scope = { admin: false, unitIds: [OTHER_UNIT] }
    const data = await run(alice)
    expect(data.track.name).toBe('Finanzreferat')
    expect(data.canEdit).toBe(false)
  })

  it('the admin may edit and is told so', async () => {
    h.scope = { admin: true, unitIds: [] }
    const data = await run({ id: 'root', roles: ['it-admin', 'member'] })
    expect(data).toMatchObject({ canEdit: true, admin: true })
  })

  it('an archived track is for the administration only: a member gets 404 (the leaf hides it), the admin reads it and cannot edit', async () => {
    h.client.get.mockRejectedValueOnce(new HandoverServiceError(404, 'not_found'))
    await expect(run(alice)).rejects.toMatchObject({ status: 404 })
    h.client.get.mockResolvedValue(track({ archivedAt: '2026-12-05T00:00:00.000Z' }))
    h.scope = { admin: true, unitIds: [] }
    const data = await run({ id: 'root', roles: ['it-admin', 'member'] })
    expect(data.canEdit).toBe(false)
    expect(data.track.archived).toBe(true)
  })

  it('a leaf that cannot be reached is a 503 page, not a 500', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.client.get.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(run(alice)).rejects.toMatchObject({ status: 503 })
  })
})
