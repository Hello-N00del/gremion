// @vitest-environment node
// U15a (user management): the status route with the roster in the kernel model. Who may change whom (the old rank loop in shadow, the
// target rule in decide), and what happens in which order (kernel model, Keycloak, sessions, realm roles). The database side is
// status.disable.integration.test.ts; here the collaborators are recorded.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const BODY = '0192f3e0-1a2b-7c3d-8e4f-0123456789d1'
const PERSON = '0192f3e0-1a2b-7c3d-8e4f-0123456789e1'
const h = vi.hoisted(() => ({
  source: 'kernel' as 'app' | 'kernel',
  sourceInLock: 'kernel' as 'app' | 'kernel',
  mode: 'shadow' as 'shadow' | 'decide',
  grants: new Set<string>(),
  facts: {} as Record<string, unknown>,
  factsFail: false,
  personFail: false,
  person: '0192f3e0-1a2b-7c3d-8e4f-0123456789e1' as string | null,
  calls: [] as string[],
  setState: null as null | ((id: string, state: string) => Promise<void>),
  project: null as null | ((id: string, o: { endSessions?: boolean }) => Promise<{ inheritedKept: string[] }>),
  logged: [] as { site: string; oldAllow: boolean; newAllow: boolean }[],
  audits: [] as { userId: string; field: string; newValue: string }[],
}))

const kc = {
  updateUser: vi.fn(async (_id: string, d: { enabled: boolean }) => void h.calls.push(`kc.enabled=${d.enabled}`)),
  logoutUser: vi.fn(async () => void h.calls.push('kc.logout')),
  getUser: vi.fn(async (_id: string) => ({ username: 'anna.berger' })),
  listUserRoles: vi.fn(async (_id: string) => [{ id: 'r', name: 'member' }] as { id: string; name: string }[]),
}
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => kc }))
vi.mock('$lib/server/members/resolve-handle', () => ({ resolveHandle: async (x: string) => (x === 'anna.berger' ? 'uuid-anna' : x === 'me' ? 'u1' : null) }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/rollout', () => ({
  getRollout: async (k: string) => (k === 'roster.source' ? h.source : h.mode),
  getRolloutFresh: async (k: string) => (k === 'roster.source' ? h.source : h.mode),
}))
vi.mock('$lib/rights/can', async (original) => ({ ...(await original<typeof import('$lib/rights/can')>()), canStrict: async (_u: unknown, right: string) => h.grants.has(right) }))
vi.mock('$lib/rights/shadow', async (original) => ({
  ...(await original<typeof import('$lib/rights/shadow')>()),
  shadowLog: async (e: { site: string; oldAllow: boolean; newAllow: boolean }) => void h.logged.push(e),
}))
vi.mock('$lib/rights/load', () => ({
  loadFacts: async (u: { id: string }) => {
    if (h.factsFail) throw new Error('kernel model unreadable')
    return h.facts[u.id]
  },
  readAdministrationBodyId: async () => BODY,
}))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: async (e: { userId: string; field: string; newValue: string }) => void h.audits.push(e) }))
vi.mock('$lib/server/roster/ids', () => ({ personIdOf: async () => { if (h.personFail) throw new Error('kernel model unreadable'); return h.person } }))
vi.mock('$lib/server/roster/kernel-read', () => ({ kernelRead: async (fn: (tx: unknown) => unknown) => fn({}) }))
vi.mock('$lib/server/roster/cutover-lock', () => ({ takeRosterLock: async () => h.sourceInLock }))
vi.mock('$lib/server/roster/cutover', () => ({ NIL_UUID: '00000000-0000-0000-0000-000000000000' }))
vi.mock('$lib/server/roster/system-writer', async (original) => ({
  ...(await original<typeof import('$lib/server/roster/system-writer')>()),
  kernelWrite: async (fn: (tx: unknown) => unknown) => fn({}),
  systemWriter: () => ({ setPersonState: async (id: string, state: string) => { h.calls.push(`state=${state}`); await h.setState?.(id, state) } }),
}))
vi.mock('$lib/server/roster/realm-projection', async (original) => ({
  ...(await original<typeof import('$lib/server/roster/realm-projection')>()),
  projectRealmRoles: async (id: string, o: { endSessions?: boolean }) => {
    h.calls.push(`project${o?.endSessions ? '+sessions' : ''}`)
    return (await h.project?.(id, o)) ?? { skipped: null, added: [], removed: [], inheritedKept: [], totpRequired: false }
  },
}))

