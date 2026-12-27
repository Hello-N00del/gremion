// What the member administration does with SIGN_IN_AGAIN: it goes to /auth/confirm, keeps what was typed and does not go twice for one click.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { m } from '$lib/i18n/paraglide/messages.js'
import { attempt } from './member-answers'
import { leaveForStepUp, takeKept } from './step-up-return'
import { postInvite } from './invite-client'
import { send } from '../../../routes/members/roles/rights-client'

const t = (key: string) => (m as unknown as Record<string, () => string>)[key]?.() ?? key
const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))
const SIGN_IN = { code: 'SIGN_IN_AGAIN', message: 'x' }

afterEach(() => {
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

describe('SIGN_IN_AGAIN in the member administration', () => {
  it('a member write asks for the trip to the sign-in confirmation', async () => {
    answer(403, SIGN_IN)
    expect(await attempt('/x', 'POST', undefined, t, false)).toEqual({ kind: 'step_up', via: 'confirm' })
    // back from the second factor is another trip: the confirmation is still followed
    expect(await attempt('/x', 'POST', undefined, t, true)).toEqual({ kind: 'step_up', via: 'confirm' })
  })

  it('back from that trip and asked again, it is said and not followed', async () => {
    answer(403, SIGN_IN)
    expect(await attempt('/x', 'POST', undefined, t, 'confirm')).toEqual({ kind: 'error', text: m['auth.signInAgainMessage']() })
  })

  it('a second factor demanded after the sign-in confirmation is still followed', async () => {
    answer(401, { error: 'STEP_UP_REQUIRED' })
    expect(await attempt('/x', 'POST', undefined, t, 'confirm')).toEqual({ kind: 'step_up' })
  })

  it('leaves for /auth/confirm and keeps what was typed', () => {
    const navigate = vi.fn()
    leaveForStepUp('n', { a: 1 }, '/members?member=1', navigate, 'confirm')
    expect(navigate).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fmembers%3Fmember%3D1')
    expect(takeKept('n')).toEqual({ a: 1, viaConfirm: true })
  })

  it('the invitation and role clients name the answer by its code', async () => {
    answer(403, SIGN_IN)
    expect(await postInvite('/x')).toMatchObject({ kind: 'refused', code: 'SIGN_IN_AGAIN' })
    expect(await send('POST', '/x')).toMatchObject({ kind: 'failed', code: 'SIGN_IN_AGAIN' })
  })
})
