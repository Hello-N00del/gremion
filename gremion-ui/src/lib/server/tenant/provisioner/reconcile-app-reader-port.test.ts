// User management (U3): the `kernel-app-reader` check of `reconcile` reads the app role's explicit grants on the
// kernel model (idt.*) and repairs them. The real grants and the scan are proven against a real server in
// packages/tenant-store/test/integration/kernel-app-reader.test.ts; this file pins that the check is wired to the
// tenant-id forms of tenant-store (the ones that open the customer's kernel database as the server's admin) and
// that it is one of the re-ensure checks, so a plain reconcile reports the drift and --apply repairs it.
import { describe, expect, it, vi } from 'vitest'
import type { ModuleServer } from '@gremion/tenant-store/lifecycle'

const lifecycle = vi.hoisted(() => ({
  kernelAppReaderProblemsFor: vi.fn(async (): Promise<string[]> => []),
  ensureKernelAppReaderFor: vi.fn(async () => ({ absent: [] as string[] })),
  ensureKernelPurgerAccess: vi.fn(),
  kernelPurgerAccessProblems: vi.fn(),
}))
vi.mock('@gremion/tenant-store/lifecycle', () => lifecycle)

import { kernelAppReaderPort, reconcileKernelAppReader } from './reconcile-reensure'
import type { ReconcileReport } from './reconcile'

const server = {} as ModuleServer
const appPassword = () => 'app-pw'
const GREEN: ReconcileReport = { realm: 'r', ok: true, checks: [], applied: [], repairHost: [] }

describe('the kernel-app-reader check', () => {
  it('problems() is the scan of this customer with its app login, repair() is the ensure of this customer', async () => {
    lifecycle.kernelAppReaderProblemsFor.mockResolvedValueOnce(['idt.membership: k_x_app lacks SELECT'])
    expect(await kernelAppReaderPort(server, 'tenant-x', appPassword).problems()).toEqual(['idt.membership: k_x_app lacks SELECT'])
    expect(lifecycle.kernelAppReaderProblemsFor).toHaveBeenCalledWith(server, 'tenant-x', { appPassword })
    await kernelAppReaderPort(server, 'tenant-x', appPassword).repair()
    expect(lifecycle.ensureKernelAppReaderFor).toHaveBeenCalledWith(server, 'tenant-x')
  })

  it('verify reports the drift without repairing; apply repairs once and reads again', async () => {
    lifecycle.ensureKernelAppReaderFor.mockClear()
    lifecycle.kernelAppReaderProblemsFor.mockReset()
    lifecycle.kernelAppReaderProblemsFor.mockResolvedValue(['idt.person: k_x_app lacks SELECT'])
    const verify = await reconcileKernelAppReader(GREEN, server, 't', true, appPassword)
    expect(verify.ok).toBe(false)
    expect(verify.checks.at(-1)).toMatchObject({ name: 'kernel-app-reader', ok: false })
    expect(lifecycle.ensureKernelAppReaderFor).not.toHaveBeenCalled()

    lifecycle.kernelAppReaderProblemsFor.mockReset()
    lifecycle.kernelAppReaderProblemsFor.mockResolvedValueOnce(['idt.person: k_x_app lacks SELECT']).mockResolvedValueOnce([])
    const apply = await reconcileKernelAppReader(GREEN, server, 't', false, appPassword)
    expect(apply.ok).toBe(true)
    expect(apply.applied).toEqual(['kernel-app-reader'])
    expect(lifecycle.ensureKernelAppReaderFor).toHaveBeenCalledTimes(1)
  })
})
