// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

const envMock = vi.hoisted(() => ({}) as Record<string, string | undefined>)
vi.mock('$env/dynamic/private', () => ({ env: envMock }))

import { requireRecentSignIn } from './recent-sign-in'
import { inLocale } from '$lib/i18n/in-locale.testkit'

const NOW = 1_700_000_000_000
const now = () => NOW
const sec = NOW / 1000
const locals = (user?: Record<string, unknown>) => ({ user: user ? { loa: 1, authTime: 0, ...user } : undefined }) as never

beforeEach(() => { delete envMock.STEPUP_FRESHNESS_SECONDS })

describe('requireRecentSignIn', () => {
  it('lets a recent sign-in through', () => {
    expect(requireRecentSignIn(locals({ signInAt: sec - 100 }), now)).toBeNull()
  })

  it('answers 403 SIGN_IN_AGAIN with a German message for an older one', async () => {
    const res = requireRecentSignIn(locals({ signInAt: sec - 301 }), now)!
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'SIGN_IN_AGAIN', message: 'Bitte melde dich erneut mit deinem Passwort an und versuche es dann noch einmal.' })
  })

  it('answers in English for an English request', async () => {
    const res = await inLocale('en', () => requireRecentSignIn(locals({}), now)!)
    expect(await res.json()).toEqual({ code: 'SIGN_IN_AGAIN', message: 'Please sign in again with your password, then try once more.' })
  })

  // the app refuses 30 s before the kernel would, so a request it lets through does not run out on the way there
  const passes = (age: number) => requireRecentSignIn(locals({ signInAt: sec - age }), now) === null

  it('takes 30 seconds off the window of 300', () => {
    expect([passes(270), passes(271)]).toEqual([true, false])
  })

  it('applies the same margin to a level-2 step-up', () => {
    expect(requireRecentSignIn(locals({ loa: 2, authTime: sec - 270 }), now)).toBeNull()
    expect(requireRecentSignIn(locals({ loa: 2, authTime: sec - 271 }), now)?.status).toBe(403)
  })

  it('reads the window from STEPUP_FRESHNESS_SECONDS, less the margin, and falls back to 300 for nonsense', () => {
    envMock.STEPUP_FRESHNESS_SECONDS = '100'
    expect([passes(70), passes(71)]).toEqual([true, false])
    for (const bad of ['abc', '0', '-5', '']) {
      envMock.STEPUP_FRESHNESS_SECONDS = bad
      expect([passes(270), passes(271)], bad).toEqual([true, false])
    }
  })

  it('never goes below 30 seconds', () => {
    for (const short of ['60', '45', '10']) {
      envMock.STEPUP_FRESHNESS_SECONDS = short
      expect([passes(30), passes(31)], short).toEqual([true, false])
    }
  })

  it('reads a longer window than 300 seconds as 300', () => {
    envMock.STEPUP_FRESHNESS_SECONDS = '900'
    expect([passes(270), passes(271)]).toEqual([true, false])
  })

  it('answers 401 without a user', () => {
    expect(requireRecentSignIn(locals(), now)?.status).toBe(401)
  })
})
