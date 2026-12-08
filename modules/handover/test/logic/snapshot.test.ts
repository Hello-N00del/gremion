import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import {
  buildSnapshot,
  commitField,
  computeContentHash,
  verifySnapshot,
  type SnapshotValue,
  type StoredSnapshotValue,
} from '../../src/logic/snapshot.js'
import { canonicalJsonString } from '../../src/logic/event-state.js'

const DOC = {
  track: { key: 'kasse', name: 'Kassenwart' },
  outgoing: { name: 'Alice Example', mail: 'alice@example.org' },
  sections: [
    { title: 'Kontakte', body: 'Bob Example, bob@example.org' },
    { title: 'Ablage', body: 'Aktenschrank 2, Buero Finanzen' },
  ],
  contributions: [{ moduleId: 'board', totalCount: 3, truncated: false, items: [{ title: 'Offene Karte' }] }],
  note: null as string | null,
}

describe('commitField', () => {
  it('is sha-256 hex over salt, a NUL byte and the value', () => {
    const expected = createHash('sha256').update('abc\u0000hello').digest('hex')
    expect(commitField('hello', 'abc')).toBe(expected)
    expect(commitField('hello', 'abc')).toMatch(/^[0-9a-f]{64}$/)
  })
  it('depends on both salt and value', () => {
    expect(commitField('a', 's1')).not.toBe(commitField('a', 's2'))
    expect(commitField('a', 's1')).not.toBe(commitField('b', 's1'))
  })
  it('the NUL separator keeps salt and value from sliding into each other', () => {
    expect(commitField('bc', 'a')).not.toBe(commitField('c', 'ab'))
  })
})

