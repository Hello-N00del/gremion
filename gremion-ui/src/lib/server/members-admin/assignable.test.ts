// What a person may be given (user management, U17): rights of enabled modules, no statute-bound right, customer-only keys for a customer-wide admin only,
// `notYetActive` while the module's rights mode is shadow (and when it cannot be read), disabled modules hidden.
import { describe, expect, it, vi } from 'vitest'
import { RIGHTS, vendorRoleFacts, type Facts } from '@gremion/rights'
import { listAssignableRights, MODE_MODULES } from './assignable'

const V = '0195a000-0000-7000-8000-0000000000b0'
const B1 = '0195a000-0000-7000-8000-0000000000b1'
const U1 = '0195a000-0000-7000-8000-0000000000c1'
const grant = (roleKey: string, bodyId: string, resourceId: string | null) =>
  ({ kind: 'role' as const, roleKey, bodyId, resourceId, validFrom: new Date(0), validUntil: null, state: 'active' })
const facts = (grants: Facts['grants'], disabled: string[] = []): Facts => ({
  grants,
  unitBody: new Map([[U1, B1]]),
  verwaltungBodyId: V,
  roles: vendorRoleFacts(),
  now: new Date(),
  disabledModules: new Set(disabled),
  votingUnits: new Set(),
  officeUnits: new Set(),
  accountActive: true,
})
const council = facts([grant('council_admin', V, null)])
const committeeAdmin = facts([grant('body_admin', B1, U1)])
const asFacts = (f: Facts) => ({ facts: async () => f, modeOf: async () => 'decide' as const })
const keys = async (f: Facts, scope: 'customer' | { unit: string }, deps = {}) => (await listAssignableRights({ id: 'x' }, scope, { ...asFacts(f), ...deps })).map((r) => r.key)

describe('listAssignableRights', () => {
  it('never lists a statute-bound right: the vote, quorum, office and portfolio are roster facts', async () => {
    const all = await keys(council, 'customer')
    const bound = RIGHTS.filter((r) => r.statuteBound).map((r) => r.key)
    expect(bound.length).toBeGreaterThan(0)
    for (const k of bound) expect(all).not.toContain(k)
  })

  it('the customer-only keys are absent for a committee admin and present for a council admin', async () => {
    const only = RIGHTS.filter((r) => r.customerOnlyBundle && !r.statuteBound).map((r) => r.key)
    expect(only.length).toBeGreaterThan(0)
    const forCommittee = await keys(committeeAdmin, { unit: U1 })
    const forCouncil = await keys(council, { unit: U1 })
    for (const k of only) {
      expect(forCommittee).not.toContain(k)
      expect(forCouncil).toContain(k)
    }
  })

  it('customer-level rights are offered at customer scope only', async () => {
    const c = RIGHTS.filter((r) => r.level === 'c' && !r.statuteBound && !r.customerOnlyBundle).map((r) => r.key)
    expect(c.length).toBeGreaterThan(0)
    for (const k of c) {
      expect(await keys(council, 'customer')).toContain(k)
      expect(await keys(council, { unit: U1 })).not.toContain(k)
    }
  })

  it('a disabled module is hidden', async () => {
    const f = facts([grant('council_admin', V, null)], ['finance', 'votes'])
    const out = await listAssignableRights({ id: 'x' }, 'customer', asFacts(f))
    const all = out.map((r) => r.key)
    expect(all.some((k) => k.startsWith('fin.'))).toBe(false)
    for (const k of ['gov.votes.view', 'gov.poll.use', 'gov.poll.create', 'gov.poll.manage']) expect(all).not.toContain(k)
    // the meeting rights belong to the governance core: offered with votes off, listed in the kernel group
    for (const k of ['gov.meeting.chair', 'gov.nonpublic.read']) {
      expect(all).toContain(k)
      expect(out.find((r) => r.key === k)?.module, k).toBe('kernel')
    }
    expect(await keys(council, 'customer')).toContain('gov.poll.use')
    expect(all).toContain('idt.members.view')
    expect(all.some((k) => k.startsWith('brd.'))).toBe(true)
  })

  it('notYetActive is true for a right of a module in shadow and false after decide; the kernel rights follow the kernel module', async () => {
    const modeOf = async (m: string) => (m === 'board' || m === 'kernel' ? ('shadow' as const) : ('decide' as const))
    const out = await listAssignableRights({ id: 'x' }, 'customer', { facts: async () => council, modeOf })
    const by = new Map(out.map((r) => [r.key, r]))
    expect(by.get('brd.board.use')!.notYetActive).toBe(true)
    expect(by.get('idt.members.view')!.notYetActive).toBe(true)
    expect(by.get('cal.event.view')!.notYetActive).toBe(false)
    const after = await listAssignableRights({ id: 'x' }, 'customer', { facts: async () => council, modeOf: async () => 'decide' })
    expect(after.every((r) => r.notYetActive === false)).toBe(true)
  })

  it('a mode that cannot be read answers notYetActive true, and says so (once per module)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const out = await listAssignableRights({ id: 'x' }, 'customer', {
        facts: async () => council,
        modeOf: async () => {
          throw new Error('flag unreadable')
        },
      })
      expect(out.length).toBeGreaterThan(10)
      expect(out.every((r) => r.notYetActive)).toBe(true)
      expect(spy).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('every module a catalogue right belongs to is a module of the rights modes (else its mode could never be read)', () => {
    const modules = new Set(RIGHTS.map((r) => r.moduleKey ?? 'kernel'))
    for (const m of modules) expect(MODE_MODULES, m).toContain(m)
  })

  it('carries the labels in both languages and the privileged mark', async () => {
    const out = await listAssignableRights({ id: 'x' }, 'customer', asFacts(council))
    const r = out.find((x) => x.key === 'idt.role.manage')!
    expect(r).toMatchObject({ privileged: true, module: 'kernel' })
    expect(r.labelDe.length).toBeGreaterThan(0)
    expect(r.labelEn.length).toBeGreaterThan(0)
  })
})
