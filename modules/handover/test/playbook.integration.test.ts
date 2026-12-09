// modules/handover/test/playbook.integration.test.ts
//
// The playbook of a track over HTTP on the real leaf: the secret guard on every free-text write (title and
// body of every section type, track name and description) with the length cap checked BEFORE it, the shape of
// a section (guided vocabulary, one free type, module sections carry a module id), the 30 sections per track
// limit (also under concurrent posts) and the editing rules of one section.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ADMIN_SCOPE, ID, startTracksLeaf, type TracksLeaf } from './support/tracks-leaf.ts'
import { GUIDED_SECTION_TYPES } from '../src/logic/section-types.ts'

let leaf: TracksLeaf
let seq = 0

beforeAll(async () => {
  leaf = await startTracksLeaf()
}, 60_000)

afterAll(async () => {
  await leaf?.close()
}, 60_000)

async function newTrack(extra: Record<string, unknown> = {}): Promise<string> {
  const r = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: `pb-${++seq}`, name: `Playbook ${seq}`, ...extra } })
  expect(r.status).toBe(201)
  return r.body.data.id as string
}

const guided = (over: Record<string, unknown> = {}) => ({ sourceKind: 'guided', sectionType: 'where_things_live', title: 'Wo liegt was', ...over })

describe('access_credentials refuses secrets, accepts locations', () => {
  it('a password in the body of ANY section type is 422 looks_like_secret with the reason, on create and on edit', async () => {
    const id = await newTrack()
    const types = [...GUIDED_SECTION_TYPES.map((t) => ({ sourceKind: 'guided', sectionType: t })), { sourceKind: 'free', sectionType: 'custom' }, { sourceKind: 'module', sectionType: 'open_cards', moduleId: 'board' }]
    for (const t of types) {
      const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: { ...t, title: 'T', body: 'Passwort: hunter2hunter2' } })
      expect(r.status, t.sectionType).toBe(422)
      expect(r.body).toMatchObject({ success: false, error: 'looks_like_secret', reason: 'password_label' })
    }
    const none = await leaf.call('GET', `/tracks/${id}/sections`, { as: ADMIN_SCOPE })
    expect(none.body.data).toEqual([])

    const ok = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ sectionType: 'contacts', body: 'Ordner Finanzen' }) })
    expect(ok.status).toBe(201)
    const edit = await leaf.call('PATCH', `/sections/${ok.body.data.id}`, { as: ADMIN_SCOPE, body: { trackId: id, body: 'Passwort: hunter2hunter2' } })
    expect(edit.status).toBe(422)
    expect(edit.body).toMatchObject({ error: 'looks_like_secret', reason: 'password_label' })
    const [row] = await leaf.raw<{ body: string }[]>`SELECT body FROM handover_section WHERE id = ${ok.body.data.id}`
    expect(row!.body).toBe('Ordner Finanzen')
  })

  it('a location is accepted: 200 on edit, 201 on create', async () => {
    const id = await newTrack()
    const created = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'guided', sectionType: 'access_credentials', title: 'Zugaenge', body: 'Ordner Finanzen, Aktenschrank 2' } })
    expect(created.status).toBe(201)
    expect(created.body.data).toMatchObject({ trackId: id, sectionType: 'access_credentials', sourceKind: 'guided', moduleId: null, body: 'Ordner Finanzen, Aktenschrank 2', required: false })
    const edited = await leaf.call('PATCH', `/sections/${created.body.data.id}`, { as: ADMIN_SCOPE, body: { trackId: id, body: 'Ordner Finanzen, Aktenschrank 2, Schluessel beim Hausmeister' } })
    expect(edited.status).toBe(200)
    expect(edited.body.data.body).toBe('Ordner Finanzen, Aktenschrank 2, Schluessel beim Hausmeister')
  })

  it('the title is guarded too, and so are the track name and description', async () => {
    const id = await newTrack()
    const t = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'Kennwort: Sommer2027x' }) })
    expect(t.status).toBe(422)
    expect(t.body).toMatchObject({ error: 'looks_like_secret', reason: 'password_label' })
    const name = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: 'geheim-name', name: 'Kasse PIN=48213' } })
    expect(name.status).toBe(422)
    expect(name.body).toMatchObject({ error: 'looks_like_secret', reason: 'password_label' })
    const desc = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: 'geheim-text', name: 'Kasse', description: 'Passwort: hunter2hunter2' } })
    expect(desc.status).toBe(422)
    const [{ n }] = await leaf.raw<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_track WHERE key IN ('geheim-name', 'geheim-text')`
    expect(n).toBe(0)
    const patchName = await leaf.call('PATCH', `/tracks/${id}`, { as: ADMIN_SCOPE, body: { name: 'pw: abcd1234' } })
    expect(patchName.status).toBe(422)
    const patchDesc = await leaf.call('PATCH', `/tracks/${id}`, { as: ADMIN_SCOPE, body: { description: 'Passwort: hunter2hunter2' } })
    expect(patchDesc.status).toBe(422)
    expect((await leaf.call('GET', `/tracks/${id}`, { as: ADMIN_SCOPE })).body.data.name).toBe(`Playbook ${seq}`)
  })

  it('a label in the title with its value in the body is one secret: the two fields are read together, on create and on edit', async () => {
    const id = await newTrack()
    const split = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ sectionType: 'access_credentials', title: 'WLAN-Passwort:', body: 'Sommer2027x' }) })
    expect(split.status).toBe(422)
    expect(split.body).toMatchObject({ error: 'looks_like_secret', reason: 'password_label' })
    // the same text in one field is refused too (the baseline), and a pointer in the body passes
    const same = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'Zugang', body: 'WLAN-Passwort: Sommer2027x' }) })
    expect(same.status).toBe(422)
    const pointer = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ sectionType: 'access_credentials', title: 'WLAN-Passwort:', body: 'siehe Tresor' }) })
    expect(pointer.status).toBe(201)
    // an edit: a body that completes the stored title is refused, and the section stays as it was
    const created = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'Router-Passwort:', body: null }) })
    expect(created.status).toBe(201)
    const edit = await leaf.call('PATCH', `/sections/${created.body.data.id}`, { as: ADMIN_SCOPE, body: { trackId: id, body: 'Sommer2027x' } })
    expect(edit.status).toBe(422)
    expect(edit.body).toMatchObject({ error: 'looks_like_secret' })
    const after = (await leaf.call('GET', `/tracks/${id}/sections`, { as: ADMIN_SCOPE })).body.data as { id: string; body: string | null }[]
    expect(after.find((x) => x.id === created.body.data.id)?.body).toBeNull()
    // a title edit that completes the stored body is refused as well
    const withBody = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'Ablage', body: 'Sommer2027x' }) })
    expect(withBody.status).toBe(201)
    const retitle = await leaf.call('PATCH', `/sections/${withBody.body.data.id}`, { as: ADMIN_SCOPE, body: { trackId: id, title: 'Passwort:' } })
    expect(retitle.status).toBe(422)
  })

  it('a pointer is not a secret: a password label followed by where it is kept passes', async () => {
    const id = await newTrack()
    const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ sectionType: 'access_credentials', body: 'Passwort: siehe Tresor' }) })
    expect(r.status).toBe(201)
  })
})

describe('length caps are checked BEFORE the secret guard', () => {
  it('an over-long text that also holds a secret answers too_long with the field and the cap, never looks_like_secret', async () => {
    const id = await newTrack()
    const secret = ' Passwort: hunter2hunter2'
    const cases: Array<{ run: () => Promise<{ status: number; body: Record<string, unknown> }>; field: string; max: number }> = [
      { field: 'name', max: 120, run: () => leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { name: 'n'.repeat(121) + secret } }) },
      { field: 'description', max: 2000, run: () => leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { name: 'ok', description: 'd'.repeat(2001) + secret } }) },
      { field: 'title', max: 200, run: () => leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 't'.repeat(201) + secret }) }) },
      { field: 'body', max: 20000, run: () => leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ body: 'b'.repeat(20001) + secret }) }) },
      { field: 'name', max: 120, run: () => leaf.call('PATCH', `/tracks/${id}`, { as: ADMIN_SCOPE, body: { name: 'n'.repeat(121) + secret } }) },
    ]
    for (const c of cases) {
      const r = await c.run()
      expect(r.status, c.field).toBe(422)
      expect(r.body).toMatchObject({ success: false, error: 'too_long', field: c.field, max: c.max })
    }
  })

  it('a text exactly at the cap is accepted', async () => {
    const id = await newTrack()
    const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 't'.repeat(200), body: 'Ordner '.repeat(2857).slice(0, 20000) }) })
    expect(r.status).toBe(201)
  })

  it('a body past the transport bound is 413 and the answer arrives', async () => {
    const id = await newTrack()
    const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ body: 'x'.repeat(2 << 20) }) })
    expect(r.status).toBe(413)
    expect(r.body.error).toBe('body_too_large')
  })
})

describe('the shape of a section', () => {
  it('refuses an unknown guided type, a free section that is not custom, and a module section without or with a bad module id', async () => {
    const id = await newTrack()
    const bad: Array<Record<string, unknown>> = [
      { sourceKind: 'guided', sectionType: 'wiki', title: 'x' },
      { sourceKind: 'guided', sectionType: 'custom', title: 'x' },
      { sourceKind: 'free', sectionType: 'contacts', title: 'x' },
      { sourceKind: 'free', sectionType: 'custom', moduleId: 'board', title: 'x' },
      { sourceKind: 'guided', sectionType: 'contacts', moduleId: 'board', title: 'x' },
      { sourceKind: 'module', sectionType: 'open_cards', title: 'x' },
      { sourceKind: 'module', sectionType: 'open_cards', moduleId: 'Bad Id', title: 'x' },
      { sourceKind: 'weird', sectionType: 'custom', title: 'x' },
    ]
    for (const body of bad) {
      const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body })
      expect(r.status, JSON.stringify(body)).toBe(422)
      expect(['invalid_section', 'invalid_input']).toContain(r.body.error)
    }
  })

  it('a module section type is a short identifier: no secret text, no long text, no free prose', async () => {
    const id = await newTrack()
    for (const sectionType of ['Passwort: hunter2hunter2', 'x'.repeat(500_000), 'Open Cards', 'open-cards', '', '1cards']) {
      const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'module', sectionType, moduleId: 'board', title: 'Karten' } })
      expect(r.status, sectionType.slice(0, 30)).toBe(422)
      expect(['invalid_section', 'invalid_input']).toContain(r.body.error)
    }
    const [{ n }] = await leaf.raw<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_section WHERE track_id = ${id}`
    expect(n).toBe(0)
  })

  it('refuses a missing or blank title, a non-string body and a body with a NUL', async () => {
    const id = await newTrack()
    for (const body of [guided({ title: '' }), guided({ title: '   ' }), { sourceKind: 'guided', sectionType: 'contacts' }, guided({ body: 5 }), guided({ required: 'yes' }), guided({ sortOrder: 1.5 }), guided({ extra: 1 })]) {
      const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body })
      expect(r.status, JSON.stringify(body)).toBe(422)
      expect(r.body.error).toBe('invalid_input')
    }
    const nul = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ body: 'a\u0000b' }) })
    expect(nul.status).toBe(422)
    expect(nul.body).toMatchObject({ error: 'invalid_input', field: 'body' })
    const nulTitle = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'a\u0000b' }) })
    expect(nulTitle.status).toBe(422)
    const nulName = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { name: 'a\u0000b' } })
    expect(nulName.status).toBe(422)
  })

  it('a module section stores its module id; a guided one never does', async () => {
    const id = await newTrack()
    const m = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'module', sectionType: 'open_cards', moduleId: 'board', title: 'Offene Karten', required: true } })
    expect(m.status).toBe(201)
    expect(m.body.data).toMatchObject({ sourceKind: 'module', moduleId: 'board', required: true, body: null })
    const g = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided() })
    expect(g.body.data.moduleId).toBeNull()
  })

  it('lists in order: new sections go last, an explicit sortOrder moves one', async () => {
    const id = await newTrack()
    const a = (await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'A' }) })).body.data
    const b = (await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'B', sectionType: 'contacts' }) })).body.data
    expect(b.sortOrder).toBeGreaterThan(a.sortOrder)
    await leaf.call('PATCH', `/sections/${b.id}`, { as: ADMIN_SCOPE, body: { trackId: id, sortOrder: a.sortOrder - 1 } })
    const list = (await leaf.call('GET', `/tracks/${id}/sections`, { as: ADMIN_SCOPE })).body.data as { title: string }[]
    expect(list.map((s) => s.title)).toEqual(['B', 'A'])
  })
})

