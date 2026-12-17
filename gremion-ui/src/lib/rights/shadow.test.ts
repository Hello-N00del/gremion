// checkRight: the old gate keeps deciding in shadow, whatever can() does (user management, U5, Review Focus 4).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'

const h = vi.hoisted(() => ({
  canStrict: vi.fn<(user: unknown, right: string, scope: unknown) => Promise<boolean>>(),
  rollout: new Map<string, string>(),
  rolloutFails: false,
  logged: [] as Record<string, unknown>[],
  reported: [] as string[],
}))

vi.mock('./can', () => ({ canStrict: h.canStrict }))
vi.mock('$lib/server/rollout', () => ({
  getRollout: async (key: string) => {
    if (h.rolloutFails) throw new Error('rollout unreadable')
    return h.rollout.get(key) ?? (key === 'roster.source' ? 'app' : 'shadow')
  },
}))
vi.mock('./shadow', () => ({
  shadowLog: async (e: Record<string, unknown>) => void h.logged.push(e),
  reportOnce: (_k: string, message: string) => void h.reported.push(message),
}))

import { checkRight, type RightSpec } from './check'

const SITE = 'gremion-ui/src/routes/portal/+page.server.ts#load:load:1'
const spec = (over: Partial<RightSpec> = {}): RightSpec => ({
  right: 'idt.portal.manage', scope: 'customer', legacy: Role.CouncilAdmin, site: SITE, module: 'kernel', ...over,
})
const user = (roles: Role[]) => ({ id: '0192f3e0-1a2b-7c3d-8e4f-0123456789a1', roles })

beforeEach(() => {
  h.canStrict.mockReset()
  h.rollout.clear()
  h.rolloutFails = false
  h.logged.length = 0
  h.reported.length = 0
})

describe('checkRight in shadow mode (the default)', () => {
  it('returns the old answer and logs nothing when both agree', async () => {
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.Member]), spec())).toBe(false)
    expect(h.logged).toEqual([])
  })

  it('an it-admin with no grants: the old gate allows, can() denies, one row old true new false', async () => {
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.ITAdmin]), spec())).toBe(true)
    expect(h.logged).toHaveLength(1)
    expect(h.logged[0]).toMatchObject({ site: SITE, module: 'kernel', right: 'idt.portal.manage', scopeKind: 'customer', oldAllow: true, newAllow: false, tag: 'shadow' })
  })

  it('can() answering MORE than the old gate does not widen the decision: the old answer is returned, the row is logged', async () => {
    h.canStrict.mockResolvedValue(true)
    expect(await checkRight({}, user([Role.Member]), spec())).toBe(false)
    expect(h.logged[0]).toMatchObject({ oldAllow: false, newAllow: true })
  })

  it('a throwing can() does not change the returned decision, is logged as new false and is reported', async () => {
    h.canStrict.mockRejectedValue(new Error('facts unreadable'))
    expect(await checkRight({}, user([Role.ITAdmin]), spec())).toBe(true)
    expect(await checkRight({}, user([Role.Member]), spec())).toBe(false)
    expect(h.logged).toHaveLength(1)
    expect(h.logged[0]).toMatchObject({ oldAllow: true, newAllow: false })
    expect(h.reported.length).toBeGreaterThan(0)
  })

  it('two gates in one function log under their own site ids (occurrences are counted per site id, not per file)', async () => {
    h.canStrict.mockResolvedValue(false)
    const first = 'gremion-ui/src/routes/settings/+layout.server.ts#layout:load:2'
    const second = 'gremion-ui/src/routes/settings/+layout.server.ts#layout:load:3'
    await checkRight({}, user([Role.ITAdmin]), spec({ site: first }))
    await checkRight({}, user([Role.ITAdmin]), spec({ site: second }))
    expect(h.logged.map((e) => e.site)).toEqual([first, second])
  })

  it('the mode comes from the rollout flag of the module: decide for kernel does not decide for board', async () => {
    h.rollout.set('rights.mode.kernel', 'decide')
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.ITAdmin]), spec())).toBe(false)
    expect(await checkRight({}, user([Role.ITAdmin]), spec({ module: 'board' }))).toBe(true)
  })

  it('a rollout flag that cannot be read counts as shadow: the old gate keeps deciding', async () => {
    h.rolloutFails = true
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.ITAdmin]), spec())).toBe(true)
    expect(h.reported.length).toBeGreaterThan(0)
  })

  it('the old gate may be several roles or a function of the roles and groups', async () => {
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.Finance]), spec({ legacy: [Role.CouncilAdmin, Role.Finance] }))).toBe(true)
    expect(await checkRight({}, user([Role.Member]), spec({ legacy: (roles, groups) => roles.includes(Role.Member) && groups.includes('x') }))).toBe(false)
    expect(await checkRight({}, { ...user([Role.Member]), groups: ['x'] }, spec({ legacy: (roles, groups) => roles.includes(Role.Member) && groups.includes('x') }))).toBe(true)
  })
})

describe('checkRight in decide mode', () => {
  beforeEach(() => h.rollout.set('rights.mode.kernel', 'decide'))

  it('returns the can() answer', async () => {
    h.canStrict.mockResolvedValue(true)
    expect(await checkRight({}, user([Role.Member]), spec())).toBe(true)
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.ITAdmin]), spec())).toBe(false)
  })

  it('a read failure denies, whatever the old gate says', async () => {
    h.canStrict.mockRejectedValue(new Error('facts unreadable'))
    expect(await checkRight({}, user([Role.ITAdmin]), spec())).toBe(false)
    expect(h.reported.length).toBeGreaterThan(0)
  })
})

