// modules/handover/test/visibility.integration.test.ts
//
// Review focus 4: a member of another unit, a stranger and anyone guessing a track id get 404 not_found, the
// SAME body a random uuid and a malformed id get, on every track route, reads and writes. 403 and data are
// never answered for a track the caller cannot see. The rule is enforced in the leaf query: admin, or a
// binding in one of the caller's units (a role binding by the unit it resolved to), or a signatory of an event
// of the track, or an unbound track the caller created; an archived track only for admin.
//
// The events and signatories are inserted by raw SQL (the event routes are not part of this suite).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ADMIN_SCOPE, ID, startTracksLeaf, type Answer, type Scope, type TracksLeaf } from './support/tracks-leaf.ts'

let leaf: TracksLeaf
let trackA: string
let trackSibling: string
let trackB: string
let trackRoleBound: string
let sectionA: string

const NOT_FOUND = { success: false, error: 'not_found' }

const memberA: Scope = { actor: ID.ALICE, units: [ID.UNIT_A] }
const memberB: Scope = { actor: ID.BOB, units: [ID.UNIT_B] }
const stranger: Scope = { actor: ID.STRANGER, units: [] }
const signatory: Scope = { actor: ID.CAROL, units: [] }

async function listIds(scope: Scope): Promise<string[]> {
  const r = await leaf.call('GET', '/tracks', { as: scope })
  expect(r.status).toBe(200)
  return (r.body.data as { id: string }[]).map((t) => t.id)
}

beforeAll(async () => {
  leaf = await startTracksLeaf()
  const mk = async (name: string, bindings: unknown[]): Promise<string> => {
    const r = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: name.toLowerCase().replace(/\W+/g, '-'), name, bindings } })
    expect(r.status).toBe(201)
    return r.body.data.id as string
  }
  trackA = await mk('Vorstand', [{ kind: 'org_unit', orgUnitId: ID.UNIT_A }])
  trackSibling = await mk('Vorstand Stellvertretung', [{ kind: 'org_unit', orgUnitId: ID.UNIT_A }])
  trackB = await mk('Fachschaft', [{ kind: 'org_unit', orgUnitId: ID.UNIT_B }])
  trackRoleBound = await mk('Kasse', [{ kind: 'role', roleId: ID.ROLE_1, resolvedOrgUnitId: ID.UNIT_C }])
  const s = await leaf.call('POST', `/tracks/${trackA}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'guided', sectionType: 'contacts', title: 'Kontakte', body: 'Frau Muster' } })
  sectionA = s.body.data.id as string
  // an open event on track A with Carol as a designated signatory, who is in no unit
  const [e] = await leaf.raw<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${trackA}, ${ID.ALICE}) RETURNING id`
  await leaf.raw`INSERT INTO handover_event_signatory (event_id, party_kind, user_id, display_name) VALUES (${e!.id}, 'witness', ${ID.CAROL}, 'Carol Example')`
}, 60_000)

afterAll(async () => {
  await leaf?.close()
}, 60_000)

