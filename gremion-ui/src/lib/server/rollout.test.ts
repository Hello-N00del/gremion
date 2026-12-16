// Rollout flags (user management, U3): defaults, the 5 s process cache, the per-request memo,
// the fresh read writers use, and the validation of keys and values.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A fake `rollout_flag` table behind the tagged-template Sql handle. `rows` is keyed by tenant so
// the cache's per-tenant keying is observable.
const state = vi.hoisted(() => ({
  tenant: 't-1',
  rows: new Map<string, Map<string, string>>(),
  selects: 0,
  fail: false,
}))

function fakeSql() {
  const table = () => {
    let t = state.rows.get(state.tenant)
    if (!t) state.rows.set(state.tenant, (t = new Map()))
    return t
  }
  return async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim()
    if (/^SELECT value FROM rollout_flag/i.test(text)) {
      state.selects++
      if (state.fail) throw new Error('connection refused')
      const v = table().get(String(values[0]))
      return v === undefined ? [] : [{ value: v }]
    }
    if (/^INSERT INTO rollout_flag/i.test(text)) {
      table().set(String(values[0]), String(values[1]))
      return []
    }
    throw new Error(`unexpected statement: ${text}`)
  }
}

vi.mock('$lib/server/db', () => ({ getDb: () => fakeSql() }))
vi.mock('$lib/server/tenant/context', () => ({ requireTenant: () => ({ id: state.tenant }) }))

import { getRollout, getRolloutFresh, resetRolloutCacheForTest, setRollout, withRolloutMemo } from './rollout'

/** Another process writes the flag: the table changes, this process's cache does not know. */
function externalWrite(key: string, value: string, tenant = state.tenant) {
  let t = state.rows.get(tenant)
  if (!t) state.rows.set(tenant, (t = new Map()))
  t.set(key, value)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-14T10:00:00Z'))
  state.tenant = 't-1'
  state.rows.clear()
  state.selects = 0
  state.fail = false
  resetRolloutCacheForTest()
})
afterEach(() => vi.useRealTimers())

describe('getRollout: defaults', () => {
  it('answers app and shadow when no row exists', async () => {
    expect(await getRollout('roster.source')).toBe('app')
    expect(await getRollout('rights.mode.board')).toBe('shadow')
  })

  it('answers a stored value', async () => {
    externalWrite('roster.source', 'kernel')
    externalWrite('rights.mode.votes', 'decide')
    expect(await getRollout('roster.source')).toBe('kernel')
    expect(await getRollout('rights.mode.votes')).toBe('decide')
    expect(await getRollout('rights.mode.board')).toBe('shadow')
  })

  it('throws when the database cannot be read: a failed read never answers a default', async () => {
    state.fail = true
    await expect(getRollout('roster.source')).rejects.toThrow('connection refused')
  })

  it('throws for a stored value the key does not allow', async () => {
    externalWrite('roster.source', 'shadow')
    await expect(getRollout('roster.source')).rejects.toThrow(/roster\.source/)
  })
})

describe('getRollout: the 5 s process cache', () => {
  it('serves a repeated read from the cache and re-reads after 5 s', async () => {
    expect(await getRollout('roster.source')).toBe('app')
    externalWrite('roster.source', 'kernel')
    vi.advanceTimersByTime(4_900)
    expect(await getRollout('roster.source')).toBe('app')
    expect(state.selects).toBe(1)
    vi.advanceTimersByTime(200)
    expect(await getRollout('roster.source')).toBe('kernel')
    expect(state.selects).toBe(2)
  })

  it('a write by this process is read at once', async () => {
    expect(await getRollout('roster.source')).toBe('app')
    await setRollout('roster.source', 'kernel', 'actor-1')
    expect(await getRollout('roster.source')).toBe('kernel')
  })

  it('keys the cache per customer', async () => {
    externalWrite('roster.source', 'kernel', 't-1')
    expect(await getRollout('roster.source')).toBe('kernel')
    state.tenant = 't-2'
    expect(await getRollout('roster.source')).toBe('app')
    state.tenant = 't-1'
    expect(await getRollout('roster.source')).toBe('kernel')
  })
})

