// A repeated revoke of an admin grant (user management) brings the realm roles AND the sessions in line. It always runs the projection. The projection of
// the first call takes the role away and then ends the sessions; if only that last step fails, a plain projection sees nothing to remove, so the repeat
// has to ask for the sessions to be ended, and only then. What is owed is read from the entries of that very grant: an entry of another act does not
// settle it. The repeat asks for the fresh second factor like the first revoke, and ends no session for a person who holds the same role again.
// Real flow, real projection and real audit values; the model reads, the log table and Keycloak are stood in for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectionKc } from '$lib/server/roster/realm-projection'

const h = vi.hoisted(() => ({
  grantKey: 'it_admin',
  customerWide: true,
  /** the log table, oldest entry first */
  trail: [] as { field: string; value: string }[],
  /** the admin roles the person holds live grants of */
  held: [] as string[],
  /** the customer admin grants of the person that are closed */
  former: [] as { grant_id: string; role_key: string }[],
  /** what the write of a revoke-all closes */
  closed: [] as { grantId: string; grantKind: string; key: string; resourceKind: null; resourceId: null }[],
}))
const PERSON = '00000000-0000-7000-8000-000000000001'
const GRANT = '00000000-0000-7000-8000-000000000002'
const SUBJECT = '00000000-0000-7000-8000-000000000003'
const OTHER_GRANT = '00000000-0000-7000-8000-000000000004'

vi.mock('$lib/server/roster/kernel-read', () => ({
  kernelRead: async () => ({ idp_subject: '00000000-0000-7000-8000-000000000003', account_state: 'active', admin_roles: h.held, placed: false }),
}))
vi.mock('$lib/server/roster/ids', async (original) => ({
  ...(await original<object>()),
  rosterRead: async (_o: unknown, read: (tx: unknown) => Promise<unknown>) =>
    read(async (sql: TemplateStringsArray, ...params: unknown[]) => {
      // the grant reads, told apart by what they ask (closed grants, or a live one), whatever their columns are called
      const text = sql.join('?')
      if (!text.includes('FROM idt.authz_grant')) return []
      const asked = params.flat()
      const column = /\) AS (\w+)\s*$/.exec(text)?.[1]
      const closed = text.includes('AND NOT (')
      if (column === undefined) return closed ? h.former : []
      return [{ [column]: closed ? h.former.length > 0 : h.held.some((r) => asked.includes(r)) }]
    }),
}))
// the log table: the newest entry one of the asked patterns matches (a pattern with `:all:` asks for the revoke-all entries)
vi.mock('$lib/server/db', () => ({
  getDb: () => async (_sql: TemplateStringsArray, ...params: unknown[]) => {
    const patterns = params.filter((p): p is string => typeof p === 'string')
    const like = (v: string, p: string) => new RegExp(`^${p.split('%').join('.*')}$`).test(v)
    const found = h.trail.filter((e) => patterns.some((p) => e.field === (p.includes(':all:') ? 'right.revoke' : 'admin.revoke') && like(e.value, p)))
    return found.slice(-1).map((e) => ({ new_value: e.value }))
  },
}))
vi.mock('./scope', () => ({
  ROLE_KEY: /^[a-z0-9_]+$/,
  authorise: async () => null,
  locateUnit: async () => ({ scope: null, row: null }),
  locateGrant: async (id: string) => ({
    scope: 'customer',
    row: { grantId: id, bodyId: 'b', personId: '00000000-0000-7000-8000-000000000001', kind: 'role', key: h.grantKey, appUnitId: null, state: 'revoked', source: 'admin', validFrom: '2026-01-01T00:00:00.000Z', validUntil: null },
  }),
  reachFor: async () => ({ customerWide: h.customerWide, units: h.customerWide ? [] : ['u'] }),
  scopeIdOf: async () => 'administration',
}))
vi.mock('./people', () => ({ noGaps: () => ({}), handleWarnings: () => [], peopleOf: async () => new Map(), personByHandle: async () => ({ personId: '00000000-0000-7000-8000-000000000001' }) }))
// the write of a revoke-all that finds nothing open (an earlier call closed it all), and what follows it
vi.mock('./flow', async () => {
  const { audit } = await import('./audit')
  return {
    appRefusal: vi.fn(),
    deny: vi.fn(),
    refuse: vi.fn(),
    commit: async (a: import('./flow').CommitArgs<unknown>) => {
      const value = await a.write(undefined as never, () => ({ revokeAllAuthzGrants: async () => ({ grants: h.closed, remainingDerived: [] }) }) as never)
      const after = await a.after!(value)
      for (const en of a.entries!(value)) await audit({ actor: a.actor, field: en.field ?? a.field, scopeId: en.scopeId, parts: en.parts, result: after.result ?? 'ok' })
      return { ok: true, value, warnings: after.warnings ?? [] }
    },
  }
})