describe('a title and a body are read together, but a location is not a secret', () => {
  const post = (id: string, title: string, body: string) => leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title, body }) })

  it('a title that ends in a label with a location in the body is accepted', async () => {
    const id = await newTrack()
    for (const [title, body] of [
      ['WLAN-Passwort:', 'Tresor im Keller'],
      ['Passwort:', 'Ordner Finanzen, Aktenschrank 2'],
      ['Adminpasswort:', 'siehe Tresor'],
    ] as const) {
      const r = await post(id, title, body)
      expect(r.status, `${title} / ${body}`).toBe(201)
    }
  })

  it('a title that ends in a label with a value in the body is still 422 on the body, on create and on edit', async () => {
    const id = await newTrack()
    for (const value of ['hunter2hunter2', 'Sommer2027x', 'Tresor', 'k9#Pq!w2']) {
      const r = await post(id, 'Passwort:', value)
      expect(r.status, value).toBe(422)
      expect(r.body, value).toMatchObject({ error: 'looks_like_secret', field: 'body', reason: 'password_label' })
    }
    const ok = (await post(id, 'Zugang', 'Ordner Finanzen')).body.data
    const edit = await leaf.call('PATCH', `/sections/${ok.id}`, { as: ADMIN_SCOPE, body: { trackId: id, title: 'WLAN-Passwort:', body: 'Sommer2027x' } })
    expect(edit.status).toBe(422)
    expect(edit.body).toMatchObject({ error: 'looks_like_secret', field: 'body' })
    const place = await leaf.call('PATCH', `/sections/${ok.id}`, { as: ADMIN_SCOPE, body: { trackId: id, title: 'WLAN-Passwort:', body: 'Tresor im Keller' } })
    expect(place.status).toBe(200)
  })

  it('a track name and its description are read together too', async () => {
    const split = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: 'split-secret', name: 'WLAN-Passwort:', description: 'Sommer2027x' } })
    expect(split.status).toBe(422)
    expect(split.body).toMatchObject({ error: 'looks_like_secret', field: 'description', reason: 'password_label' })
    const place = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: 'split-place', name: 'WLAN-Passwort:', description: 'Tresor im Keller' } })
    expect(place.status).toBe(201)
    const edit = await leaf.call('PATCH', `/tracks/${place.body.data.id}`, { as: ADMIN_SCOPE, body: { description: 'Sommer2027x' } })
    expect(edit.status).toBe(422)
    expect(edit.body).toMatchObject({ error: 'looks_like_secret', field: 'description' })
  })
})

