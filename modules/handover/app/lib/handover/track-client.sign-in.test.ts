// A route that wants a new sign-in answers with a `code`; the client hands it on.
import { describe, expect, it } from 'vitest'
import { createTrackClient } from './track-client'

describe('track client: sign in again', () => {
  it('passes SIGN_IN_AGAIN on as the code', async () => {
    const answer = async () => new Response(JSON.stringify({ code: 'SIGN_IN_AGAIN', message: 'x' }), { status: 403 })
    expect(await createTrackClient(answer as typeof fetch).archive('t1')).toEqual({ ok: false, status: 403, code: 'SIGN_IN_AGAIN' })
  })
})
