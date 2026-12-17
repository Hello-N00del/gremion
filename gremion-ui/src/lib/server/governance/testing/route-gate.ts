// Test seams for the unit tests of the committee routes (user management, U10b): the unit project has no database, so the rollout flag is read as
// `app` (the old gate decides, as before the cutover), can() answers nothing and the shadow log is silent. A route test mocks the three modules with
// these factories and still exercises the legacy gate. Test code only.
export const rolloutAsApp = (actual: Record<string, unknown>) => ({ ...actual, getRollout: async () => 'app', getRolloutFresh: async () => 'app' })
export const rolloutAsKernel = (actual: Record<string, unknown>) => ({ ...actual, getRollout: async () => 'kernel', getRolloutFresh: async () => 'kernel' })
export const canNothing = () => ({
  canStrict: async () => false,
  can: async () => false,
  isVoting: async () => false,
  holdsOffice: async () => false,
})
export const shadowSilent = (actual: Record<string, unknown>) => ({ ...actual, shadowLog: async () => {}, reportOnce: () => {} })

/**
 * The committee writer (roster/unit-writer.ts) as the create routes' unit tests see it: it calls the test's own `createOrgUnit(tx, data)` double
 * (the assertions of these tests are written against that call) and then runs the work that pairs with the anchor (`inAnchorTx`), like the real one.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Double = (...args: any[]) => unknown
export const committeeWriterMock = (
  createOrgUnit: Double,
  deleteOrgUnit: Double,
  tx: unknown = {},
) => ({
  createCommittee: async (data: unknown, opts?: { inAnchorTx?: (tx: unknown, unit: unknown) => Promise<void> }) => {
    const unit = await createOrgUnit(tx, data)
    await opts?.inAnchorTx?.(tx, unit)
    return unit
  },
  deleteCommittee: async (id: string) => {
    await deleteOrgUnit(id)
  },
})