describe('withRolloutMemo: one answer per request', () => {
  it('keeps the first answer for the whole request even after the process cache expired', async () => {
    await withRolloutMemo(async () => {
      expect(await getRollout('roster.source')).toBe('app')
      externalWrite('roster.source', 'kernel')
      vi.advanceTimersByTime(60_000)
      expect(await getRollout('roster.source')).toBe('app')
    })
    expect(await getRollout('roster.source')).toBe('kernel')
  })

  it('answers two concurrent first reads with one SELECT and one value (layout and page loads run in parallel)', async () => {
    await withRolloutMemo(async () => {
      const [a, b] = await Promise.all([getRollout('roster.source'), getRollout('roster.source')])
      expect(state.selects).toBe(1)
      expect(a).toBe(b)
    })
  })

  it('does not memoise a failed read: the next read in the same request asks again', async () => {
    await withRolloutMemo(async () => {
      state.fail = true
      await expect(getRollout('roster.source')).rejects.toThrow('connection refused')
      state.fail = false
      externalWrite('roster.source', 'kernel')
      expect(await getRollout('roster.source')).toBe('kernel')
    })
  })

  it('does not leak between two requests', async () => {
    await withRolloutMemo(async () => {
      expect(await getRollout('roster.source')).toBe('app')
    })
    externalWrite('roster.source', 'kernel')
    vi.advanceTimersByTime(6_000)
    await withRolloutMemo(async () => {
      expect(await getRollout('roster.source')).toBe('kernel')
    })
  })
})

describe('getRolloutFresh: the read every roster writer uses', () => {
  it('never uses or fills the cache', async () => {
    const sql = fakeSql()
    expect(await getRollout('roster.source')).toBe('app')
    externalWrite('roster.source', 'kernel')
    expect(await getRolloutFresh('roster.source', sql as never)).toBe('kernel')
    // the cached reader still says app: the fresh read did not touch it
    expect(await getRollout('roster.source')).toBe('app')
  })

  it('answers the default when no row exists', async () => {
    expect(await getRolloutFresh('rights.mode.files', fakeSql() as never)).toBe('shadow')
    expect(await getRolloutFresh('roster.source', fakeSql() as never)).toBe('app')
  })
})

describe('setRollout: validation', () => {
  it('accepts the two values of roster.source and rejects any other', async () => {
    await setRollout('roster.source', 'kernel', 'a')
    await setRollout('roster.source', 'app', 'a')
    await expect(setRollout('roster.source', 'decide' as never, 'a')).rejects.toThrow(/roster\.source/)
    await expect(setRollout('roster.source', 'Kernel' as never, 'a')).rejects.toThrow(/roster\.source/)
    await expect(setRollout('roster.source', '' as never, 'a')).rejects.toThrow(/roster\.source/)
  })

  it('accepts shadow and decide for rights.mode.<module> and rejects any other', async () => {
    await setRollout('rights.mode.board', 'decide', 'a')
    await setRollout('rights.mode.board', 'shadow', 'a')
    await expect(setRollout('rights.mode.board', 'kernel' as never, 'a')).rejects.toThrow(/rights\.mode/)
  })

  it('rejects an invalid key', async () => {
    for (const key of ['', 'roster', 'roster.source.x', 'rights.mode.', 'rights.mode.Bad', 'rights.mode.a b', 'rights.mode.a.b', 'other.flag']) {
      await expect(setRollout(key as never, 'app' as never, 'a'), key).rejects.toThrow(/not a rollout key/)
    }
    await expect(getRollout('other.flag' as never)).rejects.toThrow(/not a rollout key/)
  })

  it('needs an actor', async () => {
    await expect(setRollout('roster.source', 'kernel', '')).rejects.toThrow(/actor/)
  })
})
