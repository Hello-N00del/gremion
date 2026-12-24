import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

// SynapseAdminClient.isAccountActive: whether a chat account exists and is not deactivated
// (GET /_synapse/admin/v2/users/<user_id>, read only).
vi.mock('$lib/server/env/service-env', async () => {
  const { env } = await import('$env/dynamic/private')
  return { serviceEnv: (name: string) => (env as Record<string, string | undefined>)[name] }
})
vi.mock('$env/dynamic/private', () => ({
  env: { MATRIX_URL: 'http://matrix.test:8008', SYNAPSE_ADMIN_TOKEN: 'admin-token', SYNAPSE_SERVER_NAME: 'matrix.test' },
}))

import { getSynapseAdmin, __resetSynapseAdminForTests } from './synapse-admin'

const CTX = { id: 'tid-active', slug: 'active' } as unknown as TenantContext
const USER = '@max/muster+x:matrix.test'

describe('SynapseAdminClient.isAccountActive', () => {
  let calls: { url: string; method: string; body: unknown; auth: string }[]

  function stub(status: number, body: unknown = {}) {
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({
        url: String(url),
        method: String(init.method),
        body: init.body,
        auth: (init.headers as Record<string, string>).Authorization,
      })
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    })
  }
  const isActive = () => runWithTenant(CTX, () => getSynapseAdmin().isAccountActive(USER))

  beforeEach(() => {
    calls = []
    __resetSynapseAdminForTests()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reads the account with one GET, the id encoded and no body', async () => {
    stub(200, { name: USER, deactivated: false })

    expect(await isActive()).toBe(true)
    expect(calls).toEqual([
      {
        url: 'http://matrix.test:8008/_synapse/admin/v2/users/' + encodeURIComponent(USER),
        method: 'GET',
        body: undefined,
        auth: 'Bearer admin-token',
      },
    ])
  })

  it.each([
    ['true', { deactivated: true }],
    ['missing', { name: USER }],
    ['the text "false"', { deactivated: 'false' }],
    ['the number 0', { deactivated: 0 }],
  ])('is not active when deactivated is %s', async (_name, body) => {
    stub(200, body)

    expect(await isActive()).toBe(false)
  })

  it('an unknown account (404) is not active, and nothing is created', async () => {
    stub(404, { errcode: 'M_NOT_FOUND', error: 'User not found' })

    expect(await isActive()).toBe(false)
    expect(calls.map((c) => c.method)).toEqual(['GET'])
  })

  it.each([403, 500])('throws on %i', async (status) => {
    stub(status, { errcode: 'M_UNKNOWN', error: 'no' })

    await expect(isActive()).rejects.toMatchObject({ status })
  })
})
