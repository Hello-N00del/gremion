// The subject the per-request store gives: who the request is for, to record with a change (request-store.ts).
import { describe, expect, it } from 'vitest'
import { actorHeaders, getRequestStore, runWithRequestStore } from './request-store'

const ANNA = '11111111-2222-4333-8444-555555555555'
const BEN = '99999999-8888-4777-8666-555555555555'

describe('the subject of the request store', () => {
  it('is the signed-in user, read when it is asked for', () => {
    const locals: { user?: { id: string } | null } = {}
    runWithRequestStore(locals, () => {
      expect(getRequestStore()?.subject).toBeNull()
      locals.user = { id: ANNA }
      expect(getRequestStore()?.subject).toBe(ANNA)
      expect(actorHeaders()).toEqual({ 'x-actor-sub': ANNA })
    })
  })

  it('is the subject taken from an internal call where nobody is signed in, and never beside a signed-in user', () => {
    runWithRequestStore({ user: null, forwardedSubject: BEN }, () => {
      expect(getRequestStore()?.subject).toBe(BEN)
    })
    runWithRequestStore({ user: { id: ANNA }, forwardedSubject: BEN }, () => {
      expect(getRequestStore()?.subject).toBe(ANNA)
    })
    runWithRequestStore({ user: { id: 'not-an-id' }, forwardedSubject: BEN }, () => {
      expect(getRequestStore()?.subject).toBeNull()
    })
  })

  // Anything else is no person, and a value with a line break would make the call that carries it fail.
  it.each([
    ['empty', ''],
    ['a name', 'anna'],
    ['upper case', 'ABCDEF00-2222-4333-8444-555555555555'],
    ['two values', `${ANNA}, ${BEN}`],
    ['a line break', `${ANNA}\n`],
  ])('gives nothing for %s', (_what, value) => {
    runWithRequestStore({ forwardedSubject: value }, () => {
      expect(getRequestStore()?.subject).toBeNull()
      expect(actorHeaders()).toEqual({})
    })
  })

  it('gives nothing outside a request', () => {
    expect(actorHeaders()).toEqual({})
  })

  it('keeps two requests at once apart', async () => {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 5))
    const read = (id: string) =>
      runWithRequestStore({ user: { id } }, async () => {
        await pause()
        return actorHeaders()['x-actor-sub']
      })
    await expect(Promise.all([read(ANNA), read(BEN)])).resolves.toEqual([ANNA, BEN])
  })
})
