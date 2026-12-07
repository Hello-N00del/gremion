// modules/handover/test/app.test.ts
//
// buildApp, the leaf's one construction path, without a database: it refuses to build without
// GREMION_HANDOVER_PG_URL (one line naming the variable, no default), and the server it builds
// answers /healthz, guards everything else and answers an unknown path with the error envelope. Nothing connects: the tenant pools open lazily.
import { afterEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import { buildApp, type HandoverApp } from '../src/app.ts'

const SECRET = 'app-test-secret'
const V7 = '01920000-0000-7000-8000-00000000000a'
const URL_VAR = 'GREMION_HANDOVER_PG_URL'

let app: HandoverApp | undefined

afterEach(async () => {
  await app?.close()
  app = undefined
})

async function listen(a: HandoverApp): Promise<string> {
  await new Promise<void>((resolve) => a.server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(a.server.address() as AddressInfo).port}`
}

describe('buildApp', () => {
  it('throws one line naming GREMION_HANDOVER_PG_URL when it is unset, and never defaults', () => {
    for (const env of [{}, { [URL_VAR]: '' }, { INTERNAL_HANDOVER_SECRET: SECRET }]) {
      let message = ''
      try {
        buildApp(env)
      } catch (err) {
        message = (err as Error).message
      }
      expect(message).toContain(URL_VAR)
      expect(message.split('\n')).toHaveLength(1)
    }
  })

  it('throws when the url is unusable', () => {
    expect(() => buildApp({ [URL_VAR]: 'not a url' })).toThrow(/GREMION_HANDOVER_PG_URL is unusable/)
  })

  it('builds with a url, answers /healthz without a secret, and guards every other path', async () => {
    app = buildApp({ [URL_VAR]: 'postgres://app@127.0.0.1:1/postgres', INTERNAL_HANDOVER_SECRET: SECRET })
    const base = await listen(app)
    const health = await fetch(`${base}/healthz`)
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ status: 'ok' })

    expect((await fetch(`${base}/api/v1/tracks`)).status).toBe(403)
    expect((await fetch(`${base}/api/v1/tracks`, { headers: { 'x-internal-auth': 'wrong', 'x-tenant-id': V7, 'x-tenant-slug': 'alpha' } })).status).toBe(403)
    const badTenant = await fetch(`${base}/api/v1/tracks`, { headers: { 'x-internal-auth': SECRET, 'x-tenant-id': 'tenant-a', 'x-tenant-slug': 'alpha' } })
    expect(badTenant.status).toBe(400)
  })

  it('a guarded request for a path with no route is 404 in the success/error envelope (no such route)', async () => {
    app = buildApp({ [URL_VAR]: 'postgres://app@127.0.0.1:1/postgres', INTERNAL_HANDOVER_SECRET: SECRET })
    const base = await listen(app)
    const r = await fetch(`${base}/api/v1/nothing`, { headers: { 'x-internal-auth': SECRET, 'x-tenant-id': V7, 'x-tenant-slug': 'alpha' } })
    expect(r.status).toBe(404)
    expect(await r.json()).toEqual({ success: false, error: 'not found' })
  })

  it('never serves with the secret unset: every guarded route is 403', async () => {
    app = buildApp({ [URL_VAR]: 'postgres://app@127.0.0.1:1/postgres' })
    const base = await listen(app)
    const r = await fetch(`${base}/api/v1/tracks`, { headers: { 'x-internal-auth': '', 'x-tenant-id': V7, 'x-tenant-slug': 'alpha' } })
    expect(r.status).toBe(403)
  })
})
