// modules/handover/test/erase-person-names.integration.test.ts
//
// What the erasure may take BY NAME. A redaction of a sealed value cannot be undone, so three limits are proven
// here on a real database, next to the id rules of erase-person.integration.test.ts:
//   a) the caller may add names the leaf cannot know (the name the kernel still holds), capped in length and count;
//   b) in a sealed snapshot a name is matched only on paths that can hold text about a person, never on a code, an
//      enum, a key, an id or a timestamp that happens to read like a name;
//   c) the bare-s genitive does not take a different person ('Jan Peters' next to the known name 'Jan Peter').
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { verifySnapshot } from '../src/logic/snapshot.ts'
import { createEvent, expectRefusal, getEvent, seedTrack, signFloor, startLeaf, storedSnapshot, toHandoff, uid, type EventLeaf } from './support/event-leaf.ts'

let l: EventLeaf

beforeAll(async () => {
  l = await startLeaf()
}, 90_000)

afterAll(async () => {
  await l?.stop()
}, 60_000)

interface Sealed {
  eventId: string
  snapshotId: string
  me: string
  other: string
}

/** A frozen event with the person as outgoing; `note` is a gap note written before the freeze. */
async function sealed(opts: { me?: string; name: string; other?: string; otherName?: string; note?: string; sectionType?: string; trackId?: string }): Promise<Sealed> {
  const me = opts.me ?? uid()
  const other = opts.other ?? uid()
  const track = opts.trackId ? { trackId: opts.trackId } : await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'Frau Muster, Raum 12', required: true, type: opts.sectionType ?? 'contacts' }] })
  const created = await createEvent(l, { trackId: track.trackId, outgoing: me, outgoingName: opts.name, incoming: other, incomingName: opts.otherName ?? 'Bob Gegenueber' })
  if (opts.note !== undefined) {
    const gap = await l.call('POST', `/events/${created.id}/gaps`, { code: 'later', note: opts.note }, me)
    if (gap.status !== 201) throw new Error(`gap failed: ${gap.status}`)
  }
  await toHandoff(l, created.id)
  await signFloor(l, created.id)
  const frozen = await l.call('POST', `/events/${created.id}/freeze`, {})
  expect(frozen.status).toBe(200)
  return { eventId: created.id, snapshotId: frozen.body.data.snapshotId, me, other }
}

async function valueAt(snapshotId: string, path: string): Promise<string | null | undefined> {
  const { values } = await storedSnapshot(l, snapshotId)
  return values.find((v) => v.path === path)?.value
}

async function pathOf(snapshotId: string, value: string): Promise<string> {
  const { values } = await storedSnapshot(l, snapshotId)
  const hit = values.find((v) => v.value === value)
  if (!hit) throw new Error(`no sealed value ${JSON.stringify(value)}`)
  return hit.path
}

