// @vitest-environment node
// The typed calls to the leaf's track routes: the right method, path and body, and the caller's scope in the
// query of EVERY call (the leaf's visibility rule reads it on every route).
import { describe, expect, it, vi } from 'vitest'
import { createTracksClient } from './tracks-client'

const ACTOR = 'user-alice-example-org'
const UNIT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const UNIT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const SECTION = '0192f0c4-0000-7000-8000-0000000000b2'
const MEMBER = { admin: false, unitIds: [UNIT_A, UNIT_B] }
const ADMIN = { admin: true, unitIds: [] }

function setup(answer: unknown = { id: TRACK }) {
  const fetchLeaf = vi.fn(async (_path: string, _init: { method?: string; body?: unknown }, _actor: string) => answer)
  return { fetchLeaf, client: createTracksClient(fetchLeaf as never) }
}

describe('tracks client', () => {
  it('lists with the scope of a member: units and admin=0', async () => {
    const { client, fetchLeaf } = setup([])
    await client.list(ACTOR, MEMBER)
    expect(fetchLeaf).toHaveBeenCalledWith(`/tracks?units=${UNIT_A},${UNIT_B}&admin=0`, { method: 'GET' }, ACTOR)
  })

  it('lists with the scope of an admin: no units, admin=1', async () => {
    const { client, fetchLeaf } = setup([])
    await client.list(ACTOR, ADMIN)
    expect(fetchLeaf).toHaveBeenCalledWith('/tracks?units=&admin=1', { method: 'GET' }, ACTOR)
  })

  it('an admin is sent without units even when the scope carries some (the leaf ignores them, and 200 are too many)', async () => {
    const { client, fetchLeaf } = setup([])
    await client.list(ACTOR, { admin: true, unitIds: [UNIT_A, UNIT_B] })
    expect(fetchLeaf).toHaveBeenCalledWith('/tracks?units=&admin=1', { method: 'GET' }, ACTOR)
  })

  it('every call carries the scope and the actor, and uses the leaf method and path', async () => {
    const { client, fetchLeaf } = setup()
    const binding = { kind: 'org_unit' as const, orgUnitId: UNIT_A }
    await client.get(ACTOR, MEMBER, TRACK)
    await client.create(ACTOR, ADMIN, { name: 'Vorstand' })
    await client.update(ACTOR, ADMIN, TRACK, { countersignRequired: true })
    await client.archive(ACTOR, ADMIN, TRACK)
    await client.setBindings(ACTOR, ADMIN, TRACK, [binding])
    await client.setModules(ACTOR, ADMIN, TRACK, ['board'])
    await client.listSections(ACTOR, MEMBER, TRACK)
    await client.createSection(ACTOR, MEMBER, TRACK, { sourceKind: 'free', sectionType: 'custom', title: 'Notizen' })
    await client.updateSection(ACTOR, MEMBER, TRACK, SECTION, { body: 'Ordner Finanzen' })
    const q = (s: { admin: boolean; unitIds: readonly string[] }) => `units=${s.unitIds.join(',')}&admin=${s.admin ? 1 : 0}`
    expect(fetchLeaf.mock.calls).toEqual([
      [`/tracks/${TRACK}?${q(MEMBER)}`, { method: 'GET' }, ACTOR],
      [`/tracks?${q(ADMIN)}`, { method: 'POST', body: { name: 'Vorstand' } }, ACTOR],
      [`/tracks/${TRACK}?${q(ADMIN)}`, { method: 'PATCH', body: { countersignRequired: true } }, ACTOR],
      [`/tracks/${TRACK}/archive?${q(ADMIN)}`, { method: 'POST' }, ACTOR],
      [`/tracks/${TRACK}/bindings?${q(ADMIN)}`, { method: 'PUT', body: { bindings: [binding] } }, ACTOR],
      [`/tracks/${TRACK}/modules?${q(ADMIN)}`, { method: 'PUT', body: { modules: ['board'] } }, ACTOR],
      [`/tracks/${TRACK}/sections?${q(MEMBER)}`, { method: 'GET' }, ACTOR],
      [`/tracks/${TRACK}/sections?${q(MEMBER)}`, { method: 'POST', body: { sourceKind: 'free', sectionType: 'custom', title: 'Notizen' } }, ACTOR],
      [`/sections/${SECTION}?${q(MEMBER)}`, { method: 'PATCH', body: { body: 'Ordner Finanzen', trackId: TRACK } }, ACTOR],
    ])
  })

  it('a section edit names its track, so the leaf can check the pair', async () => {
    const { client, fetchLeaf } = setup()
    await client.updateSection(ACTOR, MEMBER, TRACK, SECTION, { title: 'Neu' })
    const init = fetchLeaf.mock.calls[0]![1] as { body: Record<string, unknown> }
    expect(init.body).toEqual({ title: 'Neu', trackId: TRACK })
  })

  it('returns what the leaf answered', async () => {
    const view = { id: TRACK, name: 'Vorstand', bindings: [], modules: [] }
    const { client } = setup(view)
    expect(await client.get(ACTOR, MEMBER, TRACK)).toBe(view)
  })

  it('an id in a path is encoded, so it can never add a segment', async () => {
    const { client, fetchLeaf } = setup()
    await client.get(ACTOR, MEMBER, 'a/b?c')
    expect(fetchLeaf.mock.calls[0]![0]).toMatch(/^\/tracks\/a%2Fb%3Fc\?units=/)
  })
})
