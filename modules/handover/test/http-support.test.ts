// modules/handover/test/http-support.test.ts
//
// src/http/routes/support.ts without a database: the body reader (empty, parsed, malformed, and a body past
// the bound, whose 413 answer must actually REACH the caller) and the error mapping of wrap().
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { HttpError, createRouteKit, readBody, sendData, type ApiContext, type ApiHandler, type StoreFn } from '../src/http/routes/support.ts'
import { NOT_PROVISIONED, unavailable } from '../src/store/tenant-db.ts'

const TENANT = { id: '01920000-0000-7000-8000-00000000000a', slug: 'tenant-a' }

let server: http.Server | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = undefined
})

/** A server whose one handler runs under wrap(); `store` is what the tenant accessor answers. */
async function serve(handler: (ctx: ApiContext, storeFn: (t: typeof TENANT) => Promise<unknown>) => Promise<void>, store: StoreFn = async () => ({}) as never, badRef?: string): Promise<string> {
  const kit = createRouteKit(store)
  const wrapped = kit.wrap((ctx) => handler(ctx, kit.storeFn), badRef)
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = http.createServer((req, res) => {
    void wrapped({ params: {}, req, res, tenant: TENANT } as unknown as ApiContext)
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const echo: ApiHandler = async ({ req, res }) => sendData(res, await readBody(req))

describe('readBody', () => {
  it('reads an empty body as {} and a JSON body as parsed', async () => {
    const base = await serve(echo)
    expect(await (await fetch(base, { method: 'POST' })).json()).toEqual({ success: true, data: {} })
    const r = await fetch(base, { method: 'POST', body: JSON.stringify({ a: 1 }) })
    expect(await r.json()).toEqual({ success: true, data: { a: 1 } })
  })

  it('answers 400 for text that is no JSON', async () => {
    const base = await serve(echo)
    const r = await fetch(base, { method: 'POST', body: '{not json' })
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ success: false, error: 'invalid JSON body' })
  })

  it('delivers the 413 answer for a body past the bound, it does not reset the socket', async () => {
    const base = await serve(echo)
    const r = await fetch(base, { method: 'POST', body: 'x'.repeat((1 << 20) + 4096) })
    expect(r.status).toBe(413)
    expect(await r.json()).toEqual({ success: false, error: 'body_too_large' })
  })

  it('delivers the 413 answer also for a body many times the bound', async () => {
    const base = await serve(echo)
    const r = await fetch(base, { method: 'POST', body: 'x'.repeat(12 << 20) })
    expect(r.status).toBe(413)
    expect(await r.json()).toEqual({ success: false, error: 'body_too_large' })
  })

  it('a raw client that sends past the bound and then reads still gets the whole answer', async () => {
    const base = await serve(echo)
    const port = Number(new URL(base).port)
    const answer = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1')
      let text = ''
      sock.on('data', (d) => {
        text += d.toString()
        if (text.includes('body_too_large')) {
          sock.destroy()
          resolve(text)
        }
      })
      sock.on('close', () => resolve(text))
      sock.on('error', reject)
      const size = (1 << 20) + 8192
      sock.write(`POST / HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${size}\r\n\r\n`)
      sock.write('y'.repeat(size))
    })
    expect(answer).toMatch(/^HTTP\/1\.1 413 /)
    expect(answer).toContain('body_too_large')
  })
})

describe('wrap', () => {
  it('maps an HttpError to its status, code and details', async () => {
    const base = await serve(async () => {
      throw new HttpError(422, 'looks_like_secret', { reason: 'password_label' })
    })
    const r = await fetch(base)
    expect(r.status).toBe(422)
    expect(await r.json()).toEqual({ success: false, error: 'looks_like_secret', reason: 'password_label' })
  })

  it('maps a ZodError to 400 with the messages', async () => {
    const base = await serve(async () => {
      z.object({ name: z.string() }).parse({})
    })
    const r = await fetch(base)
    expect(r.status).toBe(400)
    const body = (await r.json()) as { success: boolean; error: string }
    expect(body.success).toBe(false)
    expect(body.error).toMatch(/string/i)
  })

  it('answers a tenant-level refusal of the store accessor with its status and Retry-After, never cached', async () => {
    const base = await serve(
      async (ctx, storeFn) => {
        await storeFn(ctx.tenant)
      },
      async () => unavailable(7),
    )
    const r = await fetch(base)
    expect(r.status).toBe(503)
    expect(r.headers.get('retry-after')).toBe('7')
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(await r.json()).toEqual({ success: false, error: 'tenant_unavailable' })
  })

  it('a missing database (3D000 at query time) is 404 tenant_not_provisioned', async () => {
    const base = await serve(async () => {
      throw Object.assign(new Error('database does not exist'), { code: '3D000' })
    })
    const r = await fetch(base)
    expect(r.status).toBe(404)
    expect(await r.json()).toEqual({ success: false, error: NOT_PROVISIONED.code })
  })

  it('a malformed id (22P02) is the route own 404 when it names one, else a logged 500', async () => {
    const boom = async (): Promise<void> => {
      throw Object.assign(new Error('invalid input syntax for type uuid'), { code: '22P02' })
    }
    const named = await serve(boom, undefined, 'not_found')
    const r = await fetch(named)
    expect(r.status).toBe(404)
    expect(await r.json()).toEqual({ success: false, error: 'not_found' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const unnamed = await serve(boom)
    expect((await fetch(unnamed)).status).toBe(500)
  })

  it('text Postgres refuses (22021) is a 400 invalid text', async () => {
    const base = await serve(async () => {
      throw Object.assign(new Error('invalid byte sequence'), { code: '22021' })
    })
    const r = await fetch(base)
    expect(r.status).toBe(400)
    expect(await r.json()).toEqual({ success: false, error: 'invalid text' })
  })

  it('a lost connection (57P01) re-classifies the tenant: a refusal of the accessor is the answer', async () => {
    const base = await serve(
      async () => {
        throw Object.assign(new Error('terminating connection'), { code: '57P01' })
      },
      async () => NOT_PROVISIONED,
    )
    const r = await fetch(base)
    expect(r.status).toBe(404)
    expect(await r.json()).toEqual({ success: false, error: 'tenant_not_provisioned' })
  })

  it('anything else is a logged 500 with no detail', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const base = await serve(async () => {
      throw new Error('secret internal detail')
    })
    const r = await fetch(base)
    expect(r.status).toBe(500)
    expect(await r.json()).toEqual({ success: false, error: 'internal error' })
    expect(log).toHaveBeenCalled()
  })
})
