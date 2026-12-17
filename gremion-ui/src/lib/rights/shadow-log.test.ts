// The shadow log write: best effort, ids only, one row per person per minute per disagreement (user management, U5).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ rows: [] as unknown[][], fail: false }))
vi.mock('$lib/server/db', () => ({
  getDb: () => async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    if (h.fail) throw new Error('db down')
    h.rows.push(values)
    return []
  },
}))

import { reportOnce, resetShadowStateForTest, shadowLog, type ShadowEntry } from './shadow'

const UID = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'
const entry = (over: Partial<ShadowEntry> = {}): ShadowEntry => ({
  site: 'a#load:load:1', module: 'kernel', right: 'idt.portal.manage', scopeKind: 'customer', userId: UID, oldAllow: true, newAllow: false, ...over,
})

beforeEach(() => {
  h.rows.length = 0
  h.fail = false
  resetShadowStateForTest()
  vi.restoreAllMocks()
})

describe('shadowLog', () => {
  it('writes the site, module, right, scope kind, person id, both answers and the tag', async () => {
    await shadowLog(entry({ tag: 'legacy_or_can' }))
    expect(h.rows).toEqual([['a#load:load:1', 'kernel', 'idt.portal.manage', 'customer', UID, true, false, 'legacy_or_can']])
  })

  it('a user id that is not a uuid is written as NULL, never as text', async () => {
    await shadowLog(entry({ userId: 'someone@example.org' }))
    expect(h.rows[0]![4]).toBeNull()
  })

  it('the same disagreement of the same person at the same site is written once, a different one is written', async () => {
    await shadowLog(entry())
    await shadowLog(entry())
    await shadowLog(entry({ site: 'a#load:load:2' }))
    await shadowLog(entry({ userId: '0192f3e0-1a2b-7c3d-8e4f-0123456789a2' }))
    await shadowLog(entry({ newAllow: true }))
    expect(h.rows).toHaveLength(4)
  })

  it('a failing write never throws and is reported once', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.fail = true
    await expect(shadowLog(entry())).resolves.toBeUndefined()
    await expect(shadowLog(entry({ site: 'b#load:load:1' }))).resolves.toBeUndefined()
    expect(err).toHaveBeenCalledTimes(1)
  })
})

describe('reportOnce', () => {
  it('reports a key once per window, names the error and cuts its message', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    reportOnce('k', 'it failed', new Error('x'.repeat(500)))
    reportOnce('k', 'it failed', new Error('again'))
    reportOnce('other', 'it failed too')
    expect(err).toHaveBeenCalledTimes(2)
    expect(String(err.mock.calls[0]![0]).length).toBeLessThan(300)
  })
})
