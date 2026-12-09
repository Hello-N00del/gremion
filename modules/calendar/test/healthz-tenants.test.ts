// test/healthz-tenants.test.ts -- GET /healthz/tenants of the calendar leaf.
//
// The per-tenant probe is internal: it needs the same x-internal-auth shared secret as the
// rest of the leaf (401 otherwise, before the catalog or any tenant pool is touched). The
// answer keeps its per-tenant shape for the health display, but a failing tenant carries a
// fixed code, never the database error text; the detail goes to the server log. A customer
// whose module is switched off is reported as such and is not a failure. Plain /healthz
// stays open (container healthcheck, which greps for "ok").

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import { createServer } from '../src/http/server.ts'
import { TenantNotProvisionedError, type Sql, type TenantRef } from '../src/tenant-store.ts'

const SECRET = 'healthz-secret'
const T_OK: TenantRef = { id: 'aaaaaaaa-0000-4000-8000-00000000000a', slug: 'okay' }
const T_BAD: TenantRef = { id: 'bbbbbbbb-0000-4000-8000-00000000000b', slug: 'broken' }
const T_OFF: TenantRef = { id: 'cccccccc-0000-4000-8000-00000000000c', slug: 'switchedoff' }

function okSql(): Sql {
  return (() => Promise.resolve([{ c: '7' }])) as unknown as Sql
}

describe('/healthz/tenants', () => {
  let base: string
  let server: ReturnType<typeof createServer>
  const tenants: TenantRef[] = [T_OK]
  let storeCalls = 0
  let listCalls = 0
  let listFails = false

  beforeAll(async () => {
    server = createServer({
      secret: SECRET,
      routes: [],
      healthz: {
        listTenants: async () => {
          listCalls += 1
          if (listFails) throw new Error('catalog unreachable leak-marker-list')
          return tenants
        },
        storeFn: async (t) => {
          storeCalls += 1
          if (t.id === T_BAD.id) throw new Error('connect ECONNREFUSED leak-marker-host detail=leak-marker-detail')
          if (t.id === T_OFF.id) throw new TenantNotProvisionedError()
          return okSql()
        },
      },
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('without the secret: 401, no tenant data, no catalog or tenant pool access', async () => {
    storeCalls = 0
    listCalls = 0
    const res = await fetch(`${base}/healthz/tenants`)
    expect(res.status).toBe(401)
    const text = await res.text()
    expect(text).not.toContain(T_OK.id)
    expect(text).not.toContain(T_OK.slug)
    expect(storeCalls).toBe(0)
    expect(listCalls).toBe(0)
  })

  it('with a wrong secret: 401', async () => {
    const res = await fetch(`${base}/healthz/tenants`, { headers: { 'x-internal-auth': 'nope' } })
    expect(res.status).toBe(401)
  })

  it('with the secret: 200 and the per-tenant entries with their counts', async () => {
    tenants.splice(0, tenants.length, T_OK)
    const res = await fetch(`${base}/healthz/tenants`, { headers: { 'x-internal-auth': SECRET } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      success: true,
      data: [{ tenant_id: T_OK.id, tenant_slug: T_OK.slug, db_ok: true, events: 7 }],
    })
  })

  it('a switched-off customer is reported, not a failure', async () => {
    tenants.splice(0, tenants.length, T_OK, T_OFF)
    const res = await fetch(`${base}/healthz/tenants`, { headers: { 'x-internal-auth': SECRET } })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: Array<{ tenant_slug: string }> }
    expect(body.data.find((e) => e.tenant_slug === T_OFF.slug)).toMatchObject({
      db_ok: false,
      not_provisioned: true,
      error: 'tenant_not_provisioned',
    })
  })

  it('a failing tenant: 503 with a fixed code, no error text; the detail goes to the server log', async () => {
    tenants.splice(0, tenants.length, T_OK, T_BAD)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await fetch(`${base}/healthz/tenants`, { headers: { 'x-internal-auth': SECRET } })
      expect(res.status).toBe(503)
      const text = await res.text()
      expect(text).not.toMatch(/ECONNREFUSED|leak-marker/)
      const body = JSON.parse(text) as { success: boolean; data: Array<{ tenant_slug: string; db_ok: boolean; error?: string }> }
      expect(body.success).toBe(false)
      expect(body.data.find((e) => e.tenant_slug === T_BAD.slug)).toMatchObject({ db_ok: false, error: 'db_unreachable' })
      expect(spy.mock.calls.flat().join(' ')).toContain('leak-marker-detail')
    } finally {
      spy.mockRestore()
    }
  })

  it('a failing catalog listing: 503 with a fixed code, no error text', async () => {
    listFails = true
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await fetch(`${base}/healthz/tenants`, { headers: { 'x-internal-auth': SECRET } })
      expect(res.status).toBe(503)
      const text = await res.text()
      expect(text).not.toMatch(/leak-marker|catalog unreachable/)
      expect(JSON.parse(text)).toEqual({ success: false, error: 'tenant_listing_failed' })
      expect(spy.mock.calls.flat().join(' ')).toContain('leak-marker-list')
    } finally {
      listFails = false
      spy.mockRestore()
    }
  })

  it('plain /healthz stays open and keeps the marker the container healthcheck greps for', async () => {
    const res = await fetch(`${base}/healthz`)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('ok')
  })

  it('a leaf without a configured secret refuses the probe, even with an empty header', async () => {
    const bare = createServer({
      secret: undefined,
      routes: [],
      healthz: { listTenants: async () => tenants, storeFn: async () => okSql() },
    })
    await new Promise<void>((resolve) => bare.listen(0, '127.0.0.1', resolve))
    try {
      const url = `http://127.0.0.1:${(bare.address() as AddressInfo).port}/healthz/tenants`
      expect((await fetch(url)).status).toBe(401)
      expect((await fetch(url, { headers: { 'x-internal-auth': '' } })).status).toBe(401)
    } finally {
      await new Promise<void>((resolve) => bare.close(() => resolve()))
    }
  })
})
