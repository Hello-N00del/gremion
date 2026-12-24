// A removal that meets an office: the real removeMember, pass, worker and placed.ts over an in-memory roster, outbox and
// outside world. Whoever an office still places keeps what has not been taken yet, and nothing of it is left once the
// office has ended. The SQL behind the stores is proven in the integration suites.
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface Row {
  id: string; org_unit_id: string; user_keycloak_id: string; subsystem: string
  status: string; first_failed_at: string | null; next: number; updated_at: string
}

const s = vi.hoisted(() => ({
  now: 0,
  ids: 0,
  live: new Set<string>(),
  offices: new Set<string>(),
  ended: new Set<string>(),
  lastEnd: null as Date | null,
  held: { keycloak: new Set<string>(), matrix: new Set<string>(), nextcloud: new Set<string>() } as Record<string, Set<string>>,
  down: new Set<string>(),
  rows: [] as Row[],
}))
const iso = () => new Date(s.now).toISOString()
const row = (id: string) => s.rows.find((r) => r.id === id)!

vi.mock('node-cron', () => ({ default: { schedule: vi.fn() } }))
vi.mock('$lib/server/db', () => ({ getDb: () => Object.assign(async () => [{ org_unit_id: 'unit' }], {}) }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: async () => {} }))
vi.mock('$lib/server/tenant/context', () => ({ requireTenant: () => ({ id: 't' }) }))
vi.mock('$lib/server/tenant/worker-fleet', () => ({ forEachActiveTenant: vi.fn() }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: () => null }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ buildModuleProvisioningSubsystems: () => ({}) }))
vi.mock('../../config', () => ({ readConfig: () => ({ modules: {} }) }))
vi.mock('../../module-gate', () => ({ effectiveModulesForCurrentTenant: async () => undefined, enqueueModulesForCurrentTenant: async () => undefined }))
vi.mock('../../roster/cutover-lock', () => ({ setRosterWriter: vi.fn(), takeRosterLock: vi.fn(), withRosterWriteLock: vi.fn() }))
vi.mock('../../roster/realm-projection', () => ({ ProjectionError: class extends Error {}, projectRealmRoles: vi.fn() }))
vi.mock('../../roster/system-writer', () => ({ kernelWrite: vi.fn(), systemWriter: vi.fn() }))
vi.mock('./subsystems/keycloak', () => ({ createKeycloakSubsystem: vi.fn() }))
vi.mock('../../rollout', () => ({ getRollout: async () => 'kernel', getRolloutFresh: async () => 'kernel' }))
vi.mock('../../roster/ids', () => ({ unitIdFor: async () => 'k-unit', personIdOf: async () => 'k-person' }))
vi.mock('../../roster/read', () => ({
  kernelAllOrgUnitIdsForUser: async () => ['unit'],
  kernelOrgUnitIdsWithOfficesForUser: async (x: string) => (s.live.has(x) || s.offices.has(x) ? ['unit'] : []),
  kernelRosterFacts: async () => ({ members: [...s.live].map((userId) => ({ userId })), holders: [...s.offices].map((userId) => ({ userId })) }),
}))
vi.mock('../../roster/kernel-read', () => ({
  kernelRead: async (fn: (tx: unknown) => Promise<unknown>) =>
    fn(async (strings: TemplateStringsArray, ...args: unknown[]) => {
      const sql = strings.join(' ')
      if (sql.includes('max(greatest')) return [{ ended_at: s.lastEnd }]
      const from = sql.includes('m.ended_at IS NULL OR') ? s.live : s.ended
      return (args[1] as string[]).filter((x) => from.has(x)).map((subject) => ({ subject }))
    }),
}))
vi.mock('../org-units-db', () => ({
  isMemberOf: async (_u: string, x: string) => s.live.has(x),
  getOrgUnit: async () => ({ id: 'unit' }),
  removeOrgUnitMember: async (_u: string, x: string) => { s.live.delete(x); s.ended.add(x); s.lastEnd = new Date(s.now) },
}))
const resources = ['keycloak', 'matrix', 'nextcloud'].map((subsystem) => ({ subsystem, status: 'ok', external_id: subsystem, last_error: null }))
vi.mock('./ledger', () => ({
  GIVE_UP_AFTER_SECONDS: 86400,
  getResources: async () => resources,
  getResource: async (_u: string, x: string) => resources.find((r) => r.subsystem === x),
  markResourceFailed: vi.fn(),
  listDueOrgUnitIds: async () => [],
}))
vi.mock('./mutex', () => ({ withUnitLock: async (_id: string, fn: () => Promise<unknown>) => fn() }))
vi.mock('./member-ops', () => ({
  getMemberOps: async () => s.rows,
  listDueMemberOps: async () =>
    s.rows.filter((r) => r.status !== 'ok' && r.next <= s.now && (r.first_failed_at === null || s.now - Date.parse(r.first_failed_at) < 86400_000)),
  markMemberOpOk: async (id: string) => { Object.assign(row(id), { status: 'ok', updated_at: iso() }) },
  markMemberOpFailed: async (id: string) => { const r = row(id); Object.assign(r, { status: 'failed', first_failed_at: r.first_failed_at ?? iso(), next: s.now + 60_000 }) },
  postponeMemberOp: async (id: string) => { Object.assign(row(id), { first_failed_at: null, next: s.now + 3600_000 }) },
  reviveGivenUpRemoveOps: async () => [],
}))
vi.mock('./member-remove-guard', () => {
  return {
    isProvenRefusal: () => false,
    dropRemoveOps: async (ids: string[]) => { s.rows = s.rows.filter((r) => !ids.includes(r.id)) },
    activateRemoveOps: async (ids: string[]) => { for (const r of s.rows) if (ids.includes(r.id)) r.next = 0 },
    enqueueDormantRemoveOps: async (unit: string, subject: string, subsystems: string[]) =>
      subsystems.map((subsystem) => {
        const id = `r${++s.ids}`
        s.rows.push({ id, org_unit_id: unit, user_keycloak_id: subject, subsystem, status: 'pending', first_failed_at: null, next: s.now + 300_000, updated_at: iso() })
        return id
      }),
  }
})

