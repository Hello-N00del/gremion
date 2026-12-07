import { describe, expect, it, vi } from 'vitest'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

// The Matrix base URL a route talks to resolves like every other service endpoint: the tenant's own
// services.matrixUrl first, then the deployment-wide serviceEnv value, then the in-network default. Routes
// call this one helper instead of reading serviceEnv('MATRIX_URL') themselves.

const svcEnv = vi.hoisted(() => ({ MATRIX_URL: 'http://matrix-shared:8008/', SYNAPSE_SERVER_NAME: 'shared.example.org' }) as Record<string, string | undefined>)
vi.mock('$lib/server/env/service-env', () => ({ serviceEnv: (name: string) => svcEnv[name] }))

import { matrixBaseUrl, matrixServerName } from './matrix-endpoint'

const SHARED_CTX = { id: 'tid-alpha', slug: 'alpha' } as unknown as TenantContext
const OWN_CTX = {
  id: 'tid-beta',
  slug: 'beta',
  services: { matrixUrl: 'http://matrix-beta:8008//', synapseServerName: 'beta.example.org' },
} as unknown as TenantContext

describe('matrixBaseUrl', () => {
  it('a tenant without services.matrixUrl uses the shared value, trailing slash removed', () => {
    expect(runWithTenant(SHARED_CTX, () => matrixBaseUrl())).toBe('http://matrix-shared:8008')
  })

  it('a tenant with services.matrixUrl uses its own value before the shared one', () => {
    expect(runWithTenant(OWN_CTX, () => matrixBaseUrl())).toBe('http://matrix-beta:8008/')
  })

  it('falls back to the in-network default when neither tier is set', () => {
    const saved = svcEnv.MATRIX_URL
    delete svcEnv.MATRIX_URL
    try {
      expect(runWithTenant(SHARED_CTX, () => matrixBaseUrl())).toBe('http://matrix:8008')
    } finally {
      svcEnv.MATRIX_URL = saved
    }
  })

  it('fails closed outside a tenant scope', () => {
    expect(() => matrixBaseUrl()).toThrow(/outside runWithTenant/)
  })
})

describe('matrixServerName', () => {
  it('a tenant without services.synapseServerName uses the shared value', () => {
    expect(runWithTenant(SHARED_CTX, () => matrixServerName())).toBe('shared.example.org')
  })

  it('a tenant with services.synapseServerName uses its own value before the shared one', () => {
    expect(runWithTenant(OWN_CTX, () => matrixServerName())).toBe('beta.example.org')
  })

  it('falls back to localhost when neither tier is set', () => {
    const saved = svcEnv.SYNAPSE_SERVER_NAME
    delete svcEnv.SYNAPSE_SERVER_NAME
    try {
      expect(runWithTenant(SHARED_CTX, () => matrixServerName())).toBe('localhost')
    } finally {
      svcEnv.SYNAPSE_SERVER_NAME = saved
    }
  })
})