import { portDeps, resetPortDepsForTest } from '$lib/server/roster/kernel-port'
import { auditSeam } from './audit'
import { projectAfterAdminChange, revokeAllFlow, revokeFlow } from './grants'

/** The person holds the it-admin realm role. `down`: ending sessions fails from the moment a role was removed. */
function directory() {
  const state = { down: true, removed: false, held: new Set(['it-admin']), logouts: 0 }
  const role = { id: 'r1', name: 'it-admin' }
  const roles = () => (state.held.has(role.name) ? [role] : [])
  const kc = {
    listRealmRoles: async () => [role],
    listUserRoles: async () => roles(),
    listDirectRealmRoles: async () => roles(),
    assignRoles: async () => undefined,
    removeRealmRoles: async () => {
      state.held.clear()
      state.removed = true
    },
    addRequiredActions: async () => undefined,
    hasOtpCredential: async () => true,
    logoutUser: async (subject: string) => {
      expect(subject).toBe(SUBJECT)
      if (state.down && state.removed) throw new Error('directory down')
      state.logouts += 1
    },
  } as unknown as ProjectionKc
  return { kc, state }
}

const entered = { actor: 'a', user: { id: 'a', loa: 2, authTime: Math.floor(Date.now() / 1000) } } as never
let dir: ReturnType<typeof directory>
const SAVED = { ...auditSeam }

/** An entry as the routes write it for the revoke of an admin grant of this person. */
const revoked = (grantId: string, key: string, result: string) => ({ field: 'admin.revoke', value: `administration:${grantId}:${PERSON}:${key}:${result}` })
/** The log as it stands before the call under test. */
let seeded = 0
const given = (...entries: { field: string; value: string }[]) => {
  h.trail = entries
  seeded = entries.length
}
/** What the calls under test wrote, as field and result. */
const written = () => h.trail.slice(seeded).map((e) => ({ field: e.field, result: e.value.slice(e.value.lastIndexOf(':') + 1) }))

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  Object.assign(h, { grantKey: 'it_admin', customerWide: true, held: [], former: [{ grant_id: GRANT, role_key: 'it_admin' }], closed: [] })
  given(revoked(GRANT, 'it_admin', 'projection_failed'))
  auditSeam.write = async (entry) => {
    h.trail.push({ field: entry.field, value: entry.newValue! })
  }
  auditSeam.readAdministrationBody = async () => 'administration'
  resetPortDepsForTest()
  dir = directory()
  portDeps.projection = { kc: dir.kc, mode: 'shadow', retryDelayMs: 0 }
  // the first call: the role is removed, ending the sessions afterwards keeps failing. Every case starts from that state, so the hook stops without it
  const first = await projectAfterAdminChange(PERSON)
  const told = (first.warnings ?? []).map((w) => `${w.code}:${w.detail}`).join()
  if (told !== 'projection_failed:sessions_not_ended' || dir.state.held.size !== 0) throw new Error(`the first call left another state: ${told || 'no warning'}, ${dir.state.held.size} role(s) held`)
  dir.state.logouts = 0
})
afterEach(() => {
  Object.assign(auditSeam, SAVED)
  resetPortDepsForTest()
  vi.restoreAllMocks()
})

interface Answer {
  data: { alreadyClosed?: boolean; closed?: number }
  warnings?: { code: string; detail?: string }[]
}
const repeat = async (): Promise<Answer> => {
  const r = await revokeFlow('site', entered, {} as never, GRANT, { adminOnly: true })
  expect(r.status).toBe(200)
  return (await r.json()) as Answer
}
const repeatAll = async (): Promise<Answer> => {
  const r = await revokeAllFlow(entered, { handle: 'someone' })
  expect(r.status).toBe(200)
  return (await r.json()) as Answer
}

