// @vitest-environment node
// The app half's one way to call the handover leaf: the internal secret, the tenant and the acting person
// travel as headers; a GET is repeated once; a refusal arrives as HandoverServiceError(status, code).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'
import { HandoverServiceError, handoverFetch } from './http'

const TENANT = { id: '0192f0c4-0000-7000-8000-0000000000aa', slug: 'rat-test' } as unknown as TenantContext
const SECRET = 'handover-secret-test'
const ACTOR = 'user-alice-example-org'

let warn: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  process.env.HANDOVER_SERVICE_URL = 'http://handover-service.invalid:8080/'
  process.env.INTERNAL_HANDOVER_SECRET = SECRET
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  warn.mockRestore()
  delete process.env.HANDOVER_SERVICE_URL
  delete process.env.INTERNAL_HANDOVER_SECRET
})

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const ok = (data: unknown) => json(200, { success: true, data })
const call = (path: string, init: Parameters<typeof handoverFetch>[1], fetchImpl: typeof fetch, actor = ACTOR) =>
  runWithTenant(TENANT, () => handoverFetch(path, init, actor, { fetchImpl }))
const mockFetch = (...answers: Array<Response | Error>) => {
  const fn = vi.fn(async () => {
    const next = answers.shift()
    if (next === undefined) throw new Error('no more answers')
    if (next instanceof Error) throw next
    return next
  })
  return fn as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

describe('handoverFetch headers and url', () => {
  it('sends the secret, the tenant id and slug and the actor, under /api/v1, and returns the data of the envelope', async () => {
    const f = mockFetch(ok([{ id: 't1' }]))
    const out = await call('/tracks?units=u1,u2&admin=0', { method: 'GET' }, f)
    expect(out).toEqual([{ id: 't1' }])
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://handover-service.invalid:8080/api/v1/tracks?units=u1,u2&admin=0')
    const headers = init.headers as Record<string, string>
    expect(headers['x-internal-auth']).toBe(SECRET)
    expect(headers['x-tenant-id']).toBe(TENANT.id)
    expect(headers['x-tenant-slug']).toBe('rat-test')
    expect(headers['x-actor-id']).toBe(ACTOR)
    expect(init.method).toBe('GET')
    expect(init.body).toBeUndefined()
  })

  it('a body object is sent as JSON with a content type', async () => {
    const f = mockFetch(ok({ id: 't1' }))
    await call('/tracks', { method: 'POST', body: { key: 'vorstand', name: 'Vorstand' } }, f)
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"key":"vorstand","name":"Vorstand"}')
    expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
  })

  it.each([['tracks'], ['/../healthz'], ['/tracks/../../x'], ['//evil.example.org/x'], ['/tracks\nx-evil: 1'], ['http://evil.example.org/'], ['']])(
    'the path %j is refused before any request is made',
    async (path) => {
      const f = mockFetch(ok(null))
      await expect(call(path, { method: 'GET' }, f)).rejects.toThrow(/path/)
      expect(f).not.toHaveBeenCalled()
    },
  )

  // A percent-encoded dot segment resolves like a plain one in the URL a fetch builds: it must not leave /api/v1.
  it.each([['/tracks/%2e%2e/%2e%2e/%2e%2e/healthz'], ['/tracks/%2E%2E/x'], ['/tracks/.%2e/x'], ['/tracks/%2e/x'], ['/tracks/a%2fb'], ['/tracks/a%5cb'], ['/tracks/%zz']])(
    'the path %j with an encoded dot segment or separator is refused before any request is made',
    async (path) => {
      const f = mockFetch(ok(null))
      await expect(call(path, { method: 'GET' }, f)).rejects.toThrow(/path/)
      expect(f).not.toHaveBeenCalled()
    },
  )

  it('an id with a percent-encoded character that is no dot or separator is still a path', async () => {
    const f = mockFetch(ok(null))
    await call('/tracks/a%20b.c', { method: 'GET' }, f)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('an empty actor is refused: every leaf call names a person', async () => {
    const f = mockFetch(ok(null))
    await expect(call('/tracks', { method: 'GET' }, f, '')).rejects.toThrow(/actor/)
    expect(f).not.toHaveBeenCalled()
  })

  it('a missing HANDOVER_SERVICE_URL or INTERNAL_HANDOVER_SECRET fails loudly, naming the variable', async () => {
    const f = mockFetch(ok(null))
    delete process.env.HANDOVER_SERVICE_URL
    await expect(call('/tracks', { method: 'GET' }, f)).rejects.toThrow(/HANDOVER_SERVICE_URL/)
    process.env.HANDOVER_SERVICE_URL = 'http://handover-service.invalid:8080'
    delete process.env.INTERNAL_HANDOVER_SECRET
    await expect(call('/tracks', { method: 'GET' }, f)).rejects.toThrow(/INTERNAL_HANDOVER_SECRET/)
    expect(f).not.toHaveBeenCalled()
  })

  it('outside a tenant request there is no call: the tenant headers cannot be invented', async () => {
    const f = mockFetch(ok(null))
    await expect(handoverFetch('/tracks', { method: 'GET' }, ACTOR, { fetchImpl: f })).rejects.toThrow(/tenant/i)
    expect(f).not.toHaveBeenCalled()
  })
})

describe('handoverFetch refusals', () => {
  it('a refusal arrives as HandoverServiceError with the status and the leaf code, and the extra fields of the body', async () => {
    const f = mockFetch(json(422, { success: false, error: 'looks_like_secret', reason: 'password_label' }))
    const err = await call('/tracks', { method: 'POST', body: {} }, f).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HandoverServiceError)
    expect(err).toMatchObject({ status: 422, code: 'looks_like_secret', details: { reason: 'password_label' } })
  })

  it('a refusal without a JSON body still carries the status, and no code', async () => {
    const f = mockFetch(new Response('upstream broke', { status: 502 }))
    const err = await call('/tracks', { method: 'POST', body: {} }, f).catch((e: unknown) => e)
    expect(err).toMatchObject({ status: 502, code: undefined })
  })

  it('a 200 that is not an envelope is a malformed answer, never an empty result', async () => {
    const f = mockFetch(json(200, { nothing: true }))
    const err = await call('/tracks', { method: 'GET' }, f).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HandoverServiceError)
    expect(err).toMatchObject({ code: 'malformed_response' })
  })

  it('the leaf 404 carries its code', async () => {
    const f = mockFetch(json(404, { success: false, error: 'not_found' }))
    await expect(call('/tracks/x', { method: 'GET' }, f)).rejects.toMatchObject({ status: 404, code: 'not_found' })
  })
})

