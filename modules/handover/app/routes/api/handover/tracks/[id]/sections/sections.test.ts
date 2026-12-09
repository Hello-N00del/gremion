// @vitest-environment node
// GET/POST/PATCH /api/handover/tracks/[id]/sections over the REAL service with a fake leaf client: a track the
// person cannot see is 404 (not 403), a member of a bound unit edits the playbook, a person who sees the track
// without being in its unit is 403, and a secret-looking text is the leaf's 422 with its reason.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from '$lib/server/handover/backend/http'

const UNIT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const SECTION = '0192f0c4-0000-7000-8000-0000000000b2'

const h = vi.hoisted(() => ({
  client: { get: vi.fn(), listSections: vi.fn(), createSection: vi.fn(), updateSection: vi.fn() },
  units: { alice: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'], carol: [] } as Record<string, string[]>,
}))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { id: string; roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: h.units[u.id] ?? [] }) },
}))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null }))

import { GET, PATCH, POST } from './+server'

const asUser = (user: unknown) => ({ auth: async () => (user ? { user } : null) })
const alice = { id: 'alice', roles: ['member'] }
const carol = { id: 'carol', roles: ['member'] }
const bob = { id: 'bob', roles: ['member'] }
const boundToA = { id: TRACK, bindings: [{ id: 'b', kind: 'org_unit', roleId: null, orgUnitId: UNIT_A, resolvedOrgUnitId: UNIT_A }] }
const req = (method: string, body?: unknown) => new Request('http://x.invalid', { method, body: body === undefined ? undefined : JSON.stringify(body) })
const patch = (user: unknown, body: unknown) => PATCH({ locals: asUser(user), params: { id: TRACK }, request: req('PATCH', body) } as never)
const post = (user: unknown, body: unknown) => POST({ locals: asUser(user), params: { id: TRACK }, request: req('POST', body) } as never)

beforeEach(() => {
  for (const f of Object.values(h.client)) f.mockReset()
})

describe('GET sections', () => {
  it('returns the playbook of a visible track', async () => {
    h.client.listSections.mockResolvedValueOnce([{ id: SECTION }])
    const res = await GET({ locals: asUser(alice), params: { id: TRACK } } as never)
    expect(await res.json()).toEqual({ data: [{ id: SECTION }] })
  })

  it('is 404 not_found for a track the person cannot see', async () => {
    h.client.listSections.mockRejectedValueOnce(new HandoverServiceError(404, 'not_found'))
    const res = await GET({ locals: asUser(bob), params: { id: TRACK } } as never)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
  })
})

describe('PATCH sections (saveSection)', () => {
  it('a member of the bound unit saves the body of a section, with the track', async () => {
    h.client.get.mockResolvedValueOnce(boundToA)
    h.client.listSections.mockResolvedValueOnce([{ id: SECTION, sourceKind: 'guided' }])
    h.client.updateSection.mockResolvedValueOnce({ id: SECTION, body: 'Ordner Finanzen, Aktenschrank 2' })
    const res = await patch(alice, { sectionId: SECTION, body: 'Ordner Finanzen, Aktenschrank 2' })
    expect(res.status).toBe(200)
    expect(h.client.updateSection).toHaveBeenCalledWith('alice', { admin: false, unitIds: [UNIT_A] }, TRACK, SECTION, { body: 'Ordner Finanzen, Aktenschrank 2' })
  })

  it('a module section belongs to the admin: a member of the bound unit gets 403 and the leaf is not asked to change it', async () => {
    h.client.get.mockResolvedValueOnce(boundToA)
    h.client.listSections.mockResolvedValueOnce([{ id: SECTION, sourceKind: 'module' }])
    const res = await patch(alice, { sectionId: SECTION, title: 'Nichts', body: null })
    expect(res.status).toBe(403)
    expect(h.client.updateSection).not.toHaveBeenCalled()
  })

  it('a track the person cannot see is 404, not 403', async () => {
    h.client.get.mockRejectedValueOnce(new HandoverServiceError(404, 'not_found'))
    const res = await patch(bob, { sectionId: SECTION, body: 'x' })
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not_found' })
    expect(h.client.updateSection).not.toHaveBeenCalled()
  })

  it('a person who sees the track without being in its unit is 403', async () => {
    h.client.get.mockResolvedValueOnce(boundToA)
    const res = await patch(carol, { sectionId: SECTION, body: 'x' })
    expect(res.status).toBe(403)
    expect(h.client.updateSection).not.toHaveBeenCalled()
  })

  it('a secret-looking text is the leaf 422 with its reason', async () => {
    h.client.get.mockResolvedValueOnce(boundToA)
    h.client.listSections.mockResolvedValueOnce([{ id: SECTION, sourceKind: 'guided' }])
    h.client.updateSection.mockRejectedValueOnce(new HandoverServiceError(422, 'looks_like_secret', { reason: 'password_label', field: 'body' }))
    const res = await patch(alice, { sectionId: SECTION, body: 'Passwort: hunter2hunter2' })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'looks_like_secret', reason: 'password_label', field: 'body' })
  })

  it('a body without a section id is 422 invalid_input', async () => {
    for (const body of [{ body: 'x' }, { sectionId: '', body: 'x' }, { sectionId: 5 }, 'text']) {
      const res = await patch(alice, body)
      expect(res.status, JSON.stringify(body)).toBe(422)
      expect(await res.json()).toEqual({ error: 'invalid_input', field: 'sectionId' })
    }
    expect(h.client.updateSection).not.toHaveBeenCalled()
  })
})

describe('POST sections', () => {
  it('a member of the bound unit adds a section, 201; the leaf limit of 30 is its 422 section_limit', async () => {
    h.client.get.mockResolvedValue(boundToA)
    h.client.createSection.mockResolvedValueOnce({ id: SECTION })
    const ok = await post(alice, { sourceKind: 'free', sectionType: 'custom', title: 'Notizen' })
    expect(ok.status).toBe(201)
    h.client.createSection.mockRejectedValueOnce(new HandoverServiceError(422, 'section_limit', { max: 30 }))
    const full = await post(alice, { sourceKind: 'free', sectionType: 'custom', title: 'Noch eine' })
    expect(full.status).toBe(422)
    expect(await full.json()).toEqual({ error: 'section_limit', max: 30 })
  })
})