describe('invisible characters do not make a text', () => {
  it('a title or a name of zero-width characters only is blank (422 invalid_input), a description of them is no text', async () => {
    const id = await newTrack()
    for (const blank of ['\u200B', ' \u200B\u200D ', '\uFEFF', '\u2060\u200C']) {
      const s = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: blank }) })
      expect(s.status, JSON.stringify(blank)).toBe(422)
      expect(s.body).toMatchObject({ error: 'invalid_input', field: 'title' })
      const t = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { name: blank } })
      expect(t.status, JSON.stringify(blank)).toBe(422)
      expect(t.body).toMatchObject({ error: 'invalid_input', field: 'name' })
    }
    const ok = await leaf.call('POST', '/tracks', { as: ADMIN_SCOPE, body: { key: 'zw-desc', name: 'Mit Beschreibung', description: '\u200B' } })
    expect(ok.status).toBe(201)
    expect(ok.body.data.description).toBeNull()
  })
})

describe('sortOrder stays inside a small range', () => {
  const LIMIT = 1_000_000

  it('a value past the bound is 422 invalid_input on create and on edit, an int4 overflow included (never a 500)', async () => {
    const id = await newTrack()
    for (const sortOrder of [2147483648, 2147483647, LIMIT + 1, -LIMIT - 1, 1e12]) {
      const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ sortOrder }) })
      expect(r.status, `create ${sortOrder}`).toBe(422)
      expect(r.body).toMatchObject({ error: 'invalid_input', field: 'sortOrder' })
    }
    const ok = (await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided() })).body.data
    for (const sortOrder of [2147483648, 2147483647, LIMIT + 1]) {
      const r = await leaf.call('PATCH', `/sections/${ok.id}`, { as: ADMIN_SCOPE, body: { trackId: id, sortOrder } })
      expect(r.status, `edit ${sortOrder}`).toBe(422)
      expect(r.body).toMatchObject({ error: 'invalid_input', field: 'sortOrder' })
    }
  })

  it('the largest allowed value does not break the next plain add: the track keeps taking sections', async () => {
    const id = await newTrack()
    const top = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ sortOrder: LIMIT }) })
    expect(top.status).toBe(201)
    const next = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'Danach', sectionType: 'contacts' }) })
    expect(next.status).toBe(201)
    expect(next.body.data.sortOrder).toBeGreaterThan(LIMIT)
  })
})

