import { describe, it, expect } from 'vitest'
import { evaluateRecentSignIn } from './step-up'

const NOW = 1_700_000_000_000
const sec = NOW / 1000
const opts = { nowMs: NOW, freshnessSeconds: 300 }
const level1 = { loa: 1, authTime: 0 }

describe('evaluateRecentSignIn', () => {
  it('accepts a sign-in inside the window, the edge included', () => {
    expect(evaluateRecentSignIn({ ...level1, signInAt: sec - 10 }, opts)).toEqual({ ok: true })
    expect(evaluateRecentSignIn({ ...level1, signInAt: sec - 300 }, opts)).toEqual({ ok: true })
  })
  it('a sign-in older than the window is stale', () => {
    expect(evaluateRecentSignIn({ ...level1, signInAt: sec - 301 }, opts)).toEqual({ ok: false, reason: 'stale' })
  })
  it('no sign-in time is missing', () => {
    expect(evaluateRecentSignIn(level1, opts)).toEqual({ ok: false, reason: 'missing' })
    expect(evaluateRecentSignIn({ ...level1, signInAt: Number.NaN }, opts)).toEqual({ ok: false, reason: 'missing' })
  })
  it('tolerates 60 s of clock skew into the future and no more', () => {
    expect(evaluateRecentSignIn({ ...level1, signInAt: sec + 60 }, opts)).toEqual({ ok: true })
    expect(evaluateRecentSignIn({ ...level1, signInAt: sec + 61 }, opts)).toEqual({ ok: false, reason: 'stale' })
  })
  it('a fresh level-2 step-up counts without a sign-in time', () => {
    expect(evaluateRecentSignIn({ loa: 2, authTime: sec - 10 }, opts)).toEqual({ ok: true })
  })
  it('a stale level-2 step-up does not count', () => {
    expect(evaluateRecentSignIn({ loa: 2, authTime: sec - 301 }, opts)).toEqual({ ok: false, reason: 'missing' })
    expect(evaluateRecentSignIn({ loa: 2, authTime: sec - 301, signInAt: sec - 900 }, opts)).toEqual({ ok: false, reason: 'stale' })
  })
  it('a user without a level or a step-up time is not recent', () => {
    expect(evaluateRecentSignIn({} as never, opts)).toEqual({ ok: false, reason: 'missing' })
    expect(evaluateRecentSignIn({ loa: 2 } as never, opts)).toEqual({ ok: false, reason: 'missing' })
  })
  it('a recent authTime at level 1 is not enough', () => {
    expect(evaluateRecentSignIn({ loa: 1, authTime: sec }, opts)).toEqual({ ok: false, reason: 'missing' })
  })
})