describe('a repeated revoke of a customer admin grant', () => {
  it('ends the sessions although no role is left to remove', async () => {
    dir.state.down = false
    const body = await repeat()
    expect(body.data.alreadyClosed).toBe(true)
    expect(body.warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(1)
    expect(written()).toEqual([{ field: 'admin.revoke', result: 'ok' }])
  })

  it('says so when the sessions still cannot be ended', async () => {
    expect((await repeat()).warnings).toEqual([expect.objectContaining({ code: 'projection_failed', detail: 'sessions_not_ended' })])
    expect(written()).toEqual([{ field: 'admin.revoke', result: 'projection_failed' }])
  })

  it('asks for the fresh second factor like the first revoke, before anything else', async () => {
    dir.state.down = false
    const stale = { actor: 'a', user: { id: 'a', loa: 2, authTime: 1 } } as never
    const r = await revokeFlow('site', stale, {} as never, GRANT, { adminOnly: true })
    expect([r.status, await r.json()]).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    expect([dir.state.logouts, written()]).toEqual([0, []])
  })

  it('ends no session and writes no entry when nothing is owed', async () => {
    dir.state.down = false
    given(revoked(GRANT, 'it_admin', 'ok'))
    const body = await repeat()
    expect(body.data.alreadyClosed).toBe(true)
    expect([dir.state.logouts, written()]).toEqual([0, []])
  })

  it('ends no session and keeps the realm role for a person who holds the same role again', async () => {
    dir.state.down = false
    h.held = ['it_admin']
    dir.state.held.add('it-admin')
    const body = await repeat()
    expect([body.data.alreadyClosed, body.warnings]).toEqual([true, undefined])
    expect([[...dir.state.held], dir.state.logouts, written()]).toEqual([['it-admin'], 0, []])
  })

  it('takes away a realm role that is still held, although the person holds another admin grant', async () => {
    dir.state.down = false
    h.held = ['body_admin']
    dir.state.held.add('it-admin')
    expect((await repeat()).warnings).toBeUndefined()
    expect([...dir.state.held]).toEqual([])
    expect(written()).toEqual([{ field: 'admin.revoke', result: 'ok' }])
  })

  it('ends the sessions owed although the revoke of another grant ran through since', async () => {
    dir.state.down = false
    given(revoked(GRANT, 'it_admin', 'projection_failed'), revoked(OTHER_GRANT, 'body_admin', 'ok'))
    expect((await repeat()).warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(1)
  })

  it('of a committee admin grant ends no session: that grant has no realm role', async () => {
    dir.state.down = false
    h.grantKey = 'body_admin'
    expect((await repeat()).warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(0)
  })
})

describe('a repeated revoke-all', () => {
  it('that closes nothing ends the sessions, and says so when it cannot', async () => {
    expect((await repeatAll()).warnings).toEqual([expect.objectContaining({ code: 'projection_failed', detail: 'sessions_not_ended' })])
    dir.state.down = false
    const body = await repeatAll()
    expect(body.data.closed).toBe(0)
    expect(body.warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(1)
  })

  it('that closes a grant given since the first call still makes up the logout that is owed', async () => {
    dir.state.down = false
    h.closed = [{ grantId: OTHER_GRANT, grantKind: 'capability', key: 'idt.members.view', resourceKind: null, resourceId: null }]
    expect((await repeatAll()).data.closed).toBe(1)
    expect(dir.state.logouts).toBe(1)
  })

  it('makes up what a committee admin\'s revoke-all in between did not, once', async () => {
    dir.state.down = false
    h.customerWide = false
    await repeatAll()
    h.customerWide = true
    expect((await repeatAll()).warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(1)
    await repeatAll()
    expect(dir.state.logouts).toBe(1)
  })

  it('ends no session when nothing is owed, or the person never was an administrator', async () => {
    dir.state.down = false
    given(revoked(GRANT, 'it_admin', 'ok'))
    await repeatAll()
    given()
    h.former = []
    await repeatAll()
    expect(dir.state.logouts).toBe(0)
  })

  it('by a committee admin ends no session: a committee admin closes no customer admin grant', async () => {
    dir.state.down = false
    h.customerWide = false
    expect((await repeatAll()).warnings).toBeUndefined()
    expect(dir.state.logouts).toBe(0)
  })
})