describe('editing one section', () => {
  it('changes only what is sent, records who edited, and null clears the body', async () => {
    const id = await newTrack()
    const s = (await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided({ title: 'Alt', body: 'Ordner 1', required: true }) })).body.data
    const e1 = await leaf.call('PATCH', `/sections/${s.id}`, { as: { actor: ID.ALICE, units: [] , admin: true }, body: { trackId: id, title: 'Neu' } })
    expect(e1.body.data).toMatchObject({ title: 'Neu', body: 'Ordner 1', required: true, updatedBy: ID.ALICE })
    const e2 = await leaf.call('PATCH', `/sections/${s.id}`, { as: ADMIN_SCOPE, body: { trackId: id, body: null, required: false } })
    expect(e2.body.data).toMatchObject({ title: 'Neu', body: null, required: false })
  })

  it('the type, the source kind and the module id are not editable, and an edit names its track', async () => {
    const id = await newTrack()
    const s = (await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: guided() })).body.data
    for (const body of [{ trackId: id, sectionType: 'contacts' }, { trackId: id, sourceKind: 'free' }, { trackId: id, moduleId: 'board' }, { title: 'ohne Track' }, { trackId: 'nope', title: 'x' }, { trackId: id, title: '' }]) {
      const r = await leaf.call('PATCH', `/sections/${s.id}`, { as: ADMIN_SCOPE, body })
      expect(r.status, JSON.stringify(body)).toBe(422)
      expect(r.body.error).toBe('invalid_input')
    }
    const other = await newTrack()
    const crossed = await leaf.call('PATCH', `/sections/${s.id}`, { as: ADMIN_SCOPE, body: { trackId: other, title: 'x' } })
    expect(crossed.status).toBe(404)
    expect(crossed.body).toEqual({ success: false, error: 'not_found' })
    expect((await leaf.call('PATCH', `/sections/${ID.RANDOM}`, { as: ADMIN_SCOPE, body: { trackId: id, title: 'x' } })).status).toBe(404)
    expect((await leaf.call('PATCH', '/sections/not-a-uuid', { as: ADMIN_SCOPE, body: { trackId: id, title: 'x' } })).status).toBe(404)
  })
})