describe('buildSnapshot', () => {
  it('commits every string leaf and keeps no plain string in the payload', () => {
    const { payload, values } = buildSnapshot(DOC)
    const text = JSON.stringify(payload)
    for (const v of values) expect(text).not.toContain(v.value)
    // 2 track + 2 outgoing + 4 sections + 1 moduleId + 1 title = 10 string leaves
    expect(values).toHaveLength(10)
    expect(new Set(values.map((v) => v.path)).size).toBe(10)
    for (const v of values) expect(v.salt).toMatch(/^[0-9a-f]{32}$/)
    // numbers, booleans and null stay in the structure
    const p = payload as { contributions: Array<{ totalCount: number; truncated: boolean }>; note: unknown }
    expect(p.contributions[0].totalCount).toBe(3)
    expect(p.contributions[0].truncated).toBe(false)
    expect(p.note).toBeNull()
  })

  it('uses RFC 6901 style paths with escaping', () => {
    const { values } = buildSnapshot({ 'a/b': { 'c~d': 'x' }, list: ['y'] })
    expect(values.map((v) => v.path).sort()).toEqual(['/a~1b/c~0d', '/list/0'])
  })

  it('each value commits to its own salt', () => {
    const { payload, values } = buildSnapshot(DOC)
    const leaves = new Map<string, string>()
    const walk = (n: unknown, p: string): void => {
      if (n && typeof n === 'object' && !Array.isArray(n)) {
        const o = n as Record<string, unknown>
        if (Object.keys(o).length === 1 && typeof o.h === 'string') leaves.set(p, o.h)
        else for (const [k, c] of Object.entries(o)) walk(c, `${p}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`)
      } else if (Array.isArray(n)) n.forEach((c, i) => walk(c, `${p}/${i}`))
    }
    walk(payload, '')
    for (const v of values) expect(leaves.get(v.path)).toBe(commitField(v.value, v.salt))
  })

  it('content_hash is sha-256 of the canonical structure with all commitments', () => {
    const { payload, contentHash } = buildSnapshot(DOC)
    expect(contentHash).toBe(createHash('sha256').update(canonicalJsonString(payload)).digest('hex'))
    expect(contentHash).toBe(computeContentHash(payload))
  })

  it('building twice gives different salts, different hashes, and each verifies', () => {
    const a = buildSnapshot(DOC)
    const b = buildSnapshot(DOC)
    expect(a.values.map((v) => v.salt)).not.toEqual(b.values.map((v) => v.salt))
    expect(a.contentHash).not.toBe(b.contentHash)
    expect(verifySnapshot(a.payload, a.values, [])).toEqual({ ok: true, badPaths: [] })
    expect(verifySnapshot(b.payload, b.values, [])).toEqual({ ok: true, badPaths: [] })
  })

  it('equal values in two places get different salts and different commitments', () => {
    const { payload, values } = buildSnapshot({ a: 'same', b: 'same' })
    expect(values[0].salt).not.toBe(values[1].salt)
    const p = payload as { a: { h: string }; b: { h: string } }
    expect(p.a.h).not.toBe(p.b.h)
  })

  it('commits empty strings and a root string', () => {
    const e = buildSnapshot({ body: '' })
    expect(e.values).toEqual([{ path: '/body', value: '', salt: expect.any(String) }])
    expect(verifySnapshot(e.payload, e.values, [])).toEqual({ ok: true, badPaths: [] })
    const r = buildSnapshot('only')
    expect(r.values[0].path).toBe('')
    expect(verifySnapshot(r.payload, r.values, [])).toEqual({ ok: true, badPaths: [] })
  })

  it('a document key named h is not mistaken for a commitment leaf', () => {
    const { payload, values } = buildSnapshot({ h: 'looks like a leaf' })
    expect(values.map((v) => v.path)).toEqual(['/h'])
    expect(verifySnapshot(payload, values, [])).toEqual({ ok: true, badPaths: [] })
  })

  it('refuses values that JSON cannot carry faithfully', () => {
    expect(() => buildSnapshot({ at: new Date() })).toThrow('invalid_snapshot_value')
    expect(() => buildSnapshot({ n: Number.NaN })).toThrow('invalid_snapshot_value')
    expect(() => buildSnapshot([undefined])).toThrow('invalid_snapshot_value')
    expect(() => buildSnapshot({ f: () => 1 })).toThrow('invalid_snapshot_value')
  })

  it('keeps an own key named __proto__, as JSON.parse can produce it', () => {
    const doc: unknown = JSON.parse('{"__proto__":{"a":"x"},"n":{"__proto__":1},"b":"y"}')
    const { payload, values, contentHash } = buildSnapshot(doc)
    expect(values.map((v) => v.path).sort()).toEqual(['/__proto__/a', '/b'])
    expect(verifySnapshot(payload, values, [], contentHash)).toEqual({ ok: true, badPaths: [] })
    const stored: unknown = JSON.parse(JSON.stringify(payload))
    expect(verifySnapshot(stored, values, [], contentHash)).toEqual({ ok: true, badPaths: [] })
    // the content hash covers the key
    expect(canonicalJsonString(doc)).toBe('{"__proto__":{"a":"x"},"b":"y","n":{"__proto__":1}}')
  })

  it('drops undefined object properties like JSON does', () => {
    const { values } = buildSnapshot({ a: 'x', b: undefined })
    expect(values.map((v) => v.path)).toEqual(['/a'])
  })
})

