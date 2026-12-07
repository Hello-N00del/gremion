import { afterEach, describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

// The Synapse admin token is a shared-service credential: both admin clients read it through the
// serviceEnv seam (the name is in SERVICE_ENDPOINT_NAMES), so a tenant without its own token reference
// authenticates with the deployment-wide value that seam serves.
const SEAM_TOKEN = 'seam-admin-token'

vi.mock('$env/dynamic/private', () => ({
  env: { SYNAPSE_ADMIN_TOKEN: 'direct-env-token', SYNAPSE_ADMIN_BOT_USER_ID: '@bot:matrix.test' },
}))
vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) =>
    ({ MATRIX_URL: 'http://matrix.test:8008', SYNAPSE_SERVER_NAME: 'matrix.test', SYNAPSE_ADMIN_TOKEN: SEAM_TOKEN })[name],
}))

import { getSynapseAdmin } from './synapse-admin'
import { getMatrixClient } from './matrix-client'

const ctx = (id: string) => ({ id, slug: id }) as unknown as TenantContext

let seen: { url: string; auth: string }[] = []
function stubFetch() {
  seen = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), auth: (init.headers as Record<string, string>).Authorization })
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('Synapse admin token resolution', () => {
  it('getSynapseAdmin authenticates with the value the serviceEnv seam serves', async () => {
    stubFetch()
    await runWithTenant(ctx('tid-admin-token'), () => getSynapseAdmin().makeRoomAdmin('!r:matrix.test', '@u:matrix.test'))
    expect(seen).toHaveLength(1)
    expect(seen[0].auth).toBe(`Bearer ${SEAM_TOKEN}`)
  })

  it('getMatrixClient authenticates with the value the serviceEnv seam serves', async () => {
    stubFetch()
    await runWithTenant(ctx('tid-client-token'), () => getMatrixClient().deleteRoomAlias('#a:matrix.test'))
    expect(seen).toHaveLength(1)
    expect(seen[0].auth).toBe(`Bearer ${SEAM_TOKEN}`)
  })
})
