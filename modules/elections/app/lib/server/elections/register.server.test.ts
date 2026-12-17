// @vitest-environment node
// TRD-196: the elections module registers its erasure hook at server init (next to
// its tenant-evict hook).
// Module Karenz (phase 2, Task 14): and its Karenz participant, its election-results extractor and, while
// Helios offers no pause, the switch-off guard.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  erasure: [] as { moduleId: string }[],
  evict: [] as unknown[],
  participants: [] as unknown[],
  extractors: [] as unknown[],
  guards: [] as Array<[string, unknown]>,
  providers: new Map<string, (arg: string) => Promise<string | null>>(),
  findByHeliosUuid: vi.fn(),
}))
vi.mock('$lib/server/modules/runtime-registry', () => ({
  registerErasureHook: (hook: { moduleId: string }) => h.erasure.push(hook),
  registerTenantEvictHook: (fn: unknown) => h.evict.push(fn),
  registerDataProvider: (key: string, fn: (arg: string) => Promise<string | null>) => h.providers.set(key, fn),
}))
vi.mock('$lib/server/module-karenz/participants', async (orig) => ({
  ...(await orig<typeof import('$lib/server/module-karenz/participants')>()),
  registerKarenzParticipant: (p: unknown) => h.participants.push(p),
}))
vi.mock('$lib/server/module-karenz/retained/extractors', async (orig) => ({
  ...(await orig<typeof import('$lib/server/module-karenz/retained/extractors')>()),
  registerRetentionExtractor: (e: unknown) => h.extractors.push(e),
}))
vi.mock('$lib/server/module-switch/guards', () => ({
  registerSwitchOffGuard: (id: string, g: unknown) => h.guards.push([id, g]),
}))
vi.mock('./helios-client', async (orig) => ({ ...(await orig<typeof import('./helios-client')>()), evictHeliosSession: vi.fn() }))
vi.mock('./election-db', () => ({ ElectionDb: { findByHeliosUuid: h.findByHeliosUuid } }))
vi.mock('$lib/server/tenant/context', () => ({ runWithTenant: vi.fn() }))

await import('./register.server')

describe('elections register.server', () => {
  it('registers the elections erasure hook and keeps the evict hook', async () => {
    const { electionsErasureHook } = await import('./erasure')
    expect(h.erasure).toEqual([electionsErasureHook])
    expect(h.evict).toHaveLength(1)
  })

  it('answers the committee API which unit a Helios election belongs to (null when it is unknown)', async () => {
    const provider = h.providers.get('elections:org-unit-of-election')!
    h.findByHeliosUuid.mockResolvedValueOnce({ org_unit_id: '00000000-0000-4000-8000-0000000000a1' })
    expect(await provider('helios-1')).toBe('00000000-0000-4000-8000-0000000000a1')
    h.findByHeliosUuid.mockResolvedValueOnce(null)
    expect(await provider('helios-2')).toBeNull()
  })

  it('registers the Karenz participant and the election-results extractor', async () => {
    const { electionsKarenz, electionResultsExtractor } = await import('./karenz')
    expect(h.participants).toEqual([electionsKarenz])
    expect(h.extractors).toEqual([electionResultsExtractor])
  })

  it('registers the switch-off guard while the pause port is unsupported', async () => {
    const { electionsSwitchOffGuard } = await import('./karenz')
    const { heliosPause } = await import('./helios-pause')
    expect(heliosPause().mode).toBe('unsupported')
    expect(h.guards).toEqual([['elections', electionsSwitchOffGuard]])
  })

  it('registers the switch-off guard when the mode says extend but nothing implements the pause', async () => {
    h.guards.length = 0
    vi.resetModules()
    vi.doMock('./helios-pause', async (orig) => {
      const real = await orig<typeof import('./helios-pause')>()
      return { ...real, heliosPause: () => real.heliosPause('extend') }
    })
    try {
      await import('./register.server')
      const { electionsSwitchOffGuard } = await import('./karenz')
      expect(h.guards).toEqual([['elections', electionsSwitchOffGuard]])
    } finally {
      vi.doUnmock('./helios-pause')
    }
  })
})
