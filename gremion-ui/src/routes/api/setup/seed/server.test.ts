import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { GremionBlueprint } from '$lib/server/seed/org-blueprint'

// P2.3 (#202) T3 — the seed route must feed the CURRENT tenant ITS OWN blueprint
// (resolved from the registry row's blueprint_ref) instead of the hardcoded
// StuRa blueprint. These tests mock the tenant-resolution + seed seams so the
// selection is asserted without a live DB / KC.
const hoisted = vi.hoisted(() => ({
  seedToken: undefined as string | undefined,
  orgUnits: [] as unknown[],
  tenantSlug: 'default',
  blueprintRef: 'STURA_BLUEPRINT@1',
  runSeed: vi.fn(async (_bp: GremionBlueprint) => ({ ok: true })),
}))

vi.mock('$env/dynamic/private', () => ({
  env: {
    get SEED_TOKEN() {
      return hoisted.seedToken
    },
  },
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: async () => hoisted.orgUnits }))
vi.mock('$lib/server/seed/seed', () => ({ runSeed: hoisted.runSeed }))
vi.mock('$lib/server/tenant/context', () => ({
  getTenant: () => ({ slug: hoisted.tenantSlug }),
  // #257-4: requireSetupRateLimit (now applied to /seed) keys buckets by tenant.
  currentTenantId: () => hoisted.tenantSlug,
}))
vi.mock('$lib/server/tenant/registry', () => ({
  getTenantBySlug: async (slug: string) =>
    slug === hoisted.tenantSlug ? { slug, blueprintRef: hoisted.blueprintRef } : null,
}))

import { POST } from './+server'
import { STURA_BLUEPRINT } from '$lib/server/seed/stura-fixture'
import { DEFAULT_BLUEPRINT_REF } from '$lib/server/seed/blueprint-registry'
import { MUNICIPAL_BLUEPRINT } from '$lib/server/seed/municipal-fixture'
import { __resetRateLimits } from '$lib/server/rate-limit'

function call(token: string | null) {
  const headers = new Headers()
  if (token !== null) headers.set('x-seed-token', token)
  const request = new Request('http://localhost/api/setup/seed', { method: 'POST', headers })
  return POST({ request } as never)
}

beforeEach(() => {
  hoisted.seedToken = undefined
  hoisted.orgUnits = []
  hoisted.tenantSlug = 'default'
  hoisted.blueprintRef = 'STURA_BLUEPRINT@1'
  hoisted.runSeed.mockClear()
  // #257-4: clear the per-IP setup rate-limit buckets so the 5/hour cap does not
  // bleed across cases (each test issues fresh requests).
  __resetRateLimits()
})

describe('POST /api/setup/seed — token guard', () => {
  it('rejects a request with no seed token', async () => {
    await expect(call(null)).rejects.toMatchObject({ status: 403 })
  })

  it('rejects a request with a wrong seed token', async () => {
    hoisted.seedToken = 'right'
    await expect(call('definitely-wrong')).rejects.toMatchObject({ status: 403 })
  })
})

describe('POST /api/setup/seed — blueprint selection (T3)', () => {
  it('seeds the StuRa blueprint for the default tenant', async () => {
    hoisted.seedToken = 'test-seed-token'
    await call('test-seed-token')
    expect(hoisted.runSeed).toHaveBeenCalledTimes(1)
    // served from verticals/stura data: the org tree, not the fixture people
    const seeded = hoisted.runSeed.mock.calls[0][0] as GremionBlueprint
    expect(seeded.orgUnits).toEqual(STURA_BLUEPRINT.orgUnits)
    expect(seeded.roles).toEqual(STURA_BLUEPRINT.roles)
  })

  it('seeds the neutral kernel blueprint when the tenant carries the default ref', async () => {
    hoisted.seedToken = 'test-seed-token'
    hoisted.blueprintRef = DEFAULT_BLUEPRINT_REF
    await call('test-seed-token')
    const seeded = hoisted.runSeed.mock.calls[0][0] as GremionBlueprint
    expect(seeded.orgUnits.map((u) => u.key)).toEqual(['council'])
    expect(seeded.users).toEqual([])
  })

  it('seeds the MUNICIPAL blueprint when the resolved tenant carries MUNICIPAL_BLUEPRINT@1', async () => {
    hoisted.seedToken = 'test-seed-token'
    hoisted.tenantSlug = 'musterstadt'
    hoisted.blueprintRef = 'MUNICIPAL_BLUEPRINT@1'
    await call('test-seed-token')
    expect(hoisted.runSeed).toHaveBeenCalledTimes(1)
    // served from verticals/municipal data: the org tree and Fraktionen, not the fixture people
    const seeded = hoisted.runSeed.mock.calls[0][0] as GremionBlueprint
    expect(seeded.orgUnits).toEqual(MUNICIPAL_BLUEPRINT.orgUnits)
    expect(seeded.demoSeeder).toBe('municipal')
    expect(seeded.users).toEqual([])
    expect(seeded.memberships).toEqual([])
  })

  it('refuses on an already-seeded database (org_units not empty)', async () => {
    hoisted.seedToken = 'test-seed-token'
    hoisted.orgUnits = [{ id: 'x' }]
    await expect(call('test-seed-token')).rejects.toMatchObject({ status: 409 })
    expect(hoisted.runSeed).not.toHaveBeenCalled()
  })
})

describe('POST /api/setup/seed — a kernel model that is not ready (user management)', () => {
  it.each(['catalogue_not_synced', 'kinds_missing'])('answers 409 with the code %s and nothing else of the refusal', async (code) => {
    hoisted.seedToken = 'test-seed-token'
    hoisted.runSeed.mockRejectedValueOnce(Object.assign(new Error('the rights catalogue is not synced into this customer: no active idt.role row for council_admin'), { name: 'RosterPreconditionError', code }))
    const err = await Promise.resolve(call('test-seed-token')).catch((e: unknown) => e)
    expect(err).toMatchObject({ status: 409 })
    const body = String((err as { body?: { message?: string } }).body?.message ?? '')
    expect(body).toContain(code)
    expect(body).not.toContain('council_admin')
  })

  it('any other failure stays a 500 without detail', async () => {
    hoisted.seedToken = 'test-seed-token'
    hoisted.runSeed.mockRejectedValueOnce(new Error('connection to db.example refused'))
    const err = await Promise.resolve(call('test-seed-token')).catch((e: unknown) => e)
    expect(err).toMatchObject({ status: 500 })
    expect(JSON.stringify(err)).not.toContain('db.example')
  })
})
