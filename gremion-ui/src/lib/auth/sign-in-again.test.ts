import { describe, it, expect, vi, afterEach } from 'vitest'
import { get } from 'svelte/store'
import { deleteRequest, goToSignInAgain, needsSignInAgain, signInAgainDone, signInAgainNotice, signInAgainNow } from './sign-in-again'

const answer = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
const assign = vi.fn()
const stubPage = () => vi.stubGlobal('location', { pathname: '/members/committees/a', search: '?tab=1', assign })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  sessionStorage.clear()
  signInAgainNotice.set(false)
  assign.mockReset()
})

describe('needsSignInAgain', () => {
  it('is true only for a 403 with the code SIGN_IN_AGAIN', async () => {
    expect(await needsSignInAgain(answer(403, { code: 'SIGN_IN_AGAIN' }))).toBe(true)
    expect(await needsSignInAgain(answer(403, { code: 'forbidden' }))).toBe(false)
    expect(await needsSignInAgain(answer(401, { code: 'SIGN_IN_AGAIN' }))).toBe(false)
    expect(await needsSignInAgain(answer(403, 'Forbidden'))).toBe(false)
    expect(await needsSignInAgain(answer(403, 'null'))).toBe(false)
  })
  it('leaves the body readable for the caller', async () => {
    const res = answer(403, { error: 'Forbidden' })
    await needsSignInAgain(res)
    expect(await res.json()).toEqual({ error: 'Forbidden' })
  })
})

describe('goToSignInAgain', () => {
  it('leaves for the confirm page with the current path and query as returnTo', () => {
    stubPage()
    goToSignInAgain()
    expect(assign).toHaveBeenCalledWith(`/auth/confirm?returnTo=${encodeURIComponent('/members/committees/a?tab=1')}`)
  })
})

describe('deleteRequest', () => {
  it('sends a DELETE with the caller\'s init and hands the answer back', async () => {
    const fetchMock = vi.fn(async () => answer(200, { success: true }))
    vi.stubGlobal('fetch', fetchMock)
    const res = await deleteRequest('/api/groups/1', { headers: { 'x-a': 'b' } })
    expect(fetchMock).toHaveBeenCalledWith('/api/groups/1', { headers: { 'x-a': 'b' }, method: 'DELETE' })
    expect(res?.status).toBe(200)
  })
  it('on SIGN_IN_AGAIN it leaves for the confirm page and returns null', async () => {
    stubPage()
    vi.stubGlobal('fetch', vi.fn(async () => answer(403, { code: 'SIGN_IN_AGAIN', message: 'x' })))
    expect(await deleteRequest('/api/groups/1')).toBeNull()
    expect(assign).toHaveBeenCalledTimes(1)
  })
  it('any other refusal comes back to the caller, without a navigation', async () => {
    stubPage()
    vi.stubGlobal('fetch', vi.fn(async () => answer(403, { error: 'Forbidden' })))
    expect((await deleteRequest('/api/groups/1'))?.status).toBe(403)
    expect(assign).not.toHaveBeenCalled()
  })
})

describe('asked again right after signing in', () => {
  const at = (ms: number) => vi.spyOn(Date, 'now').mockReturnValue(ms)

  it('stays on the page and says so, and the next demand leaves again', () => {
    stubPage()
    expect(goToSignInAgain()).toBe(true)
    expect(goToSignInAgain()).toBe(false)
    expect(assign).toHaveBeenCalledTimes(1)
    expect(get(signInAgainNotice)).toBe(true)
    expect(goToSignInAgain()).toBe(true)
    expect(assign).toHaveBeenCalledTimes(2)
    expect(get(signInAgainNotice)).toBe(false)
  })

  it('holds for a DELETE too: no second trip, and nothing left for the caller to do', async () => {
    stubPage()
    vi.stubGlobal('fetch', vi.fn(async () => answer(403, { code: 'SIGN_IN_AGAIN' })))
    expect(await deleteRequest('/api/groups/1')).toBeNull()
    expect(await deleteRequest('/api/groups/1')).toBeNull()
    expect(assign).toHaveBeenCalledTimes(1)
    expect(get(signInAgainNotice)).toBe(true)
  })

  it('runs what belongs to the trip only when the person leaves', () => {
    stubPage()
    const keep = vi.fn()
    goToSignInAgain(keep)
    goToSignInAgain(keep)
    expect(keep).toHaveBeenCalledTimes(1)
  })

  it('a later demand is followed: the sign-in it came from has run out', () => {
    stubPage()
    at(1_000_000)
    goToSignInAgain()
    at(1_000_000 + 5 * 60_000)
    expect(goToSignInAgain()).toBe(true)
  })

  it('a demand on another page is followed', () => {
    stubPage()
    goToSignInAgain()
    vi.stubGlobal('location', { pathname: '/polls/1', search: '', assign })
    expect(goToSignInAgain()).toBe(true)
  })

  it('without tab storage the person is sent on as before', () => {
    stubPage()
    vi.stubGlobal('sessionStorage', {
      getItem: () => { throw new Error('off') },
      setItem: () => { throw new Error('off') },
      removeItem: () => { throw new Error('off') },
      clear: () => {},
    })
    expect(goToSignInAgain()).toBe(true)
    expect(goToSignInAgain()).toBe(true)
  })
})

describe('the button on the notice', () => {
  it('leaves although the person is just back, with the current path and query', () => {
    stubPage()
    goToSignInAgain()
    expect(goToSignInAgain()).toBe(false)
    signInAgainNow()
    expect(assign).toHaveBeenCalledTimes(2)
    expect(assign).toHaveBeenLastCalledWith(`/auth/confirm?returnTo=${encodeURIComponent('/members/committees/a?tab=1')}`)
    expect(get(signInAgainNotice)).toBe(false)
  })

  it('keeps what the page needs on the way back, once', () => {
    stubPage()
    const keep = vi.fn()
    goToSignInAgain()
    goToSignInAgain(keep)
    expect(keep).not.toHaveBeenCalled()
    signInAgainNow()
    signInAgainNow()
    expect(keep).toHaveBeenCalledTimes(1)
  })

  it('a trip from the button counts as a trip: asked again on the way back, the page stays', () => {
    stubPage()
    signInAgainNow()
    expect(goToSignInAgain()).toBe(false)
  })
})

describe('when the way back counts', () => {
  it('only on the same path and query', () => {
    stubPage()
    goToSignInAgain()
    vi.stubGlobal('location', { pathname: '/members/committees/a', search: '?tab=2', assign })
    expect(goToSignInAgain()).toBe(true)
  })

  it('not once a guarded request has gone through', () => {
    stubPage()
    goToSignInAgain()
    signInAgainDone()
    expect(goToSignInAgain()).toBe(true)
  })

  it.each([
    ['a DELETE', () => deleteRequest('/api/groups/1')],
    ['another request', async () => needsSignInAgain(await fetch('/api/settings/reset', { method: 'POST' }))],
  ])('%s that is answered ok ends the way back', async (_what, send) => {
    stubPage()
    goToSignInAgain()
    vi.stubGlobal('fetch', vi.fn(async () => answer(200, { success: true })))
    await send()
    expect(goToSignInAgain()).toBe(true)
  })

  it('a refusal for another reason does not end it', async () => {
    stubPage()
    goToSignInAgain()
    vi.stubGlobal('fetch', vi.fn(async () => answer(403, { error: 'Forbidden' })))
    await deleteRequest('/api/groups/1')
    expect(goToSignInAgain()).toBe(false)
  })
})