describe('a) names the caller adds', () => {
  it('a name the leaf does not know is taken from living texts and sealed values when the caller sends it', async () => {
    const note = 'Rueckfrage an Annchen Beispiel offen'
    // without the extra name the text is not recognised: the leaf only knows the display name 'Anna Beispiel'
    const control = await sealed({ name: 'Anna Beispiel', note })
    const controlPath = await pathOf(control.snapshotId, note)
    expect((await l.call('POST', `/people/${control.me}/erase`, {}, 'actor-dpo')).status).toBe(200)
    expect(await valueAt(control.snapshotId, controlPath)).toBe(note)
    expect((await getEvent(l, control.eventId)).gaps[0].note).toBe(note)

    // with the name the kernel still held it is taken, in the living text and in the sealed value
    const s = await sealed({ name: 'Anna Beispiel', note })
    const notePath = await pathOf(s.snapshotId, note)
    const r = await l.call('POST', `/people/${s.me}/erase`, { names: ['Annchen Beispiel'] }, 'actor-dpo')
    expect(r.status).toBe(200)
    expect(await valueAt(s.snapshotId, notePath)).toBeNull()
    expect((await getEvent(l, s.eventId)).gaps[0].note).toBe('Rueckfrage an [erased] offen')
    const { snap, values, redactions } = await storedSnapshot(l, s.snapshotId)
    expect(verifySnapshot(snap.payload, values, redactions.map((x) => x.path), snap.content_hash).ok).toBe(true)
  })

  it('refuses a names list that is not a list of texts, too long, or too many, and erases nothing then', async () => {
    const s = await sealed({ name: 'Clara Beispiel' })
    expect((await l.call('POST', `/people/${s.me}/erase`, { names: 'Clara' }, 'actor-dpo')).status).toBe(400)
    expect((await l.call('POST', `/people/${s.me}/erase`, { names: [3] }, 'actor-dpo')).status).toBe(400)
    expectRefusal(await l.call('POST', `/people/${s.me}/erase`, { names: ['x'.repeat(201)] }, 'actor-dpo'), 422, 'text_too_long')
    expectRefusal(await l.call('POST', `/people/${s.me}/erase`, { names: Array.from({ length: 11 }, (_, i) => `Name Nummer${i}`) }, 'actor-dpo'), 422, 'too_many_names')
    expect((await getEvent(l, s.eventId)).outgoingUserId).toBe(s.me)
  })

  it('blank names and the erased marker are ignored, a null or missing list is the old call', async () => {
    const s = await sealed({ name: 'Dora Beispiel', note: 'Dora Beispiel wartet' })
    const r = await l.call('POST', `/people/${s.me}/erase`, { names: ['  ', '[erased]', ''] }, 'actor-dpo')
    expect(r.status).toBe(200)
    expect((await getEvent(l, s.eventId)).gaps[0].note).toBe('[erased] wartet')
    const s2 = await sealed({ name: 'Emma Beispiel' })
    expect((await l.call('POST', `/people/${s2.me}/erase`, { names: null }, 'actor-dpo')).status).toBe(200)
  })
})

