// What the committee delete logs when the removal rows cannot be made due after the archive: the class and the code of
// the cause, so an operator can tell a lost connection from a schema error, and never its message.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ activate: vi.fn(), deprovision: vi.fn(), anchor: vi.fn(), owed: vi.fn(async (): Promise<string[]> => []) }))

vi.mock('$lib/server/db', () => ({
  getDb: () => ({ begin: async (fn: (tx: unknown) => unknown) => fn(Object.assign(async () => [{ id: 'unit' }], { savepoint: async (probe: (sp: unknown) => unknown) => probe({}) })) }),
}))
vi.mock('./org-units-db', () => ({ deleteOrgUnitAnchor: h.anchor }))
vi.mock('./org-unit-dependents', () => ({
  describeOrgUnitDependents: () => null,
  getOrgUnitDependents: async () => ({}),
  isForeignKeyViolation: () => false,
  orgUnitStillReferenced: () => 'still referenced',
}))
vi.mock('./provisioning/orchestrator', () => ({ deprovisionOrgUnit: h.deprovision }))
vi.mock('./provisioning/ledger', () => ({ getResources: async () => [{ subsystem: 'matrix', external_id: 'ext' }] }))
vi.mock('./provisioning/member-remove-guard', () => ({
  activateRemoveOps: h.activate,
  dropRemoveOps: async () => {},
  enqueueDormantRemoveOps: async () => ['row-1'],
  isProvenRefusal: () => false,
  openRemovalSubjects: h.owed,
}))
vi.mock('../roster/cutover-lock', () => ({
  setRosterWriter: async () => {},
  withRosterWriteLock: async (_tx: unknown, fn: (source: string) => unknown) => fn('kernel'),
}))
vi.mock('../roster/unit-writer', () => ({
  archiveCommitteeInKernel: async () => {},
  prepareKernelDelete: async () => ({ subjects: ['subject'] }),
}))

import { deleteCommitteeInKernel } from './committee-delete'

describe('an activation that fails after the archive', () => {
  it('is logged with its cause class and code, and the error of the delete stays the one that is thrown', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.deprovision.mockRejectedValue(new Error('the teardown failed'))
    h.activate.mockRejectedValue(Object.assign(new TypeError('connection for subject lost'), { code: '08006' }))
    await expect(deleteCommitteeInKernel('unit', {} as never)).rejects.toThrow('the teardown failed')
    expect(h.activate).toHaveBeenCalledWith(['row-1'])
    expect(log.mock.calls).toEqual([['[committee-delete] the removal rows could not be made due after the archive (code activate_failed, TypeError 08006); they wake up on their own']])
    log.mockRestore()
  })
})

describe('the teardown of the kernel delete', () => {
  it('is given the people the archive ends and the open transaction, and reports what it kept', async () => {
    h.deprovision.mockResolvedValue({ subsystems: [{ subsystem: 'matrix', status: 'ok', kept: true }, { subsystem: 'keycloak', status: 'ok' }] })
    const kept: string[] = []
    await expect(deleteCommitteeInKernel('unit', {} as never, kept as never)).resolves.toBeNull()
    expect(h.deprovision).toHaveBeenCalledWith('unit', undefined, expect.any(Array), { tx: expect.any(Function), ended: ['subject'] })
    expect(kept).toEqual(['matrix'])
  })

  // a repeat after a failed teardown: the earlier archive ended the seats, so only the open removal rows name the people
  it('is given the people of the open removal rows too, read before the unit row goes', async () => {
    h.anchor.mockClear()
    h.deprovision.mockResolvedValue({ subsystems: [] })
    h.owed.mockResolvedValueOnce(['earlier-person'])
    await expect(deleteCommitteeInKernel('unit', {} as never)).resolves.toBeNull()
    expect(h.deprovision).toHaveBeenLastCalledWith('unit', undefined, expect.any(Array), { tx: expect.any(Function), ended: ['subject', 'earlier-person'] })
    expect(h.owed).toHaveBeenLastCalledWith('unit', expect.any(Function))
    // the probe delete, then the read, then the real delete
    expect(h.owed.mock.invocationCallOrder.at(-1)!).toBeLessThan(h.anchor.mock.invocationCallOrder.at(-1)!)
  })
})
