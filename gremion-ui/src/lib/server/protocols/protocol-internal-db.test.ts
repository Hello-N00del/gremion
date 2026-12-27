import { describe, it, expect, vi, beforeEach } from 'vitest'

// The statements of the internal part, on a stand-in for the database handle that records them.
// What the database itself does (the lock, the cascade) is held by protocol-internal-db.integration.test.ts.
const h = vi.hoisted(() => ({
  statements: [] as Array<{ text: string; values: unknown[] }>,
  answer: (_text: string): unknown[] => [],
}))
vi.mock('$lib/server/db', () => {
  const sql = (parts: TemplateStringsArray, ...values: unknown[]) => {
    const text = parts.join('?').replace(/\s+/g, ' ').trim()
    h.statements.push({ text, values })
    return Promise.resolve(h.answer(text))
  }
  return { getDb: () => Object.assign(sql, { begin: async (cb: (tx: unknown) => unknown) => cb(sql) }) }
})

import { internalPartDigest, readInternalPart, writeInternalPart } from './protocol-internal-db'

const ID = '123e4567-e89b-12d3-a456-426614174001'
const status = (of: string | null) => (text: string) =>
  text.startsWith('SELECT status') && of ? [{ status: of }] : []
const writes = () => h.statements.filter((s) => !s.text.startsWith('SELECT'))

beforeEach(() => {
  h.statements.length = 0
  h.answer = () => []
})

describe('writing the internal part', () => {
  it('stores the text as typed while the minutes are a draft', async () => {
    h.answer = status('draft')
    const text = '  Personalie: <b>Frau K.</b>\n\nzweite Zeile  '
    expect(await writeInternalPart(ID, text)).toEqual({ refused: null, internalPart: text })
    expect(h.statements[0]).toEqual({ text: 'SELECT status FROM protocols WHERE id = ? FOR SHARE', values: [ID] })
    expect(writes()).toHaveLength(1)
    expect(writes()[0].text).toContain('INSERT INTO protocol_internal')
    expect(writes()[0].values).toEqual([ID, text])
  })

  it.each(['', '   ', '\n\t \n'])('takes the row away for %j, and succeeds when there is none, twice', async (blank) => {
    h.answer = status('draft')
    for (let i = 0; i < 2; i++) expect(await writeInternalPart(ID, blank)).toEqual({ refused: null, internalPart: null })
    expect(writes().map((s) => s.text)).toEqual(Array(2).fill('DELETE FROM protocol_internal WHERE protocol_id = ?'))
  })

  it.each(['submitted', 'published'])('changes nothing once the minutes are %s, for text and for an empty save', async (of) => {
    h.answer = status(of)
    for (const text of ['neu', '']) expect(await writeInternalPart(ID, text)).toEqual({ refused: 'notDraft' })
    expect(writes()).toEqual([])
  })

  it('says so when there are no such minutes', async () => {
    h.answer = status(null)
    expect(await writeInternalPart(ID, 'neu')).toEqual({ refused: 'missing' })
    expect(writes()).toEqual([])
  })
})

describe('reading the internal part', () => {
  it('answers the text, or null when there is none', async () => {
    expect(await readInternalPart(ID)).toBeNull()
    h.answer = () => [{ internal_text: 'Interna' }]
    expect(await readInternalPart(ID)).toBe('Interna')
  })

  it('has the database make the digest, so the text does not travel', async () => {
    expect(await internalPartDigest(ID)).toBeNull()
    h.answer = () => [{ digest: 'abc123' }]
    expect(await internalPartDigest(ID)).toBe('abc123')
    for (const s of h.statements) {
      expect(s.text).toBe(
        "SELECT encode(sha256(convert_to(internal_text, 'UTF8')), 'hex') AS digest FROM protocol_internal WHERE protocol_id = ?",
      )
    }
  })
})
