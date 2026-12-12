// modules/vault/test/routes.test.ts
//
// The route kit and the route table of the vault leaf (PG-free). The kit is what every route builder
// is handed: the tenant's pool or its refusal, the scope headers, the body reader and ONE error
// mapping, so each route answers a refusal, a bad body or a missing header the same way. The table
// is assembled from one builder per route file; a path claimed twice is refused when the table is
// built, so two units that each add routes cannot shadow one another silently.
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { HttpError, type RouteBuilder, type StoreFn } from '../src/http/api.ts'
import { buildApiRoutes, ROUTE_PARTS } from '../src/http/routes/index.ts'
import { createRouter } from '../src/http/router.ts'
import { createServer } from '../src/http/server.ts'
import type { Sql } from '../src/store/index.ts'
import { NOT_PROVISIONED, unavailable } from '../src/store/tenant-db.ts'
import { uuidN } from './support/seed.ts'

const SECRET = randomBytes(18).toString('base64url')
const TENANT = '01920000-0000-7000-8000-00000000000a'
const fakeSql = {} as Sql

let server: http.Server | undefined
afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server!.close(() => r()))
  server = undefined
})

interface Answer {
  status: number
  body: unknown
  headers: http.IncomingHttpHeaders
}

async function serve(store: StoreFn, builders: readonly RouteBuilder[]): Promise<(method: string, path: string, headers?: Record<string, string>, body?: string | Buffer) => Promise<Answer>> {
  server = createServer({ secret: SECRET, routes: buildApiRoutes(store, builders) })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  return (method, path, headers = {}, body) =>
    new Promise<Answer>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          method,
          path,
          headers: {
            'x-internal-auth': SECRET,
            'x-tenant-id': TENANT,
            'x-tenant-slug': 'tenant-a',
            'x-vault-actor': 'alice@example.org',
            'x-vault-units': uuidN(1),
            'content-type': 'application/json',
            ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}),
            ...headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (c: Buffer) => chunks.push(c))
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf-8')
            let parsed: unknown = raw
            try {
              parsed = raw ? JSON.parse(raw) : null
            } catch {
              /* keep the text */
            }
            resolve({ status: res.statusCode ?? 0, body: parsed, headers: res.headers })
          })
        },
      )
      req.on('error', reject)
      if (body !== undefined) req.write(body)
      req.end()
    })
}

const okStore: StoreFn = async () => fakeSql

describe('route table', () => {
  it('has one builder per route file and builds without a duplicate path', () => {
    expect(ROUTE_PARTS.length).toBe(8)
    const routes = buildApiRoutes(okStore)
    const keys = routes.map((r) => `${r.method} ${r.path}`)
    expect(new Set(keys).size).toBe(keys.length)
    for (const r of routes) expect(r.path.startsWith('/api/v1/'), r.path).toBe(true)
  })

  it('refuses a method and path claimed by two builders', () => {
    const handler = async () => {}
    const a: RouteBuilder = () => [{ method: 'GET', path: '/api/v1/x', handler }]
    const b: RouteBuilder = () => [{ method: 'GET', path: '/api/v1/x', handler }]
    expect(() => buildApiRoutes(okStore, [a, b])).toThrow(/GET \/api\/v1\/x/)
    const c: RouteBuilder = () => [{ method: 'POST', path: '/api/v1/x', handler }]
    expect(() => buildApiRoutes(okStore, [a, c])).not.toThrow()
  })

  it('extracts path params, and answers 405 for a wrong method', () => {
    const handler = async () => {}
    const router = createRouter(buildApiRoutes(okStore, [() => [{ method: 'POST', path: '/api/v1/units/:id/members/:userId/wrap', handler }]]))
    const m = router.match('POST', `/api/v1/units/${uuidN(2)}/members/alice%40example.org/wrap`)
    expect(m).toMatchObject({ type: 'matched', params: { id: uuidN(2), userId: 'alice@example.org' } })
    expect(router.match('GET', `/api/v1/units/${uuidN(2)}/members/x/wrap`).type).toBe('method-not-allowed')
  })
})