describe('verifySnapshot', () => {
  it('flags a leaf whose value was changed after the fact', () => {
    const { payload, values } = buildSnapshot(DOC)
    const tampered = values.map((v) => (v.path === '/sections/0/body' ? { ...v, value: 'Mallory' } : v))
    const r = verifySnapshot(payload, tampered, [])
    expect(r.ok).toBe(false)
    expect(r.badPaths).toEqual(['/sections/0/body'])
  })

  it('flags a changed salt the same way', () => {
    const { payload, values } = buildSnapshot(DOC)
    const tampered = values.map((v, i) => (i === 0 ? { ...v, salt: '00'.repeat(16) } : v))
    expect(verifySnapshot(payload, tampered, []).badPaths).toEqual([values[0].path])
  })

  it('a recorded redaction keeps verification green and the content hash unchanged', () => {
    const { payload, values, contentHash } = buildSnapshot(DOC)
    const path = '/outgoing/mail'
    const kept = values.filter((v) => v.path !== path)
    expect(kept).toHaveLength(values.length - 1)
    expect(verifySnapshot(payload, kept, [path])).toEqual({ ok: true, badPaths: [] })
    expect(computeContentHash(payload)).toBe(contentHash)
  })

  it('a value that vanished WITHOUT a recorded redaction is reported', () => {
    const { payload, values } = buildSnapshot(DOC)
    const kept = values.filter((v) => v.path !== '/outgoing/mail')
    expect(verifySnapshot(payload, kept, [])).toEqual({ ok: false, badPaths: ['/outgoing/mail'] })
  })

  it('a redacted row that stays with value and salt set to null counts as redacted', () => {
    const { payload, values, contentHash } = buildSnapshot(DOC)
    const path = '/outgoing/mail'
    const blank = (patch: Partial<StoredSnapshotValue>): StoredSnapshotValue[] =>
      values.map((v) => (v.path === path ? { ...v, ...patch } : v))
    const rows = blank({ value: null, salt: null })
    expect(verifySnapshot(payload, rows, [path], contentHash)).toEqual({ ok: true, badPaths: [] })
    // without a recorded redaction the empty row is a vanished value
    expect(verifySnapshot(payload, rows, [], contentHash)).toEqual({ ok: false, badPaths: [path] })
    // a half-redacted row is wrong either way
    expect(verifySnapshot(payload, blank({ value: null }), [path]).badPaths).toEqual([path])
    expect(verifySnapshot(payload, blank({ salt: null }), [path]).badPaths).toEqual([path])
    // an empty row that belongs to no leaf is still a stray
    const stray = { path: '/nope', value: null, salt: null }
    expect(verifySnapshot(payload, [...values, stray], ['/nope']).badPaths).toEqual(['/nope'])
  })

  it('a tampered leaf is still found next to a legitimate redaction', () => {
    const { payload, values } = buildSnapshot(DOC)
    const kept = values
      .filter((v) => v.path !== '/outgoing/mail')
      .map((v) => (v.path === '/track/name' ? { ...v, value: 'Other' } : v))
    expect(verifySnapshot(payload, kept, ['/outgoing/mail'])).toEqual({ ok: false, badPaths: ['/track/name'] })
  })

  it('reports a stray value that matches no leaf and a duplicated path', () => {
    const { payload, values } = buildSnapshot(DOC)
    const stray: SnapshotValue = { path: '/nope', value: 'x', salt: 'y' }
    expect(verifySnapshot(payload, [...values, stray], []).badPaths).toEqual(['/nope'])
    expect(verifySnapshot(payload, [...values, values[0]], []).badPaths).toEqual([values[0].path])
  })

  it('a changed commitment in the payload is caught through the expected content hash', () => {
    const { payload, values, contentHash } = buildSnapshot(DOC)
    expect(verifySnapshot(payload, values, [], contentHash)).toEqual({ ok: true, badPaths: [] })
    const forged = JSON.parse(JSON.stringify(payload)) as { track: { key: { h: string } } }
    forged.track.key.h = 'f'.repeat(64)
    // the forged leaf no longer matches its value, and the stored hash no longer matches the structure
    expect(verifySnapshot(forged, values, [], contentHash).ok).toBe(false)
    // even with the value redacted (nothing left to compare) the content hash exposes the forgery
    const kept = values.filter((v) => v.path !== '/track/key')
    expect(verifySnapshot(forged, kept, ['/track/key'], contentHash)).toEqual({ ok: false, badPaths: [] })
  })

  it('a redacted value cannot be guessed back from its commitment without the salt', () => {
    const { payload } = buildSnapshot(DOC)
    const redactedH = (payload as { outgoing: { mail: { h: string } } }).outgoing.mail.h
    const dictionary = ['alice@example.org', 'bob@example.org', 'Alice Example', 'mail', '', 'Kontakte']
    for (const candidate of dictionary) {
      expect(commitField(candidate, '')).not.toBe(redactedH)
      expect(commitField(candidate, '\u0000')).not.toBe(redactedH)
    }
    // the right value only matches together with its salt, which redaction deleted
    const { values } = buildSnapshot(DOC)
    const original = values.find((v) => v.path === '/outgoing/mail')
    expect(original).toBeDefined()
    expect(commitField('alice@example.org', '')).not.toBe(commitField('alice@example.org', original?.salt ?? ''))
  })
})
