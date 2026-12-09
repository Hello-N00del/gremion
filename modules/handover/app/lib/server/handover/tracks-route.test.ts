// @vitest-environment node
// What every track route shares: only a signed-in member gets in (403 otherwise, nothing read), a body that is
// no JSON reaches the service as "no input", and a refusal becomes a JSON answer with its status and stable
// code: the service's own (403, 404, 422), the leaf's passed on as they are, a leaf that cannot be reached as 503.
import { describe, expect, it, vi } from 'vitest'
import { HandoverServiceError } from './backend/http'
import { TracksServiceError } from './tracks-service'
import { readJsonBody, tracksRoute } from './tracks-route'

const locals = (user: unknown) => ({ auth: async () => (user ? { user } : null) }) as never
const member = { id: 'alice', roles: ['member'] }

const bodyOf = async (res: Response) => ({ status: res.status, body: await res.json() })

describe('tracksRoute', () => {
  it.each([[null], [{ id: 'g', roles: ['guest'] }], [{ id: 'g', roles: [] }]])('%j is refused with 403 and the handler never runs', async (user) => {
    const run = vi.fn()
    expect(await bodyOf(await tracksRoute(locals(user), run))).toEqual({ status: 403, body: { error: 'forbidden' } })
    expect(run).not.toHaveBeenCalled()
  })

  it('hands the person (id and roles only) to the handler and returns its response', async () => {
    const run = vi.fn(async () => new Response('ok', { status: 201 }))
    const res = await tracksRoute(locals({ ...member, email: 'alice@example.org', name: 'Alice' }), run)
    expect(res.status).toBe(201)
    expect(run).toHaveBeenCalledWith({ id: 'alice', roles: ['member'] })
  })

  it('the own refusals of the service keep their status, code and details', async () => {
    const answer = (err: unknown) => tracksRoute(locals(member), async () => Promise.reject(err)).then(bodyOf)
    expect(await answer(new TracksServiceError(403, 'forbidden'))).toEqual({ status: 403, body: { error: 'forbidden' } })
    expect(await answer(new TracksServiceError(404, 'not_found'))).toEqual({ status: 404, body: { error: 'not_found' } })
    expect(await answer(new TracksServiceError(422, 'unknown_role', { roleId: 'r1' }))).toEqual({ status: 422, body: { error: 'unknown_role', roleId: 'r1' } })
  })

  it('a refusal of the leaf is passed on with its status, code and details (a secret keeps its reason)', async () => {
    const answer = (err: unknown) => tracksRoute(locals(member), async () => Promise.reject(err)).then(bodyOf)
    expect(await answer(new HandoverServiceError(422, 'looks_like_secret', { reason: 'password_label', field: 'body' }))).toEqual({
      status: 422,
      body: { error: 'looks_like_secret', reason: 'password_label', field: 'body' },
    })
    expect(await answer(new HandoverServiceError(409, 'binding_exists'))).toEqual({ status: 409, body: { error: 'binding_exists' } })
    expect(await answer(new HandoverServiceError(404, 'not_found'))).toEqual({ status: 404, body: { error: 'not_found' } })
    expect(await answer(new HandoverServiceError(503, 'schema_not_current'))).toEqual({ status: 503, body: { error: 'schema_not_current' } })
    expect(await answer(new HandoverServiceError(404, 'tenant_not_provisioned'))).toEqual({ status: 404, body: { error: 'tenant_not_provisioned' } })
  })

  it('a refusal that means OUR call was wrong or unauthorised (403 forbidden, a 400 of the guard or the scope) is a 502 handover_unavailable and is logged, never shown as the person\'s own refusal', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const answer = (err: unknown) => tracksRoute(locals(member), async () => Promise.reject(err)).then(bodyOf)
    for (const err of [
      new HandoverServiceError(403, 'forbidden'),
      new HandoverServiceError(400, 'missing x-tenant-id header'),
      new HandoverServiceError(400, 'invalid_units'),
      new HandoverServiceError(400, 'actor_required'),
      new HandoverServiceError(401, 'unauthorized'),
    ]) {
      warn.mockClear()
      expect(await answer(err), String(err.code)).toEqual({ status: 502, body: { error: 'handover_unavailable' } })
      expect(warn, String(err.code)).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain(String(err.status))
    }
    warn.mockRestore()
  })

  it('a leaf failure that says nothing useful is a 502 handover_unavailable, and the leaf internals do not reach the caller', async () => {
    const answer = (err: unknown) => tracksRoute(locals(member), async () => Promise.reject(err)).then(bodyOf)
    expect(await answer(new HandoverServiceError(500, 'internal error', { stack: 'secret' }))).toEqual({ status: 502, body: { error: 'handover_unavailable' } })
    expect(await answer(new HandoverServiceError(502))).toEqual({ status: 502, body: { error: 'handover_unavailable' } })
    expect(await answer(new HandoverServiceError(200, 'malformed_response'))).toEqual({ status: 502, body: { error: 'handover_unavailable' } })
  })

  it('a leaf that cannot be reached (timeout, refused connection) is 503 handover_unavailable', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const answer = (err: unknown) => tracksRoute(locals(member), async () => Promise.reject(err)).then(bodyOf)
    expect(await answer(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toEqual({ status: 503, body: { error: 'handover_unavailable' } })
    expect(await answer(new TypeError('fetch failed'))).toEqual({ status: 503, body: { error: 'handover_unavailable' } })
    // the connection drops while the answer is read
    expect(await answer(new TypeError('terminated', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) }))).toEqual({ status: 503, body: { error: 'handover_unavailable' } })
  })

  it('anything else is not swallowed, a TypeError of our own included: a bug must not read as an outage', async () => {
    await expect(tracksRoute(locals(member), async () => Promise.reject(new Error('bug')))).rejects.toThrow('bug')
    await expect(tracksRoute(locals(member), async () => Promise.reject(new TypeError("Cannot read properties of undefined (reading 'id')")))).rejects.toThrow(/Cannot read/)
  })
})

describe('readJsonBody', () => {
  it('parses JSON and answers undefined for text that is none or for an empty body', async () => {
    expect(await readJsonBody(new Request('http://x.invalid', { method: 'POST', body: '{"name":"a"}' }))).toEqual({ name: 'a' })
    expect(await readJsonBody(new Request('http://x.invalid', { method: 'POST', body: '{nope' }))).toBeUndefined()
    expect(await readJsonBody(new Request('http://x.invalid', { method: 'POST' }))).toBeUndefined()
  })
})