describe('b) a sealed name is matched only where a person can be named', () => {
  it('a code, a key or an enum that equals the display name is not redacted, the name in a note is', async () => {
    // a person whose name reads like the section type of the playbook and like a gap code
    const s = await sealed({ name: 'contacts', note: 'bitte contacts anrufen' })
    const typePath = await pathOf(s.snapshotId, 'contacts')
    expect(typePath).toMatch(/^\/sections\/0\/sectionType$|^\/signatories\/\d+\/displayName$/)
    const { values } = await storedSnapshot(l, s.snapshotId)
    const sectionType = values.find((v) => v.path === '/sections/0/sectionType')!
    const gapCode = values.find((v) => v.path === '/gaps/0/code')!
    expect([sectionType.value, gapCode.value]).toEqual(['contacts', 'later'])

    const r = await l.call('POST', `/people/${s.me}/erase`, { names: ['later'] }, 'actor-dpo')
    expect(r.status).toBe(200)
    expect(await valueAt(s.snapshotId, '/sections/0/sectionType')).toBe('contacts')
    expect(await valueAt(s.snapshotId, '/gaps/0/code')).toBe('later')
    expect(await valueAt(s.snapshotId, '/sections/0/sourceKind')).toBe('guided')
    // the display name is decided by the id stored beside it; a one-word name is never taken out of a longer note
    expect(await valueAt(s.snapshotId, '/signatories/0/displayName')).toBeNull()
    expect(await valueAt(s.snapshotId, '/gaps/0/note')).toBe('bitte contacts anrufen')
    const read = await l.call('GET', `/snapshots/${s.snapshotId}`)
    expect(read.body.data.verification).toEqual({ ok: true, badPaths: [] })
    expect(read.body.data.document.sections[0].sectionType).toBe('contacts')
  })

  it('the records listing names the same paths the erase redacts', async () => {
    const s = await sealed({ name: 'contacts' })
    const rec = await l.call('GET', `/people/${s.me}/records`)
    const paths: string[] = rec.body.data.events.find((e: any) => e.eventId === s.eventId).paths
    expect(paths).not.toContain('/sections/0/sectionType')
    expect(paths).toContain('/event/outgoingUserId')
  })

  it('strings inside a stored contribution are checked by name, its ids and codes are not', async () => {
    const me = uid()
    const track = await seedTrack(l, { sections: [{ title: 'Kontakte', body: 'x', required: true }] })
    const created = await createEvent(l, { trackId: track.trackId, outgoing: me, outgoingName: 'Frieda Beispiel', incoming: uid(), incomingName: 'Bob Gegenueber' })
    const put = await l.call(
      'PUT',
      `/events/${created.id}/contributions/board`,
      { status: 'ok', sections: [{ sectionType: 'open_cards', payload: { items: [{ id: 'card-1', title: 'Belege von Frieda Beispiel', detail: null, dueDate: '2027-01-31', assignee: me }], totalCount: 1, truncated: false, link: null } }] },
      'actor-admin',
    )
    expect(put.status).toBe(200)
    await toHandoff(l, created.id)
    await signFloor(l, created.id)
    const frozen = await l.call('POST', `/events/${created.id}/freeze`, {})
    expect(frozen.status).toBe(200)
    const r = await l.call('POST', `/people/${me}/erase`, {}, 'actor-dpo')
    expect(r.status).toBe(200)
    const sid = frozen.body.data.snapshotId as string
    expect(await valueAt(sid, '/contributions/0/payload/items/0/title')).toBeNull()
    expect(await valueAt(sid, '/contributions/0/payload/items/0/assignee')).toBeNull()
    expect(await valueAt(sid, '/contributions/0/payload/items/0/id')).toBe('card-1')
    expect(await valueAt(sid, '/contributions/0/moduleId')).toBe('board')
    expect(await valueAt(sid, '/contributions/0/sectionType')).toBe('open_cards')
  })
})

describe('c) the bare s does not take a different person', () => {
  it('Jan Peters stays when he is the known name of another signatory, Jan Peter goes', async () => {
    const peter = await sealed({ name: 'Jan Peter', note: 'Jan Peters Ordner und Jan Peter ruft an' })
    // the other person of the same install: known as 'Jan Peters', with a note of his own
    const peters = await sealed({ name: 'Jan Peters', note: 'Ordner von Jan Peters' })

    const r = await l.call('POST', `/people/${peter.me}/erase`, {}, 'actor-dpo')
    expect(r.status).toBe(200)

    expect((await getEvent(l, peter.eventId)).gaps[0].note).toBe('Jan Peters Ordner und [erased] ruft an')
    expect((await getEvent(l, peters.eventId)).gaps[0].note).toBe('Ordner von Jan Peters')
    expect(await valueAt(peters.snapshotId, '/gaps/0/note')).toBe('Ordner von Jan Peters')
    expect(await valueAt(peters.snapshotId, '/signatories/0/displayName')).toBe('Jan Peters')
    // the sealed note of the erased person's own event names him too (Jan Peter), so that value is redacted whole
    expect(await valueAt(peter.snapshotId, '/gaps/0/note')).toBeNull()
  })

  it('a text that as a whole is the name plus s is left alone, with nobody else of that name around', async () => {
    const s = await sealed({ name: 'Greta Hoffmann', note: 'Greta Hoffmanns' })
    const r = await l.call('POST', `/people/${s.me}/erase`, {}, 'actor-dpo')
    expect(r.status).toBe(200)
    expect((await getEvent(l, s.eventId)).gaps[0].note).toBe('Greta Hoffmanns')
    expect(await valueAt(s.snapshotId, '/gaps/0/note')).toBe('Greta Hoffmanns')
    // the display name itself is decided by the id stored beside it
    expect(await valueAt(s.snapshotId, '/signatories/0/displayName')).toBeNull()
  })
})
