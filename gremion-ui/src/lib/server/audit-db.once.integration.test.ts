// appendAuditOnce against a real Postgres: one audit entry per (field, new value), however many callers race for it.
// The handover finish writes its entry through this (a retry after a crash must find the first one, not add a second).
import { beforeEach, describe, expect, it } from 'vitest'
import { getDb } from './db'
import { appendAuditOnce, verifyAuditChain } from './audit-db'
import { actor } from './audit-test-actor'

const ENTRY = (newValue: string) => ({ userId: actor('finisher'), field: 'handover.signed', oldValue: null, newValue })

describe('appendAuditOnce', () => {
  beforeEach(async () => {
    await getDb()`TRUNCATE audit_log RESTART IDENTITY CASCADE`
    // open several pool connections first: a race between two callers that have to connect one after the other proves nothing
    await Promise.all(Array.from({ length: 4 }, () => getDb()`SELECT pg_sleep(0.05)`))
  })

  it('two parallel calls with the same new value write exactly one row and return the same id and row hash', async () => {
    const [a, b] = await Promise.all([appendAuditOnce(ENTRY('ev-1:hash-1'), 'ev-1'), appendAuditOnce(ENTRY('ev-1:hash-1'), 'ev-1')])
    expect(a).toEqual(b)
    expect(typeof a.id).toBe('number')
    expect(a.rowHash).toMatch(/^[0-9a-f]{64}$/)
    const rows = await getDb()<{ id: string; row_hash: string }[]>`SELECT id, row_hash FROM audit_log WHERE field = 'handover.signed'`
    expect(rows).toHaveLength(1)
    expect({ id: Number(rows[0]!.id), rowHash: rows[0]!.row_hash }).toEqual(a)
    expect(await verifyAuditChain()).toEqual({ ok: true })
  })

  it('a burst of callers still ends in one row', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => appendAuditOnce(ENTRY('ev-2:hash-2'), 'ev-2')))
    expect(new Set(results.map((r) => `${r.id}:${r.rowHash}`)).size).toBe(1)
    const [{ n }] = await getDb()<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE new_value = 'ev-2:hash-2'`
    expect(n).toBe(1)
  })

  it('a call after the first one has committed returns the stored row and writes nothing', async () => {
    const first = await appendAuditOnce(ENTRY('ev-3:hash-3'), 'ev-3')
    const again = await appendAuditOnce(ENTRY('ev-3:hash-3'), 'ev-3')
    expect(again).toEqual(first)
    const [{ n }] = await getDb()<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log`
    expect(n).toBe(1)
  })

  it('a different new value appends a second row and the chain stays intact', async () => {
    const one = await appendAuditOnce(ENTRY('ev-4:hash-4'), 'ev-4')
    const two = await appendAuditOnce(ENTRY('ev-5:hash-5'), 'ev-5')
    expect(two.id).toBeGreaterThan(one.id)
    expect(two.rowHash).not.toBe(one.rowHash)
    const [{ n }] = await getDb()<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log`
    expect(n).toBe(2)
    expect(await verifyAuditChain()).toEqual({ ok: true })
  })

  it('the same new value under another field is another entry', async () => {
    const a = await appendAuditOnce(ENTRY('ev-6:hash-6'), 'ev-6')
    const b = await appendAuditOnce({ ...ENTRY('ev-6:hash-6'), field: 'handover.other' }, 'ev-6')
    expect(b.id).not.toBe(a.id)
  })
})
