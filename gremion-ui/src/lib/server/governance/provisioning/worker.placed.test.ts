// The worker's check before it carries a queued removal out, by the same definition of "placed" as the pass that takes
// people out (placed.ts): a live membership closes the row, an office or a later date makes it wait. Wiring only, without a database: the reads themselves are
// proven on a real database in reconcile-removals.kernel.integration.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  source: 'kernel' as 'app' | 'kernel',
  /** subjects with a live membership */
  live: new Set<string>(),
  /** subjects with a membership that is live or still to start */
  open: new Set<string>(),
  /** subjects placed by an office */
  offices: new Set<string>(),
  readFails: false,
  ops: [] as { id: string; org_unit_id: string; user_keycloak_id: string; subsystem: string }[],
  marked: [] as string[],
}))

vi.mock('node-cron', () => ({ default: { schedule: vi.fn() } }))
vi.mock('$lib/server/tenant/worker-fleet', () => ({ forEachActiveTenant: vi.fn() }))
vi.mock('$lib/server/tenant/context', () => ({ requireTenant: () => ({ id: 't' }) }))
vi.mock('../../rollout', () => ({ getRollout: async () => state.source, getRolloutFresh: async () => state.source }))
vi.mock('../../roster/read', () => ({
  kernelOrgUnitIdsWithOfficesForUser: async (subject: string) => {
    if (state.readFails) throw new Error('idt unreachable')
    return state.offices.has(subject) ? ['unit'] : []
  },
}))
vi.mock('../../roster/kernel-read', () => ({
  kernelRead: async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(async (_strings: TemplateStringsArray, _unit: string, subjects: string[]) =>
      subjects.filter((s) => state.open.has(s)).map((subject) => ({ subject }))),
}))
vi.mock('../org-units-db', () => ({ isMemberOf: async (_unit: string, subject: string) => state.live.has(subject) }))
vi.mock('./ledger', () => ({ getResource: async () => ({ external_id: '!room' }), listDueOrgUnitIds: async () => [] }))
vi.mock('./member-ops', () => ({
  listDueMemberOps: async () => state.ops,
  markMemberOpOk: async (id: string) => { state.marked.push(`ok ${id}`) },
  markMemberOpFailed: async (id: string) => { state.marked.push(`failed ${id}`) },
  postponeMemberOp: async (id: string) => { state.marked.push(`wait ${id}`) },
}))
vi.mock('./mutex', () => ({ withUnitLock: async (_id: string, fn: () => Promise<unknown>) => fn() }))
vi.mock('./orchestrator', () => ({ defaultAdapters: () => ({}), provisionOrgUnit: vi.fn() }))
vi.mock('./reconcile-removals', () => ({ reconcileRemovalsTick: vi.fn(async () => []) }))

const { drainDueMemberOps } = await import('./worker')

async function drain(subject: string): Promise<string[]> {
  state.ops = [{ id: 'op', org_unit_id: 'unit', user_keycloak_id: subject, subsystem: 'matrix' }]
  const removed: string[] = []
  await drainDueMemberOps({ matrix: { removeMember: async (_e: string, s: string) => { removed.push(s) } } } as never)
  return removed
}

beforeEach(() => {
  state.source = 'kernel'
  state.readFails = false
  state.marked.length = 0
  for (const set of [state.live, state.open, state.offices]) set.clear()
})

describe('drainDueMemberOps: who is still placed keeps the access', () => {
  it('closes the row without a call for a person with a live membership', async () => {
    state.live.add('member')
    expect(await drain('member')).toEqual([])
    expect(state.marked).toEqual(['ok op'])
  })

  // nothing else is sure to start the removal again when the office ends, so the row is not closed
  it('keeps the row, without a call, while only an office places the person', async () => {
    state.offices.add('officer')
    expect(await drain('officer')).toEqual([])
    expect(state.marked).toEqual(['wait op'])
  })

  it('keeps the row, without a call, while only a membership still to start places the person', async () => {
    state.open.add('later')
    expect(await drain('later')).toEqual([])
    expect(state.marked).toEqual(['wait op'])
  })

  it('carries the removal out for a person who is placed in none of these ways', async () => {
    expect(await drain('gone')).toEqual(['gone'])
    expect(state.marked).toEqual(['ok op'])
  })

  it('a roster that cannot be read neither removes nor closes the row', async () => {
    state.readFails = true
    expect(await drain('unknown')).toEqual([])
    expect(state.marked).toEqual(['failed op'])
  })

  it('in app mode only the roster row counts: the kernel model is not asked', async () => {
    state.source = 'app'
    state.offices.add('gone')
    state.open.add('gone')
    expect(await drain('gone')).toEqual(['gone'])
  })
})