describe('checkRight without an old gate (what this feature adds)', () => {
  it('always decides by can(), whatever the rights mode says', async () => {
    h.rollout.set('rights.mode.kernel', 'shadow')
    h.canStrict.mockResolvedValue(true)
    expect(await checkRight({}, user([Role.Guest]), spec({ legacy: undefined }))).toBe(true)
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.ITAdmin]), spec({ legacy: undefined }))).toBe(false)
    expect(h.logged).toEqual([])
  })

  it('a read failure denies', async () => {
    h.canStrict.mockRejectedValue(new Error('facts unreadable'))
    expect(await checkRight({}, user([Role.ITAdmin]), spec({ legacy: undefined }))).toBe(false)
  })
})

describe("checkRight 'legacy-or-can'", () => {
  const MEMBER_GATE = (): Partial<RightSpec> => ({ legacy: Role.Member, mode: 'legacy-or-can', right: 'idt.members.view' })
  const ALL_ROLES = [Role.Guest, Role.Member, Role.Finance, Role.CouncilAdmin, Role.Vorstand, Role.ITAdmin, Role.Auditor]

  it('while the roster is in the app tables, the old gate answers alone for every role and can() is not even asked', async () => {
    h.canStrict.mockRejectedValue(new Error('facts unreadable'))
    for (const r of ALL_ROLES) {
      const old = await checkRight({}, user([r]), spec({ ...MEMBER_GATE() }))
      expect(old, String(r)).toBe([Role.Member, Role.Finance, Role.CouncilAdmin, Role.Vorstand, Role.ITAdmin].includes(r))
    }
    expect(h.canStrict).not.toHaveBeenCalled()
    expect(h.logged).toEqual([])
  })

  it('once the roster is in the kernel, can() adds an admission and it is logged once; the old admission stays', async () => {
    h.rollout.set('roster.source', 'kernel')
    h.canStrict.mockResolvedValue(true)
    expect(await checkRight({}, user([Role.Guest]), spec({ ...MEMBER_GATE() }))).toBe(true)
    expect(h.logged).toHaveLength(1)
    expect(h.logged[0]).toMatchObject({ oldAllow: false, newAllow: true, tag: 'legacy_or_can' })
    h.logged.length = 0
    // an old admission that can() agrees with is not a disagreement; one it would not give is, and it is still admitted
    expect(await checkRight({}, user([Role.Member]), spec({ ...MEMBER_GATE() }))).toBe(true)
    expect(h.logged).toEqual([])
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.Member]), spec({ ...MEMBER_GATE() }))).toBe(true)
    expect(h.logged).toHaveLength(1)
    expect(h.logged[0]).toMatchObject({ oldAllow: true, newAllow: false, tag: 'legacy_or_can' })
  })

  it('a failing can() never takes an old admission away, and admits nobody else', async () => {
    h.rollout.set('roster.source', 'kernel')
    h.canStrict.mockRejectedValue(new Error('facts unreadable'))
    for (const r of ALL_ROLES) {
      const old = await checkRight({}, user([r]), spec({ ...MEMBER_GATE() }))
      expect(old, String(r)).toBe([Role.Member, Role.Finance, Role.CouncilAdmin, Role.Vorstand, Role.ITAdmin].includes(r))
    }
  })

  it('an unreadable roster source leaves the old gate deciding', async () => {
    h.rolloutFails = true
    h.canStrict.mockResolvedValue(true)
    expect(await checkRight({}, user([Role.Member]), spec({ ...MEMBER_GATE() }))).toBe(true)
    expect(await checkRight({}, user([Role.Guest]), spec({ ...MEMBER_GATE() }))).toBe(false)
  })
})

describe("checkRight 'with-roster'", () => {
  const WITH = (): Partial<RightSpec> => ({ legacy: Role.CouncilAdmin, mode: 'with-roster', right: 'idt.membership.manage' })

  it('the old gate decides while the roster is in the app tables; the comparison is logged apart', async () => {
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.CouncilAdmin]), spec({ ...WITH() }))).toBe(true)
    expect(h.logged[0]).toMatchObject({ oldAllow: true, newAllow: false, tag: 'with_roster' })
  })

  it('can() decides once the roster is in the kernel; the old answer is logged', async () => {
    h.rollout.set('roster.source', 'kernel')
    h.canStrict.mockResolvedValue(true)
    expect(await checkRight({}, user([Role.Guest]), spec({ ...WITH() }))).toBe(true)
    h.canStrict.mockResolvedValue(false)
    expect(await checkRight({}, user([Role.CouncilAdmin]), spec({ ...WITH() }))).toBe(false)
    expect(h.logged.map((e) => [e.oldAllow, e.newAllow, e.tag])).toEqual([[false, true, 'with_roster'], [true, false, 'with_roster']])
  })

  it('an unreadable roster source denies', async () => {
    h.rolloutFails = true
    h.canStrict.mockResolvedValue(true)
    expect(await checkRight({}, user([Role.CouncilAdmin]), spec({ ...WITH() }))).toBe(false)
  })
})