describe('handoverFetch retries and timeouts', () => {
  // The 5 s limit runs until the body is read: a leaf that sends the headers and then stalls is a timeout, not a 200 without envelope.
  const stalledBody = () =>
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')))
        },
      })
      return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>

  it('a body that stalls past 5 s is a timeout: a GET is repeated once and the error is no 200 malformed_response', async () => {
    vi.useFakeTimers()
    const f = stalledBody()
    const settled = call('/tracks', { method: 'GET' }, f).then(
      () => 'resolved',
      (e: unknown) => e,
    )
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    const err = await settled
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(HandoverServiceError)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('a connection that drops while the body is read is a network failure: a GET is repeated once, a write is not', async () => {
    const dropped = () =>
      vi.fn(async () => {
        const body = new ReadableStream({
          start(controller) {
            controller.error(new TypeError('terminated'))
          },
        })
        return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
      }) as unknown as typeof fetch & ReturnType<typeof vi.fn>
    const get = dropped()
    await expect(call('/tracks', { method: 'GET' }, get)).rejects.toThrow('terminated')
    expect(get).toHaveBeenCalledTimes(2)
    const post = dropped()
    await expect(call('/events', { method: 'POST', body: {} }, post)).rejects.toThrow('terminated')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('a write whose body stalls is aborted, not repeated, and reports no leaf status', async () => {
    vi.useFakeTimers()
    const f = stalledBody()
    const settled = call('/events', { method: 'POST', body: {} }, f).then(
      () => 'resolved',
      (e: unknown) => e,
    )
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    const err = await settled
    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(HandoverServiceError)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('a GET is repeated once after a network failure or a 503, and the second answer counts', async () => {
    const f1 = mockFetch(new TypeError('fetch failed'), ok({ id: 'a' }))
    expect(await call('/tracks/a', { method: 'GET' }, f1)).toEqual({ id: 'a' })
    expect(f1).toHaveBeenCalledTimes(2)
    const f2 = mockFetch(json(503, { success: false, error: 'tenant_unavailable' }), ok({ id: 'b' }))
    expect(await call('/tracks/b', { method: 'GET' }, f2)).toEqual({ id: 'b' })
    expect(f2).toHaveBeenCalledTimes(2)
  })

  it('a GET is repeated once only: the second failure is thrown', async () => {
    const f = mockFetch(new TypeError('fetch failed'), new TypeError('fetch failed again'))
    await expect(call('/tracks/a', { method: 'GET' }, f)).rejects.toThrow('fetch failed again')
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('a GET is not repeated after a refusal that another try cannot change (404, 422)', async () => {
    const f = mockFetch(json(404, { success: false, error: 'not_found' }), ok({}))
    await expect(call('/tracks/a', { method: 'GET' }, f)).rejects.toMatchObject({ status: 404 })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it.each([['POST'], ['PUT'], ['PATCH'], ['DELETE']])('a %s is never repeated, whatever went wrong', async (method) => {
    const f = mockFetch(new TypeError('fetch failed'), ok({}))
    await expect(call('/events', { method, body: {} }, f)).rejects.toThrow('fetch failed')
    expect(f).toHaveBeenCalledTimes(1)
    const f503 = mockFetch(json(503, { success: false, error: 'tenant_unavailable' }), ok({}))
    await expect(call('/events', { method, body: {} }, f503)).rejects.toMatchObject({ status: 503 })
    expect(f503).toHaveBeenCalledTimes(1)
  })

  it('a leaf that does not answer in 5 s is aborted; the GET is repeated once, and the log has method and path but no query', async () => {
    vi.useFakeTimers()
    const hang = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
        }),
    ) as unknown as typeof fetch & ReturnType<typeof vi.fn>
    const settled = call('/tracks?units=u1,u2', { method: 'GET' }, hang).then(
      () => 'resolved',
      (e: unknown) => e,
    )
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await settled).toBeInstanceOf(Error)
    expect(hang).toHaveBeenCalledTimes(2)
    const log = (warn.mock.calls as unknown[][]).map((c) => c.join(' ')).join('\n')
    expect(log).toContain('path=/api/v1/tracks')
    expect(log).not.toContain('u1,u2')
    expect(log).not.toContain(SECRET)
  })
})
