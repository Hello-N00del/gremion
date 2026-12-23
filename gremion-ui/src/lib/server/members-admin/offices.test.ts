// @vitest-environment node
// Offices (user management): the one rule for titles that carry module groups, applied at create and rename, and the groups of the holders after a
// rename. Real flows, real commit and the real rule; the kernel, the model reads and the directory are stood in for.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  asked: [] as string[],
  audited: [] as { field: string; result: string }[],
  /** what updateSeat throws, or null */
  writeFault: null as Error | null,
  /** the title the model holds after the write */
  stored: 'Plain',
  addFails: false,
  removed: [] as string[],
  held: ['group-old'],
  written: 0,
}))
const GROUPS: Record<string, string[]> = { 'Mapped Title': ['group-old'], 'Other Mapped': ['group-new'] }

vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/rollout', () => ({ getRolloutFresh: async () => 'kernel' }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ resolveRoleGroupGrants: (name: string) => GROUPS[name] ?? [] }))
vi.mock('$lib/rights/can', () => ({ can: async () => false }))
vi.mock('$lib/server/governance/office-title', async (original) => {
  const real = await original<typeof import('$lib/server/governance/office-title')>()
  return {
    assertOfficeTitleAllowed: async (title: string, wide: boolean) => {
      h.asked.push(title)
      return real.assertOfficeTitleAllowed(title, wide)
    },
  }
})
vi.mock('$lib/server/governance/role-group-reconcile', () => ({
  unionRoleGroupGrants: (names: string[]) => [...new Set(names.flatMap((n) => GROUPS[n] ?? []))],
  reconcileUserRoleGroups: async () => {
    if (h.addFails) throw new Error('add group-new: group not found in the realm')
  },
}))
vi.mock('$lib/server/governance/governance-db', () => ({ listActiveRoleNamesForUser: async () => [h.stored] }))
vi.mock('$lib/server/roster/ids', async (original) => ({ ...(await original<object>()), rosterRead: async () => [{ idp_subject: 'holder' }] }))
vi.mock('$lib/server/roster/kernel-port', () => ({
  portCreateRole: async () => {
    h.written += 1
    return { id: 'office' }
  },
}))
vi.mock('$lib/server/roster/write-fence', async (original) => ({
  ...(await original<object>()),
  rosterWrite: async (_tx: unknown, branches: { kernel: (kw: unknown) => Promise<unknown> }) =>
    branches.kernel({
      updateSeat: async () => {
        if (h.writeFault) throw h.writeFault
        h.written += 1
        return { id: 'seat' }
      },
    }),
}))
vi.mock('./audit', () => ({
  ScopeUnreadableError: class extends Error {},
  audit: async (a: { field: string; result: string }) => {
    h.audited.push({ field: a.field, result: a.result })
    return true
  },
}))
vi.mock('./scope', () => ({
  authoriseAll: async () => null,
  authoriseAny: async () => null,
  locateUnit: async () => ({ scope: { unit: 'u' }, row: { appUnitId: 'u', orgUnitId: 'k', bodyId: 'b', kindKey: 'committee', state: 'active' } }),
  locateSeat: async () => ({ scope: { unit: 'u' }, row: { seatId: 'seat', appSeatId: null, appUnitId: 'u', orgUnitId: 'k', bodyId: 'b', title: 'Mapped Title', state: 'active', graceDays: 14, conferredRoleKey: null } }),
  scopeIdOf: async () => 'u',
}))

import { KernelWriteError } from '$lib/server/roster/kernel-writes'
import { createOfficeFlow, officeGroups, officeReads, updateOfficeFlow } from './offices'

const entered = { actor: 'a', user: { id: 'a', roles: [], groups: [], loa: 2, authTime: 0 } } as never
const UNIT = '00000000-0000-7000-8000-000000000001'
const create = (name: string) => createOfficeFlow('site', entered, {} as never, { unitId: UNIT, name })
const rename = (title: string) => updateOfficeFlow('site', entered, {} as never, 'seat', { title })
interface Body {
  code?: string
  outcomeUnknown?: boolean
  warnings?: { code: string }[]
}
const answer = async (r: Response) => ({ status: r.status, ...((await r.json()) as Body) })

beforeEach(() => {
  Object.assign(h, { asked: [], audited: [], writeFault: null, stored: 'Plain', addFails: false, removed: [], held: ['group-old'], written: 0 })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  officeReads.offices = (async () => []) as never
  officeReads.seat = (async () => ({ scope: null, row: null })) as never
  officeGroups.kc = () =>
    ({
      listUserGroups: async () => h.held.map((name) => ({ id: `id-${name}`, name })),
      removeUserFromGroup: async (_s: string, id: string) => void h.removed.push(id),
    }) as never
})

describe('a title that carries module groups', () => {
  it('is judged by the one rule of the governance layer, at create and at rename, also with spaces around it', async () => {
    expect(await answer(await create('  Mapped Title  '))).toMatchObject({ status: 422, code: 'office_title_reserved' })
    expect(await answer(await rename('  Other Mapped '))).toMatchObject({ status: 422, code: 'office_title_reserved' })
    expect(h.asked).toEqual(['Mapped Title', 'Other Mapped'])
    expect(h.written).toBe(0)
    expect(h.audited).toEqual([
      { field: 'office.create.refused', result: 'office_title_reserved' },
      { field: 'office.update.refused', result: 'office_title_reserved' },
    ])
  })

  it('lets any other title through', async () => {
    expect((await create('Minutes')).status).toBe(201)
    expect((await rename('Plain')).status).toBe(200)
  })
})

describe('the groups of the holders after a rename', () => {
  it('takes the old title’s groups back although a group of the new one cannot be added', async () => {
    h.addFails = true
    const out = await answer(await rename('Plain'))
    expect(h.removed).toEqual(['id-group-old'])
    expect(out.warnings?.map((w) => w.code)).toEqual(['groups_not_reconciled'])
  })

  it('follows the stored title when the outcome of the rename is unknown, and says so when it cannot', async () => {
    h.writeFault = new KernelWriteError('kernel_timeout', 502, { outcomeUnknown: true })
    const out = await answer(await rename('Plain'))
    expect(out).toMatchObject({ status: 502, code: 'outcome_unknown', outcomeUnknown: true })
    expect(out.warnings).toBeUndefined()
    expect(h.removed).toEqual(['id-group-old'])

    h.addFails = true
    expect((await answer(await rename('Plain'))).warnings?.map((w) => w.code)).toEqual(['groups_not_reconciled'])
  })

  it('takes nothing back when the unknown rename turns out not to be stored', async () => {
    h.writeFault = new KernelWriteError('kernel_timeout', 502, { outcomeUnknown: true })
    h.stored = 'Mapped Title'
    await rename('Plain')
    expect(h.removed).toEqual([])
  })
})