import { PATCH } from './+server'
import { RosterWriteError } from '$lib/server/roster/system-writer'
import { ProjectionError } from '$lib/server/roster/realm-projection'

const role = (key: string) => ({ kind: 'role' as const, roleKey: key, bodyId: BODY, resourceId: null, validFrom: new Date(0), validUntil: null, state: 'active' })
const factsOf = (customerRoles: string[]) => ({
  grants: customerRoles.map(role),
  unitBody: new Map(),
  verwaltungBodyId: BODY,
  roles: new Map(customerRoles.map((r) => [r, { capabilityKeys: [], scopeLevel: 'customer', state: 'active' }])),
  now: new Date(),
  disabledModules: new Set<string>(),
  votingUnits: new Set<string>(),
  officeUnits: new Set<string>(),
  accountActive: true,
})

const eventFor = (roles: string[], body: unknown, handle = 'anna.berger') => ({
  params: { handle },
  request: new Request('http://x', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  locals: { auth: async () => ({ user: { id: 'u1', roles } }) },
})
const run = (roles: string[], body: unknown, handle?: string) => PATCH(eventFor(roles, body, handle) as never)
const bodyOf = async (res: Response) => (await res.json()) as Record<string, unknown>

/** An actor with the right and the old role: a council admin (customer-scoped grant) or an it-admin. */
const asCouncilAdmin = () => {
  h.grants = new Set(['idt.person.manage'])
  h.facts.u1 = factsOf(['council_admin'])
}
const asItAdmin = () => {
  h.grants = new Set(['idt.person.manage'])
  h.facts.u1 = factsOf(['it_admin'])
}

beforeEach(() => {
  h.source = 'kernel'
  h.sourceInLock = 'kernel'
  h.mode = 'shadow'
  h.grants = new Set()
  h.facts = { 'uuid-anna': factsOf([]) }
  h.factsFail = false
  h.personFail = false
  h.person = PERSON
  h.calls = []
  h.setState = null
  h.project = null
  h.logged = []
  h.audits = []
  kc.getUser.mockImplementation(async () => ({ username: 'anna.berger' }))
  kc.listUserRoles.mockImplementation(async () => [{ id: 'r', name: 'member' }])
  kc.updateUser.mockClear()
  kc.logoutUser.mockClear()
})

describe('the kernel path: order, audit, the answer', () => {
  it('disable: the kernel model first, then Keycloak, the sessions and the realm roles; one audit entry with ids only', async () => {
    asCouncilAdmin()
    const res = await run(['council-admin'], { enabled: false })
    expect(res.status).toBe(200)
    expect(h.calls).toEqual(['state=disabled', 'kc.enabled=false', 'kc.logout', 'project'])
    expect(h.audits).toEqual([{ userId: 'u1', field: 'member.status.disable', oldValue: null, newValue: `${BODY}:${PERSON}:ok` }])
    expect(h.audits[0]!.newValue).not.toContain('@')
    expect(JSON.stringify(await bodyOf(res))).not.toContain('uuid-anna')
  })

  it('enable: the kernel model, then the realm roles (a stale admin role goes), and only then the account', async () => {
    asCouncilAdmin()
    expect((await run(['council-admin'], { enabled: true })).status).toBe(200)
    expect(h.calls).toEqual(['state=active', 'project', 'kc.enabled=true'])
    expect(h.audits.map((a) => a.field)).toEqual(['member.status.enable'])
  })

  it('last_council_admin is a stable 409 and nothing else happens (no Keycloak call, no projection)', async () => {
    asCouncilAdmin()
    h.setState = async () => { throw Object.assign(new Error('last_council_admin: the last council admin of the customer cannot be disabled or erased'), { code: '23514' }) }
    const res = await run(['council-admin'], { enabled: false })
    expect(res.status).toBe(409)
    expect(await bodyOf(res)).toMatchObject({ success: false, code: 'last_council_admin', step: 'person_state' })
    expect(h.calls).toEqual(['state=disabled'])
    expect(h.audits.map((a) => a.newValue)).toEqual([`${BODY}:${PERSON}:refused:last_council_admin`])
  })

  it('enabling an erased or unknown person is a stable 409 person_not_enableable, nothing else happens', async () => {
    asCouncilAdmin()
    h.setState = async () => { throw new RosterWriteError('person_not_enableable', 'x') }
    const res = await run(['council-admin'], { enabled: true })
    expect(res.status).toBe(409)
    expect(await bodyOf(res)).toMatchObject({ code: 'person_not_enableable' })
    expect(h.calls).toEqual(['state=active'])
  })

  it('a person without a row in the kernel model: only the account changes (and the sessions end on a disable)', async () => {
    asCouncilAdmin()
    h.person = null
    expect((await run(['council-admin'], { enabled: false })).status).toBe(200)
    expect(h.calls).toEqual(['kc.enabled=false', 'kc.logout'])
    h.calls = []
    expect((await run(['council-admin'], { enabled: true })).status).toBe(200)
    expect(h.calls).toEqual(['kc.enabled=true'])
  })

  it('without a person row a failed logout is reported (502, step logout), not swallowed', async () => {
    asCouncilAdmin()
    h.person = null
    vi.spyOn(console, 'error').mockImplementation(() => {})
    kc.logoutUser.mockRejectedValueOnce(new Error('no'))
    const res = await run(['council-admin'], { enabled: false })
    expect(res.status).toBe(502)
    expect(await bodyOf(res)).toMatchObject({ code: 'logout_failed', step: 'logout' })
  })

  it('without a person row an account that still carries an admin realm role is NOT enabled: the role would come back live for the old gates', async () => {
    asCouncilAdmin()
    h.person = null
    kc.listUserRoles.mockResolvedValue([{ id: 'r', name: 'it-admin' }])
    // the caller is an it-admin by role here, so the old rank loop lets the change through and only this guard stops it
    const res = await run(['it-admin'], { enabled: true })
    expect(res.status).toBe(409)
    expect(await bodyOf(res)).toMatchObject({ code: 'admin_role_inherited' })
    expect(kc.updateUser).not.toHaveBeenCalled()
  })

  it('the kernel model cannot be read at all (the person lookup AND the target rule fail): 503 in the JSON shape, nothing changed, nobody refused for the rule', async () => {
    asCouncilAdmin()
    h.personFail = true
    h.factsFail = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await run(['council-admin'], { enabled: false })
    expect(res.status).toBe(503)
    expect(await bodyOf(res)).toMatchObject({ success: false, code: 'roster_unreadable' })
    expect(h.calls).toEqual([])
    expect(kc.updateUser).not.toHaveBeenCalled()
  })

  it('a self change answers 403 in the kernel path too', async () => {
    asCouncilAdmin()
    expect((await run(['council-admin'], { enabled: false }, 'me')).status).toBe(403)
    expect(h.calls).toEqual([])
  })

  it('a roster that moved back to the app while the write waited for its lock writes nothing (the person state is not touched)', async () => {
    asCouncilAdmin()
    h.sourceInLock = 'app'
    const res = await run(['council-admin'], { enabled: false })
    expect(res.status).toBe(500)
    expect(h.calls).toEqual([])
  })
})

describe('a failure after the first step: the person has no access, the answer names the step, the change is repeatable', () => {
  it('Keycloak refuses the disable: the kernel model already says disabled, logout and projection are still tried, the step is `keycloak`', async () => {
    asCouncilAdmin()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    kc.updateUser.mockRejectedValueOnce(new Error('kc down'))
    const res = await run(['council-admin'], { enabled: false })
    expect(res.status).toBe(502)
    expect(await bodyOf(res)).toMatchObject({ success: false, code: 'keycloak_failed', step: 'keycloak' })
    expect(h.calls).toEqual(['state=disabled', 'kc.logout', 'project'])
    expect(h.audits.map((a) => a.newValue)).toEqual([`${BODY}:${PERSON}:failed:keycloak`])
    // repeatable: the same change again runs the same steps and succeeds
    h.calls = []
    expect((await run(['council-admin'], { enabled: false })).status).toBe(200)
    expect(h.calls).toEqual(['state=disabled', 'kc.enabled=false', 'kc.logout', 'project'])
  })

  it('the logout fails: the first failed step is `logout`, the realm roles are still projected', async () => {
    asCouncilAdmin()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    kc.logoutUser.mockRejectedValueOnce(new Error('no'))
    const res = await run(['council-admin'], { enabled: false })
    expect(await bodyOf(res)).toMatchObject({ code: 'logout_failed', step: 'logout' })
    expect(kc.logoutUser).toHaveBeenCalledTimes(1)
    expect(h.calls).toEqual(['state=disabled', 'kc.enabled=false', 'project'])
  })

  it('the projection fails on a disable: step `projection`', async () => {
    asCouncilAdmin()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.project = async () => { throw new ProjectionError('keycloak_failed', 'x') }
    const res = await run(['council-admin'], { enabled: false })
    expect(res.status).toBe(502)
    expect(await bodyOf(res)).toMatchObject({ code: 'keycloak_failed', step: 'projection' })
  })

  it('enable: a failed projection leaves the account disabled in Keycloak and says where it stopped', async () => {
    asCouncilAdmin()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.project = async () => { throw new ProjectionError('keycloak_failed', 'x') }
    const res = await run(['council-admin'], { enabled: true })
    expect(res.status).toBe(502)
    expect(await bodyOf(res)).toMatchObject({ step: 'projection' })
    expect(h.calls).toEqual(['state=active', 'project'])
    expect(kc.updateUser).not.toHaveBeenCalled()
  })

  it('sessions_not_ended is retried once with endSessions: true; when that works the account is enabled', async () => {
    asCouncilAdmin()
    let n = 0
    h.project = async () => {
      if (n++ === 0) throw new ProjectionError('sessions_not_ended', 'x')
      return { inheritedKept: [] }
    }
    expect((await run(['council-admin'], { enabled: true })).status).toBe(200)
    expect(h.calls).toEqual(['state=active', 'project', 'project+sessions', 'kc.enabled=true'])
  })

  it('sessions_not_ended that stays is reported with that code, the account stays disabled', async () => {
    asCouncilAdmin()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.project = async () => { throw new ProjectionError('sessions_not_ended', 'x') }
    const res = await run(['council-admin'], { enabled: true })
    expect(await bodyOf(res)).toMatchObject({ code: 'sessions_not_ended', step: 'projection' })
    expect(kc.updateUser).not.toHaveBeenCalled()
  })

  it('an admin realm role the person holds through a group or a composite is not the projection\'s to take away: the account is NOT enabled', async () => {
    asCouncilAdmin()
    h.project = async () => ({ inheritedKept: ['it-admin'] })
    const res = await run(['council-admin'], { enabled: true })
    expect(res.status).toBe(409)
    expect(await bodyOf(res)).toMatchObject({ code: 'admin_role_inherited', step: 'projection' })
    expect(kc.updateUser).not.toHaveBeenCalled()
  })
})

describe('what the audit entry says about an enable that stopped halfway', () => {
  const stops: [string, () => void, string][] = [
    ['the realm roles cannot be projected', () => (h.project = async () => { throw new ProjectionError('keycloak_failed', 'x') }), 'partial:keycloak_failed'],
    ['an admin role is held through a group', () => (h.project = async () => ({ inheritedKept: ['it-admin'] })), 'partial:admin_role_inherited'],
    ['Keycloak does not enable the account', () => kc.updateUser.mockRejectedValueOnce(new Error('no')), 'partial:keycloak_failed'],
  ]
  for (const [name, arrange, result] of stops) {
    it(`${name}: the person is active in the roster already, the entry says ${result}`, async () => {
      asCouncilAdmin()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      arrange()
      expect((await run(['council-admin'], { enabled: true })).status).not.toBe(200)
      expect(h.calls[0]).toBe('state=active')
      expect(h.audits.map((a) => a.newValue)).toEqual([`${BODY}:${PERSON}:${result}`])
    })
  }

  it('an enable refused before anything changed stays `refused:<code>`', async () => {
    asCouncilAdmin()
    h.setState = async () => { throw new RosterWriteError('person_not_enableable', 'x') }
    expect((await run(['council-admin'], { enabled: true })).status).toBe(409)
    expect(h.audits.map((a) => a.newValue)).toEqual([`${BODY}:${PERSON}:refused:person_not_enableable`])
  })
})

describe('the shadow row of the target rule', () => {
  it('carries a tag of its own, so it is told apart from the row of the caller\'s gate', async () => {
    asCouncilAdmin()
    h.facts['uuid-anna'] = factsOf(['it_admin'])
    await run(['council-admin'], { enabled: false })
    expect(h.logged).toEqual([expect.objectContaining({ tag: 'target_rule', oldAllow: true, newAllow: false })])
  })
})

describe('who may change whom, in shadow AND in decide', () => {
  for (const mode of ['shadow', 'decide'] as const) {
    describe(`rights.mode.kernel = ${mode}`, () => {
      beforeEach(() => {
        h.mode = mode
      })

      it('an it-admin can disable a council admin (as today, through the role hierarchy)', async () => {
        asItAdmin()
        h.facts['uuid-anna'] = factsOf(['council_admin'])
        kc.listUserRoles.mockResolvedValue([{ id: 'r', name: 'council-admin' }])
        expect((await run(['it-admin'], { enabled: false })).status).toBe(200)
        expect(h.calls[0]).toBe('state=disabled')
      })

      it('a council admin cannot disable an it-admin: 403, nothing changes', async () => {
        asCouncilAdmin()
        h.facts['uuid-anna'] = factsOf(['it_admin'])
        kc.listUserRoles.mockResolvedValue([{ id: 'r', name: 'it-admin' }])
        expect((await run(['council-admin'], { enabled: false })).status).toBe(403)
        expect(h.calls).toEqual([])
        expect(h.audits).toEqual([])
      })

      it('an it-admin can disable another it-admin', async () => {
        asItAdmin()
        h.facts['uuid-anna'] = factsOf(['it_admin'])
        kc.listUserRoles.mockResolvedValue([{ id: 'r', name: 'it-admin' }])
        expect((await run(['it-admin'], { enabled: false })).status).toBe(200)
      })
    })
  }

  it('decide: a target with a customer-scoped role (vorstand) and an actor with idt.person.manage but no customer-scoped admin grant: 403', async () => {
    h.mode = 'decide'
    h.grants = new Set(['idt.person.manage'])
    h.facts.u1 = factsOf(['some_customer_role'])
    h.facts['uuid-anna'] = factsOf(['vorstand'])
    expect((await run(['council-admin'], { enabled: false })).status).toBe(403)
    expect(h.calls).toEqual([])
  })

  it('decide: a target with a customer-scoped role by a unit admin (no customer-scoped grant at all): 403', async () => {
    h.mode = 'decide'
    h.grants = new Set(['idt.person.manage'])
    h.facts.u1 = factsOf([])
    h.facts['uuid-anna'] = factsOf(['finance'])
    expect((await run(['council-admin'], { enabled: false })).status).toBe(403)
  })

  it('decide: an ordinary member (no customer-scoped role) can be changed by any actor holding the right', async () => {
    h.mode = 'decide'
    asCouncilAdmin()
    expect((await run(['council-admin'], { enabled: false })).status).toBe(200)
  })

  it('decide: an actor without idt.person.manage is refused although the old role would pass (can() decides)', async () => {
    h.mode = 'decide'
    h.grants = new Set()
    h.facts.u1 = factsOf(['council_admin'])
    expect((await run(['council-admin'], { enabled: false })).status).toBe(403)
    expect(h.calls).toEqual([])
  })

  it('decide: the target rule cannot be read: denied, nothing written', async () => {
    h.mode = 'decide'
    asCouncilAdmin()
    h.factsFail = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await run(['council-admin'], { enabled: false })
    expect(res.status).toBe(503)
    expect(h.calls).toEqual([])
  })

  it('decide: a stale rank in Keycloak does not decide (the old loop does not run)', async () => {
    h.mode = 'decide'
    asCouncilAdmin()
    kc.listUserRoles.mockResolvedValue([{ id: 'r', name: 'it-admin' }])
    expect((await run(['council-admin'], { enabled: false })).status).toBe(200)
    expect(kc.listUserRoles).not.toHaveBeenCalled()
  })
})

describe('shadow: the new rule runs beside the old one, is logged, and never changes the answer', () => {
  it('the old rule refuses (it-admin target) and the new rule would allow: refused, one row old false / new true', async () => {
    asCouncilAdmin()
    h.facts['uuid-anna'] = factsOf([])
    kc.listUserRoles.mockResolvedValue([{ id: 'r', name: 'it-admin' }])
    expect((await run(['council-admin'], { enabled: false })).status).toBe(403)
    expect(h.logged).toEqual([expect.objectContaining({ oldAllow: false, newAllow: true })])
    expect(h.calls).toEqual([])
  })

  it('the old rule allows and the new rule would refuse: allowed, one row old true / new false', async () => {
    asCouncilAdmin()
    h.facts.u1 = factsOf([])
    h.facts['uuid-anna'] = factsOf(['vorstand'])
    expect((await run(['council-admin'], { enabled: false })).status).toBe(200)
    expect(h.logged).toEqual([expect.objectContaining({ oldAllow: true, newAllow: false })])
  })

  it('agreement logs nothing', async () => {
    asCouncilAdmin()
    expect((await run(['council-admin'], { enabled: false })).status).toBe(200)
    expect(h.logged).toEqual([])
  })

  it('a target rule that cannot be read refuses nobody and logs nothing', async () => {
    asCouncilAdmin()
    h.factsFail = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await run(['council-admin'], { enabled: false })).status).toBe(200)
    expect(h.logged).toEqual([])
  })
})