describe('a member of unit B, a stranger and an id-guesser see nothing of unit A\'s track', () => {
  it('GET /tracks/:id is the one 404 not_found body for a hidden id, a random uuid and a malformed id, and a unit-A member still gets 200', async () => {
    const control = await leaf.call('GET', `/tracks/${trackA}`, { as: memberA })
    expect(control.status).toBe(200)
    expect(control.body.data.id).toBe(trackA)

    const random = await leaf.call('GET', `/tracks/${ID.RANDOM}`, { as: memberB })
    const malformed = await leaf.call('GET', '/tracks/not-a-uuid', { as: memberB })
    expect(random).toEqual({ status: 404, body: NOT_FOUND })
    expect(malformed).toEqual({ status: 404, body: NOT_FOUND })
    for (const who of [memberB, stranger, { actor: ID.BOB, units: [ID.UNIT_B, ID.UNIT_C] }]) {
      const hidden = await leaf.call('GET', `/tracks/${trackA}`, { as: who })
      expect(hidden).toEqual({ status: 404, body: NOT_FOUND })
    }
  })

  it('the list holds what the caller may see and nothing else', async () => {
    const a = await listIds(memberA)
    expect(a).toEqual(expect.arrayContaining([trackA, trackSibling]))
    expect(a).not.toContain(trackB)
    expect(a).not.toContain(trackRoleBound)
    const b = await listIds(memberB)
    expect(b).toContain(trackB)
    expect(b).not.toContain(trackA)
    expect(b).not.toContain(trackSibling)
    expect(await listIds(stranger)).toEqual([])
    const admin = await listIds(ADMIN_SCOPE)
    expect(admin).toEqual(expect.arrayContaining([trackA, trackSibling, trackB, trackRoleBound]))
  })

  it('a role binding is visible through the unit it resolved to', async () => {
    expect(await listIds({ actor: ID.BOB, units: [ID.UNIT_C] })).toContain(trackRoleBound)
    expect((await leaf.call('GET', `/tracks/${trackRoleBound}`, { as: { actor: ID.BOB, units: [ID.UNIT_C] } })).status).toBe(200)
    expect((await leaf.call('GET', `/tracks/${trackRoleBound}`, { as: memberB })).status).toBe(404)
  })

  it('every other track route answers the same 404 before it answers anything about the track', async () => {
    const dupBindings = { bindings: [{ kind: 'org_unit', orgUnitId: ID.UNIT_C }, { kind: 'org_unit', orgUnitId: ID.UNIT_C }] }
    const secretSection = { sourceKind: 'free', sectionType: 'custom', title: 'x', body: 'Passwort: hunter2hunter2' }
    const calls: Array<[string, string, unknown]> = [
      ['PATCH', `/tracks/${trackA}`, { name: 'Gekapert' }],
      ['POST', `/tracks/${trackA}/archive`, undefined],
      ['PUT', `/tracks/${trackA}/bindings`, dupBindings],
      ['PUT', `/tracks/${trackA}/modules`, { modules: ['board'] }],
      ['GET', `/tracks/${trackA}/sections`, undefined],
      ['POST', `/tracks/${trackA}/sections`, secretSection],
      ['PATCH', `/sections/${sectionA}`, { trackId: trackA, body: 'Passwort: hunter2hunter2' }],
    ]
    for (const who of [memberB, stranger]) {
      for (const [method, path, body] of calls) {
        const r = await leaf.call(method, path, { as: who, body })
        expect(r, `${method} ${path} as ${who.actor}`).toEqual({ status: 404, body: NOT_FOUND })
      }
    }
    // the same calls on a random uuid answer exactly that
    const random = await leaf.call('PUT', `/tracks/${ID.RANDOM}/bindings`, { as: memberB, body: dupBindings })
    expect(random).toEqual({ status: 404, body: NOT_FOUND })
    // and nothing changed
    const after = await leaf.call('GET', `/tracks/${trackA}`, { as: ADMIN_SCOPE })
    expect(after.body.data).toMatchObject({ name: 'Vorstand', archivedAt: null, modules: [] })
    expect(after.body.data.bindings).toHaveLength(1)
    const sections = await leaf.call('GET', `/tracks/${trackA}/sections`, { as: ADMIN_SCOPE })
    expect(sections.body.data).toEqual([expect.objectContaining({ id: sectionA, body: 'Frau Muster' })])
  })

  it('a section is reached only through its own track: the pair is checked, a track the caller sees does not open another track section', async () => {
    // Alice sees the sibling track (same unit A) but names the section of a track of unit B
    const sB = await leaf.call('POST', `/tracks/${trackB}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'free', sectionType: 'custom', title: 'Fremd', body: 'unveraendert' } })
    const sectionB = sB.body.data.id as string
    const crossed = await leaf.call('PATCH', `/sections/${sectionB}`, { as: memberA, body: { trackId: trackSibling, body: 'ueberschrieben' } })
    expect(crossed).toEqual({ status: 404, body: NOT_FOUND })
    const direct = await leaf.call('PATCH', `/sections/${sectionB}`, { as: memberA, body: { trackId: trackB, body: 'ueberschrieben' } })
    expect(direct).toEqual({ status: 404, body: NOT_FOUND })
    const [row] = await leaf.raw<{ body: string }[]>`SELECT body FROM handover_section WHERE id = ${sectionB}`
    expect(row!.body).toBe('unveraendert')
    // positive control: the member of unit A edits the section of track A
    const ok = await leaf.call('PATCH', `/sections/${sectionA}`, { as: memberA, body: { trackId: trackA, body: 'Frau Muster, Herr Beispiel' } })
    expect(ok.status).toBe(200)
    expect(ok.body.data).toMatchObject({ id: sectionA, trackId: trackA, body: 'Frau Muster, Herr Beispiel', updatedBy: ID.ALICE })
  })
})

describe('a signatory sees the track of their event and no sibling track', () => {
  it('reads the track, its sections and the list entry, but not the sibling or the other units', async () => {
    expect((await leaf.call('GET', `/tracks/${trackA}`, { as: signatory })).status).toBe(200)
    expect((await leaf.call('GET', `/tracks/${trackA}/sections`, { as: signatory })).status).toBe(200)
    expect(await listIds(signatory)).toEqual([trackA])
    expect(await leaf.call('GET', `/tracks/${trackSibling}`, { as: signatory })).toEqual({ status: 404, body: NOT_FOUND })
    expect(await leaf.call('GET', `/tracks/${trackB}`, { as: signatory })).toEqual({ status: 404, body: NOT_FOUND })
  })

  it('being a signatory is by user id: another actor with the same unit-less scope sees nothing', async () => {
    expect(await listIds({ actor: ID.STRANGER, units: [] })).toEqual([])
    expect(await leaf.call('GET', `/tracks/${trackA}`, { as: { actor: ID.STRANGER, units: [] } })).toEqual({ status: 404, body: NOT_FOUND })
  })
})

describe('an archived track', () => {
  it('is hidden from a member and from a signatory, and stays visible to admin', async () => {
    const t = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: 'altes-amt', name: 'Altes Amt', bindings: [{ kind: 'org_unit', orgUnitId: ID.UNIT_A }] } })
    const id = t.body.data.id as string
    const [e] = await leaf.raw<{ id: string }[]>`INSERT INTO handover_event (track_id, outgoing_user_id) VALUES (${id}, ${ID.ALICE}) RETURNING id`
    await leaf.raw`INSERT INTO handover_event_signatory (event_id, party_kind, user_id, display_name) VALUES (${e!.id}, 'witness', ${ID.CAROL}, 'Carol Example')`
    expect(await listIds(memberA)).toContain(id)
    expect(await listIds(signatory)).toContain(id)
    expect((await leaf.call('POST', `/tracks/${id}/archive`, { as: ADMIN_SCOPE })).status).toBe(200)
    for (const who of [memberA, signatory]) {
      expect(await listIds(who)).not.toContain(id)
      expect(await leaf.call('GET', `/tracks/${id}`, { as: who })).toEqual({ status: 404, body: NOT_FOUND })
    }
    expect(await listIds(ADMIN_SCOPE)).toContain(id)
    const admin: Answer = await leaf.call('GET', `/tracks/${id}`, { as: ADMIN_SCOPE })
    expect(admin.status).toBe(200)
    expect(admin.body.data.archivedAt).toEqual(expect.any(String))
  })
})

describe('the unit ids of an admin are ignored', () => {
  const many = Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)

  it('an admin with more than 200 unit ids is answered (the ids are not read), a member with that many is refused 400 invalid_units', async () => {
    const admin = await leaf.call('GET', '/tracks', { as: { actor: ID.ADMIN, units: many, admin: true } })
    expect(admin.status).toBe(200)
    expect((admin.body.data as unknown[]).length).toBeGreaterThan(0)
    const oddAdmin = await leaf.call('GET', '/tracks?units=not-a-uuid&admin=1', { as: undefined, headers: { 'x-actor-id': ID.ADMIN } })
    expect(oddAdmin.status).toBe(200)
    const member = await leaf.call('GET', '/tracks', { as: { actor: ID.ALICE, units: many } })
    expect(member.status).toBe(400)
    expect(member.body.error).toBe('invalid_units')
  })
})

describe('an unbound track', () => {
  it('belongs to its creator until it is bound, then to the unit', async () => {
    const mine = await leaf.call('POST', '/tracks', { as: { actor: ID.BOB, units: [ID.UNIT_B] }, body: { key: 'entwurf-bob', name: 'Entwurf Bob' } })
    const id = mine.body.data.id as string
    expect((await leaf.call('GET', `/tracks/${id}`, { as: { actor: ID.BOB, units: [ID.UNIT_B] } })).status).toBe(200)
    expect(await leaf.call('GET', `/tracks/${id}`, { as: { actor: ID.ALICE, units: [ID.UNIT_B] } })).toEqual({ status: 404, body: NOT_FOUND })
    await leaf.call('PUT', `/tracks/${id}/bindings`, { as: { actor: ID.BOB, units: [ID.UNIT_B] }, body: { bindings: [{ kind: 'org_unit', orgUnitId: ID.UNIT_A }] } })
    // bound to unit A now: the creator (unit B only) loses it, a member of unit A gains it
    expect(await leaf.call('GET', `/tracks/${id}`, { as: { actor: ID.BOB, units: [ID.UNIT_B] } })).toEqual({ status: 404, body: NOT_FOUND })
    expect((await leaf.call('GET', `/tracks/${id}`, { as: memberA })).status).toBe(200)
  })
})
