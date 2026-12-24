// A `failed` answer of adoptKernelRoster says whether the customer is on the kernel roster: the host words its message
// by it (infra/host/lib/customer-ops.sh customer_roster_to_kernel). No database: the rollout read and the client are
// stand-ins, the failure comes through the ensureAppReader seam.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ source: 'app' }))
vi.mock('$lib/server/rollout', async (original) => ({ ...(await original<Record<string, unknown>>()), getRolloutFresh: async () => h.source }))
vi.mock('$lib/server/db', async (original) => ({ ...(await original<Record<string, unknown>>()), getDb: () => ({}) }))

import { adoptKernelRoster, type AdoptDeps } from './kernel-adoption'

const deps: AdoptDeps = {
  kc: {} as never,
  nextCommand: 'adopt-kernel-roster alpha-rat',
  ensureAppReader: async () => {
    throw new Error('no connection')
  },
}

describe('adoptKernelRoster: a failure', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('on a customer that is on the kernel roster already says so', async () => {
    h.source = 'kernel'
    expect(await adoptKernelRoster(deps)).toMatchObject({ status: 'failed', onKernel: true })
  })

  it('before the move does not', async () => {
    h.source = 'app'
    const r = await adoptKernelRoster(deps)
    expect(r.status).toBe('failed')
    expect(r).not.toHaveProperty('onKernel')
  })
})