describe('the route kit', () => {
  const echo: RouteBuilder = (kit) => [
    {
      method: 'POST',
      path: '/api/v1/echo',
      handler: kit.route(async (ctx) => {
        const scope = kit.scope(ctx)
        const body = z.object({ n: z.number().int() }).parse(await kit.body(ctx))
        await kit.sql(ctx.tenant)
        kit.ok(ctx.res, 200, { actor: scope.actor, units: scope.units, n: body.n })
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/chain/:id',
      handler: kit.route(async (ctx) => {
        const scope = kit.scope(ctx, { chain: true })
        kit.ok(ctx.res, 201, { chain: scope.chain })
      }),
    },
    {
      method: 'GET',
      path: '/api/v1/boom',
      handler: kit.route(async () => {
        throw new Error('database says: secret detail should never be echoed')
      }),
    },
    {
      method: 'GET',
      path: '/api/v1/conflict',
      handler: kit.route(async () => {
        throw new HttpError(409, 'version_conflict')
      }),
    },
    {
      method: 'GET',
      path: '/api/v1/pg/:code',
      handler: kit.route(async (ctx) => {
        throw Object.assign(new Error('pg'), { code: ctx.params.code })
      }),
    },
  ]

  it('answers { success: true, data } with the scope read from the headers', async () => {
    const call = await serve(okStore, [echo])
    const r = await call('POST', '/api/v1/echo', {}, JSON.stringify({ n: 3 }))
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ success: true, data: { actor: 'alice@example.org', units: [uuidN(1)], n: 3 } })
  })

  it('is 400 for a missing actor header, before the body or the database is looked at', async () => {
    let touched = false
    const call = await serve(async () => ((touched = true), fakeSql), [echo])
    const r = await call('POST', '/api/v1/echo', { 'x-vault-actor': '' }, JSON.stringify({ n: 1 }))
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ success: false })
    expect(touched).toBe(false)
  })

  it('reads x-vault-chain only where the route asks for it', async () => {
    const call = await serve(okStore, [echo])
    const miss = await call('POST', `/api/v1/chain/${uuidN(2)}`, {}, '{}')
    expect(miss.status).toBe(400)
    const ok = await call('POST', `/api/v1/chain/${uuidN(2)}`, { 'x-vault-chain': `${uuidN(2)},${uuidN(1)}` }, '{}')
    expect(ok.status).toBe(201)
    expect(ok.body).toEqual({ success: true, data: { chain: [uuidN(2), uuidN(1)] } })
  })

  it('is 400 for a body that is not JSON or does not match, 413 above 400 KiB', async () => {
    const call = await serve(okStore, [echo])
    const notJson = await call('POST', '/api/v1/echo', {}, '{nope')
    expect(notJson.status).toBe(400)
    expect(notJson.body).toEqual({ success: false, error: 'invalid_json' })
    const wrong = await call('POST', '/api/v1/echo', {}, JSON.stringify({ n: 'three' }))
    expect(wrong.status).toBe(400)
    const big = await call('POST', '/api/v1/echo', {}, JSON.stringify({ n: 1, pad: 'x'.repeat(400 * 1024 + 1) }))
    expect(big.status).toBe(413)
    expect(big.body).toEqual({ success: false, error: 'body_too_large' })
    // exactly at the limit is read (and then fails the schema only because of the unknown key being fine here)
    const atLimit = await call('POST', '/api/v1/echo', {}, JSON.stringify({ n: 1, pad: 'x'.repeat(400 * 1024 - 64) }))
    expect(atLimit.status).toBe(200)
  })

  it('answers a tenant refusal with its status and code, never cached, with Retry-After for a 503', async () => {
    const off = await serve(async () => NOT_PROVISIONED, [echo])
    const a = await off('POST', '/api/v1/echo', {}, JSON.stringify({ n: 1 }))
    expect(a.status).toBe(404)
    expect(a.body).toEqual({ success: false, error: 'tenant_not_provisioned' })
    expect(a.headers['cache-control']).toBe('no-store')
    await new Promise<void>((r) => server!.close(() => r()))
    const down = await serve(async () => unavailable(30), [echo])
    const b = await down('POST', '/api/v1/echo', {}, JSON.stringify({ n: 1 }))
    expect(b.status).toBe(503)
    expect(b.body).toEqual({ success: false, error: 'tenant_unavailable' })
    expect(b.headers['retry-after']).toBe('30')
  })

  it('answers an HttpError with its status and code, and an unknown error as a bare 500', async () => {
    const call = await serve(okStore, [echo])
    const c = await call('GET', '/api/v1/conflict')
    expect(c.status).toBe(409)
    expect(c.body).toEqual({ success: false, error: 'version_conflict' })
    const e = await call('GET', '/api/v1/boom')
    expect(e.status).toBe(500)
    expect(e.body).toEqual({ success: false, error: 'internal error' })
    expect(JSON.stringify(e.body)).not.toMatch(/secret detail/)
  })

  it('maps a database that is gone to 404 tenant_not_provisioned and a malformed id to 404 not_found', async () => {
    const call = await serve(okStore, [echo])
    const gone = await call('GET', '/api/v1/pg/3D000')
    expect(gone.status).toBe(404)
    expect(gone.body).toEqual({ success: false, error: 'tenant_not_provisioned' })
    const malformed = await call('GET', '/api/v1/pg/22P02')
    expect(malformed.status).toBe(404)
    expect(malformed.body).toEqual({ success: false, error: 'not_found' })
    const text = await call('GET', '/api/v1/pg/22021')
    expect(text.status).toBe(400)
  })
})

describe('the server', () => {
  it('answers /healthz without any header and never touches a database', async () => {
    let touched = false
    const call = await serve(async () => ((touched = true), fakeSql), [])
    const r = await call('GET', '/healthz', { 'x-internal-auth': '' })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ status: 'ok' })
    expect(touched).toBe(false)
    expect((await call('POST', '/healthz')).status).toBe(405)
  })

  it('is 404 for an unknown path and 403 without the secret', async () => {
    const call = await serve(okStore, [])
    expect((await call('GET', '/api/v1/nothing')).status).toBe(404)
    expect((await call('GET', '/api/v1/nothing', { 'x-internal-auth': 'wrong' })).status).toBe(403)
  })
})