const { removeMember } = await import('./orchestrator')
const { provisionDuePending, drainDueMemberOps } = await import('./worker')
const { reconcileRemovals } = await import('./reconcile-removals')

const outside = (name: string) => ({
  addMember: async (_e: string, x: string) => { s.held[name]!.add(x) },
  removeMember: async (_e: string, x: string) => {
    if (s.down.has(name)) throw new Error(`${name} down`)
    s.held[name]!.delete(x)
  },
})
const adapters = { keycloak: outside('keycloak'), matrix: outside('matrix'), nextcloud: outside('nextcloud') } as never
const kc = { getGroupMembers: async () => [...s.held.keycloak!].map((id) => ({ id })) } as never
const holds = () => Object.keys(s.held).filter((name) => s.held[name]!.has('a'))
/** Worker ticks, ten minutes apart. */
async function hours(n: number): Promise<void> {
  for (let i = 0; i < n * 6; i++) {
    s.now += 600_000
    await provisionDuePending(adapters, kc)
  }
}
function endOffice(): void {
  s.offices.delete('a')
  s.lastEnd = new Date(s.now)
}

beforeEach(() => {
  s.now = Date.now()
  s.rows = []
  s.lastEnd = null
  for (const set of [s.live, s.offices, s.ended, s.down, ...Object.values(s.held)]) set.clear()
  for (const set of Object.values(s.held)) set.add('a')
})

describe('a removal that meets an office', () => {
  it('a call the removal of a member missed is made once their office has ended', async () => {
    s.live.add('a')
    s.offices.add('a')
    s.down.add('matrix')
    const report = await removeMember('unit', 'a', adapters)
    expect(report.subsystems.find((r) => r.subsystem === 'matrix')).toMatchObject({ status: 'failed', willRetry: true })
    s.down.clear()
    await hours(30)
    expect(holds()).toEqual(['matrix'])
    endOffice()
    await hours(2)
    expect(holds()).toEqual([])
  })

  it('an office given between the pass and the worker keeps chat and folder, and they go when it ends', async () => {
    s.ended.add('a')
    s.lastEnd = new Date(s.now - 60_000)
    await reconcileRemovals('unit', { adapters, kc })
    s.offices.add('a')
    s.now += 1000
    await drainDueMemberOps(adapters)
    expect(holds()).toEqual(['matrix', 'nextcloud'])
    await hours(30)
    expect(holds()).toEqual(['matrix', 'nextcloud'])
    endOffice()
    await hours(2)
    expect(holds()).toEqual([])
  })

  it('an office given during the removal, with the group refusing them back: chat and folder go when it ends', async () => {
    s.ended.add('a')
    s.lastEnd = new Date(s.now - 60_000)
    const group = outside('keycloak')
    await reconcileRemovals('unit', {
      adapters: {
        keycloak: {
          removeMember: async (e: string, x: string) => { await group.removeMember(e, x); s.offices.add(x) },
          addMember: async () => { throw new Error('keycloak down') },
        },
      } as never,
      kc,
    })
    await hours(30)
    expect(holds()).toEqual(['matrix', 'nextcloud'])
    endOffice()
    await hours(2)
    expect(holds()).toEqual([])
  })
})
