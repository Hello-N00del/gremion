import { describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

// The admin link on /elections/manage is built from the same Helios base the election client talks to:
// the tenant's own services.heliosUrl first, then the shared serviceEnv value, then the in-network default.

const svcEnv = vi.hoisted(() => ({ HELIOS_URL: 'http://helios-shared:8000/' }) as Record<string, string | undefined>)
vi.mock('$lib/server/env/service-env', () => ({ serviceEnv: (name: string) => svcEnv[name] }))
vi.mock('$lib/server/config', () => ({ readConfig: () => ({ elections: { tracked_uuids: ['u-1'] } }) }))

import { Role } from '$lib/auth'
import { load } from './+page.server'

const SHARED_CTX = { id: 'tid-alpha', slug: 'alpha' } as unknown as TenantContext
const OWN_CTX = {
  id: 'tid-beta',
  slug: 'beta',
  services: { heliosUrl: 'http://helios-beta:8000/' },
} as unknown as TenantContext

const locals = {
  auth: async () => ({ user: { id: 'u', roles: [Role.CouncilAdmin] } }),
} as unknown as Parameters<typeof load>[0]['locals']

async function adminUrl(ctx: TenantContext): Promise<string> {
  const data = (await runWithTenant(ctx, () => load({ locals } as Parameters<typeof load>[0]))) as { heliosAdminUrl: string }
  return data.heliosAdminUrl
}

describe('elections/manage load: heliosAdminUrl', () => {
  it('a tenant without services.heliosUrl uses the shared value', async () => {
    expect(await adminUrl(SHARED_CTX)).toBe('http://helios-shared:8000/helios')
  })

  it('a tenant with services.heliosUrl uses its own value before the shared one', async () => {
    expect(await adminUrl(OWN_CTX)).toBe('http://helios-beta:8000/helios')
  })
})