describe('at most 30 sections per track', () => {
  it('the 31st is 422 section_limit, a second track has its own count, and deleting room is not needed to edit', async () => {
    const id = await newTrack()
    for (let i = 0; i < 30; i++) {
      const r = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'free', sectionType: 'custom', title: `Abschnitt ${i + 1}` } })
      expect(r.status, `section ${i + 1}`).toBe(201)
    }
    const over = await leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'free', sectionType: 'custom', title: 'Abschnitt 31' } })
    expect(over.status).toBe(422)
    expect(over.body).toMatchObject({ success: false, error: 'section_limit', max: 30 })
    const list = (await leaf.call('GET', `/tracks/${id}/sections`, { as: ADMIN_SCOPE })).body.data as { id: string }[]
    expect(list).toHaveLength(30)
    expect((await leaf.call('PATCH', `/sections/${list[0]!.id}`, { as: ADMIN_SCOPE, body: { trackId: id, title: 'noch editierbar' } })).status).toBe(200)
    const other = await newTrack()
    expect((await leaf.call('POST', `/tracks/${other}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'free', sectionType: 'custom', title: 'eins' } })).status).toBe(201)
  })

  it('35 posts at once leave exactly 30 sections: the count is taken under a lock on the track', async () => {
    const id = await newTrack()
    const results = await Promise.all(
      Array.from({ length: 35 }, (_, i) => leaf.call('POST', `/tracks/${id}/sections`, { as: ADMIN_SCOPE, body: { sourceKind: 'free', sectionType: 'custom', title: `Parallel ${i}` } })),
    )
    expect(results.filter((r) => r.status === 201)).toHaveLength(30)
    expect(results.filter((r) => r.status === 422 && r.body.error === 'section_limit')).toHaveLength(5)
    const [{ n }] = await leaf.raw<{ n: number }[]>`SELECT count(*)::int AS n FROM handover_section WHERE track_id = ${id}`
    expect(n).toBe(30)
  })
})
