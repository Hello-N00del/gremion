// modules/handover/test/tracks.integration.test.ts
//
// Tracks, bindings and the contribution selection, over HTTP on the real leaf and a real database in the
// state the lifecycle leaves it. A track binds to roles (a shared office: two roles, ONE playbook) or to org
// units; a duplicate binding is a 409 and leaves the old set intact.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ADMIN_SCOPE, ID, startTracksLeaf, type TracksLeaf } from './support/tracks-leaf.ts'

let leaf: TracksLeaf

beforeAll(async () => {
  leaf = await startTracksLeaf()
}, 60_000)

afterAll(async () => {
  await leaf?.close()
}, 60_000)

let seq = 0
const key = (): string => `t${++seq}-${Math.random().toString(36).slice(2, 8)}`

describe('tracks and bindings', () => {
  it('creates a track bound to two roles (shared office) with one playbook', async () => {
    const created = await leaf.call('POST', '/tracks', {
      as: ADMIN_SCOPE,
      body: {
        key: key(),
        name: 'Kassenwart',
        description: 'Zwei Rollen, ein Amt',
        countersignRequired: true,
        proposalWindowDays: 90,
        bindings: [
          { kind: 'role', roleId: ID.ROLE_1, resolvedOrgUnitId: ID.UNIT_A },
          { kind: 'role', roleId: ID.ROLE_2, resolvedOrgUnitId: ID.UNIT_A },
        ],
        modules: ['board', 'calendar'],
      },
    })
    expect(created.status).toBe(201)
    const trackId = created.body.data.id as string
    expect(created.body.data).toMatchObject({ name: 'Kassenwart', description: 'Zwei Rollen, ein Amt', countersignRequired: true, proposalWindowDays: 90, createdBy: ID.ADMIN, archivedAt: null })

    // stored with the kernel uuids and the unit the roles resolved to
    const rows = await leaf.raw<{ bind_kind: string; role_id: string | null; org_unit_id: string | null; resolved_org_unit_id: string | null }[]>`
      SELECT bind_kind, role_id, org_unit_id, resolved_org_unit_id FROM handover_track_binding WHERE track_id = ${trackId} ORDER BY role_id`
    expect(rows).toEqual([
      { bind_kind: 'role', role_id: ID.ROLE_1, org_unit_id: null, resolved_org_unit_id: ID.UNIT_A },
      { bind_kind: 'role', role_id: ID.ROLE_2, org_unit_id: null, resolved_org_unit_id: ID.UNIT_A },
    ])

    // one playbook for both roles: a section is written once and read once
    const section = await leaf.call('POST', `/tracks/${trackId}/sections`, {
      as: ADMIN_SCOPE,
      body: { sourceKind: 'guided', sectionType: 'contacts', title: 'Ansprechpersonen', body: 'Bank: Frau Muster' },
    })
    expect(section.status).toBe(201)
    const sections = await leaf.call('GET', `/tracks/${trackId}/sections`, { as: ADMIN_SCOPE })
    expect(sections.body.data).toHaveLength(1)

    const read = await leaf.call('GET', `/tracks/${trackId}`, { as: ADMIN_SCOPE })
    expect(read.status).toBe(200)
    expect(read.body.data.bindings).toHaveLength(2)
    expect(read.body.data.bindings.map((b: { roleId: string }) => b.roleId).sort()).toEqual([ID.ROLE_1, ID.ROLE_2])
    expect(read.body.data.bindings[0]).toMatchObject({ kind: 'role', orgUnitId: null, resolvedOrgUnitId: ID.UNIT_A })
    expect(read.body.data.modules).toEqual(['board', 'calendar'])
  })

  it('a duplicate binding is 409 binding_exists, on create and on replace, and the old set stays', async () => {
    const dup = { kind: 'role', roleId: ID.ROLE_1, resolvedOrgUnitId: ID.UNIT_A }
    const onCreate = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: key(), name: 'Doppelt', bindings: [dup, dup] } })
    expect(onCreate.status).toBe(409)
    expect(onCreate.body).toMatchObject({ success: false, error: 'binding_exists' })
    // a failed create leaves no half-made track behind
    const [{ n }] = await leaf.raw<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_track WHERE name = 'Doppelt'`
    expect(n).toBe(0)

    const t = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: key(), name: 'Ein Amt', bindings: [{ kind: 'org_unit', orgUnitId: ID.UNIT_B }] } })
    const id = t.body.data.id as string
    const replace = await leaf.call('PUT', `/tracks/${id}/bindings`, { as: ADMIN_SCOPE, body: { bindings: [dup, dup] } })
    expect(replace.status).toBe(409)
    expect(replace.body.error).toBe('binding_exists')
    const after = await leaf.call('GET', `/tracks/${id}`, { as: ADMIN_SCOPE })
    expect(after.body.data.bindings).toEqual([expect.objectContaining({ kind: 'org_unit', orgUnitId: ID.UNIT_B, roleId: null })])
  })

  it('PUT bindings replaces the whole set, and an empty set unbinds', async () => {
    const t = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: key(), name: 'Wechsel', bindings: [{ kind: 'org_unit', orgUnitId: ID.UNIT_A }] } })
    const id = t.body.data.id as string
    const put = await leaf.call('PUT', `/tracks/${id}/bindings`, { as: ADMIN_SCOPE, body: { bindings: [{ kind: 'role', roleId: ID.ROLE_2, resolvedOrgUnitId: ID.UNIT_C }] } })
    expect(put.status).toBe(200)
    expect(put.body.data.bindings).toEqual([expect.objectContaining({ kind: 'role', roleId: ID.ROLE_2, resolvedOrgUnitId: ID.UNIT_C })])
    const cleared = await leaf.call('PUT', `/tracks/${id}/bindings`, { as: ADMIN_SCOPE, body: { bindings: [] } })
    expect(cleared.body.data.bindings).toEqual([])
  })

  it('a malformed binding is 422 invalid_input, never a database error', async () => {
    const t = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: key(), name: 'Form' } })
    const id = t.body.data.id as string
    for (const bindings of [
      [{ kind: 'role', roleId: 'not-a-uuid', resolvedOrgUnitId: ID.UNIT_A }],
      [{ kind: 'role', roleId: ID.ROLE_1 }],
      [{ kind: 'org_unit', orgUnitId: 'x' }],
      [{ kind: 'team', orgUnitId: ID.UNIT_A }],
      'nope',
    ]) {
      const r = await leaf.call('PUT', `/tracks/${id}/bindings`, { as: ADMIN_SCOPE, body: { bindings } })
      expect(r.status, JSON.stringify(bindings)).toBe(422)
      expect(r.body.error).toBe('invalid_input')
    }
    const many = Array.from({ length: 51 }, (_, i) => ({ kind: 'org_unit', orgUnitId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` }))
    expect((await leaf.call('PUT', `/tracks/${id}/bindings`, { as: ADMIN_SCOPE, body: { bindings: many } })).status).toBe(422)
  })

  it('a track with no binding is created, and listed for admin and its creator only', async () => {
    const created = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: key(), name: 'Ohne Bindung' } })
    expect(created.status).toBe(201)
    const id = created.body.data.id as string
    const ids = async (scope: Parameters<typeof leaf.call>[2]): Promise<string[]> => ((await leaf.call('GET', '/tracks', scope)).body.data as { id: string }[]).map((t) => t.id)
    expect(await ids({ as: ADMIN_SCOPE })).toContain(id)
    expect(await ids({ as: { actor: ID.ALICE, units: [ID.UNIT_A, ID.UNIT_B] } })).not.toContain(id)
    expect(await ids({ as: { actor: ID.STRANGER, units: [] } })).not.toContain(id)
    // the creator sees what they made until it is bound
    const own = await leaf.call('POST', '/tracks', { as: { actor: ID.ALICE, units: [ID.UNIT_A] }, body: { key: key(), name: 'Entwurf' } })
    expect(await ids({ as: { actor: ID.ALICE, units: [ID.UNIT_A] } })).toContain(own.body.data.id)
    expect(await ids({ as: { actor: ID.BOB, units: [ID.UNIT_A] } })).not.toContain(own.body.data.id)
  })

  it('derives a key from the name (umlauts spelled out) and answers 409 key_exists for a taken key', async () => {
    const a = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { name: 'Öffentlichkeitsarbeit Süd' } })
    expect(a.status).toBe(201)
    expect(a.body.data.key).toMatch(/^oeffentlichkeitsarbeit-sued/)
    const dup = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: a.body.data.key, name: 'Andere' } })
    expect(dup.status).toBe(409)
    expect(dup.body.error).toBe('key_exists')
    // the same name twice (an archived office, the next year) does not collide: the derived key is made unique
    const b = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { name: 'Öffentlichkeitsarbeit Süd' } })
    expect(b.status).toBe(201)
    expect(b.body.data.key).not.toBe(a.body.data.key)
  })

  it('PATCH changes the editable fields, null clears the description, and refuses nonsense with 422', async () => {
    const t = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: key(), name: 'Alt', description: 'text' } })
    const id = t.body.data.id as string
    const patched = await leaf.call('PATCH', `/tracks/${id}`, { as: ADMIN_SCOPE, body: { name: 'Neu', description: null, countersignRequired: true, proposalWindowDays: 30 } })
    expect(patched.status).toBe(200)
    expect(patched.body.data).toMatchObject({ name: 'Neu', description: null, countersignRequired: true, proposalWindowDays: 30 })
    for (const body of [{ name: '' }, { name: '   ' }, { proposalWindowDays: 0 }, { proposalWindowDays: 366 }, { proposalWindowDays: 1.5 }, { countersignRequired: 'yes' }, { key: 'x' }]) {
      const r = await leaf.call('PATCH', `/tracks/${id}`, { as: ADMIN_SCOPE, body })
      expect(r.status, JSON.stringify(body)).toBe(422)
      expect(r.body.error).toBe('invalid_input')
    }
    expect((await leaf.call('GET', `/tracks/${id}`, { as: ADMIN_SCOPE })).body.data.name).toBe('Neu')
  })

  it('create refuses a missing or blank name with 422 invalid_input', async () => {
    for (const body of [{}, { name: '' }, { name: '  ' }, { name: 5 }, { key: 'Bad Key', name: 'x' }]) {
      const r = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body })
      expect(r.status, JSON.stringify(body)).toBe(422)
      expect(r.body.error).toBe('invalid_input')
    }
  })

  it('PUT modules replaces the selection, drops duplicates and refuses a malformed id', async () => {
    const t = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: key(), name: 'Module' } })
    const id = t.body.data.id as string
    const put = await leaf.call('PUT', `/tracks/${id}/modules`, { as: ADMIN_SCOPE, body: { modules: ['files', 'board', 'files'] } })
    expect(put.status).toBe(200)
    expect(put.body.data.modules).toEqual(['board', 'files'])
    expect((await leaf.call('PUT', `/tracks/${id}/modules`, { as: ADMIN_SCOPE, body: { modules: [] } })).body.data.modules).toEqual([])
    for (const modules of [['Board'], ['a b'], [''], [5], 'board']) {
      const r = await leaf.call('PUT', `/tracks/${id}/modules`, { as: ADMIN_SCOPE, body: { modules } })
      expect(r.status, JSON.stringify(modules)).toBe(422)
    }
  })

  it('archive hides the track from members, keeps it for admin, and an archived track takes no more edits', async () => {
    const t = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: key(), name: 'Auslaufend', bindings: [{ kind: 'org_unit', orgUnitId: ID.UNIT_A }] } })
    const id = t.body.data.id as string
    const member = { actor: ID.ALICE, units: [ID.UNIT_A] }
    expect((await leaf.call('GET', `/tracks/${id}`, { as: member })).status).toBe(200)
    const arch = await leaf.call('POST', `/tracks/${id}/archive`, { as: ADMIN_SCOPE })
    expect(arch.status).toBe(200)
    expect(arch.body.data.archivedAt).toEqual(expect.any(String))
    const again = await leaf.call('POST', `/tracks/${id}/archive`, { as: ADMIN_SCOPE })
    expect(again.body.data.archivedAt).toBe(arch.body.data.archivedAt)
    expect((await leaf.call('GET', `/tracks/${id}`, { as: member })).status).toBe(404)
    expect((await leaf.call('GET', `/tracks/${id}`, { as: ADMIN_SCOPE })).status).toBe(200)
    for (const [m, p, body] of [
      ['PATCH', `/tracks/${id}`, { name: 'x' }],
      ['PUT', `/tracks/${id}/bindings`, { bindings: [] }],
      ['PUT', `/tracks/${id}/modules`, { modules: [] }],
      ['POST', `/tracks/${id}/sections`, { sourceKind: 'free', sectionType: 'custom', title: 'x' }],
    ] as const) {
      const r = await leaf.call(m, p, { as: ADMIN_SCOPE, body })
      expect(r.status, `${m} ${p}`).toBe(409)
      expect(r.body.error).toBe('track_archived')
    }
  })

  it('every track route needs the actor id: a call without x-actor-id is 400 actor_required', async () => {
    const r = await leaf.call('GET', '/tracks?units=&admin=1')
    expect(r.status).toBe(400)
    expect(r.body.error).toBe('actor_required')
  })

  it('a bad units list is 400 invalid_units, not a database error', async () => {
    const r = await leaf.call('GET', '/tracks?units=not-a-uuid&admin=0', { headers: { 'x-actor-id': ID.ALICE } })
    expect(r.status).toBe(400)
    expect(r.body.error).toBe('invalid_units')
  })
})
