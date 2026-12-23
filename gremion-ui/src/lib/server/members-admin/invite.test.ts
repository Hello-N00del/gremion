// @vitest-environment node
// The rules of the invite flow that need no database: who may act on an invitation while another run holds it, one mail per intended send, the
// second factor of an invited admin, what a direct placement completes, and what a repeated revoke ends. The invitation rows and the roster model
// are stood in for in memory; the stand-in of the rows keeps the conditions of the statements in invite-store.ts. The statements themselves are
// exercised against a database in invite-flow.integration.test.ts.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  rows: [] as any[],
  people: [] as { personId: string; subject: string | null; email: string; state: 'invited' | 'active' | 'disabled' | 'erased' }[],
  memberships: [] as { id: string; personId: string; orgUnitId: string; kind: string; voting: boolean; live: boolean; at: number }[],
  grants: [] as { id: string; personId: string; key: string; orgUnitId: string | null; live: boolean; at: number }[],
  units: new Map<string, { appUnitId: string; orgUnitId: string; bodyId: string; kindKey: string; state: string }>(),
  clock: 0,
  claims: 0,
  scopeUnreadable: false,
  audited: [] as { field: string; value: string }[],
  /** runs before a kernel write of this operation is carried out; may throw */
  before: new Map<string, () => Promise<void> | void>(),
}))

vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/rate-limit', () => ({ requireInviteRateLimit: () => null }))
vi.mock('$lib/server/rollout', async (original) => ({ ...(await original<object>()), getRolloutFresh: async () => 'kernel', getRollout: async () => 'shadow' }))
vi.mock('$lib/server/tenant/context', async (original) => ({ ...(await original<object>()), getTenantOrNull: () => ({ primaryHost: 'tenant.example.org' }) }))
vi.mock('$lib/rights/can', () => ({ can: async () => true }))
vi.mock('$lib/rights/load', () => ({
  loadFacts: async () => ({
    now: new Date(),
    verwaltungBodyId: 'administration-body',
    grants: [{ kind: 'role', roleKey: 'council_admin', state: 'active', validFrom: new Date(0), validUntil: null, resourceId: null, bodyId: 'administration-body' }],
  }),
}))
vi.mock('$lib/server/roster/kernel-writes', async (original) => ({ ...(await original<object>()), resolveKernelWritesConfig: () => ({}) }))
vi.mock('./audit', () => {
  class ScopeUnreadableError extends Error {}
  return {
    ScopeUnreadableError,
    customerScopeId: async () => {
      if (h.scopeUnreadable) throw new ScopeUnreadableError('unreadable')
      return 'administration'
    },
    audit: async (a: { field: string; scopeId: string; parts: string[]; result: string }) => {
      h.audited.push({ field: a.field, value: [a.scopeId, ...a.parts, a.result].join(':') })
      return true
    },
  }
})
vi.mock('./scope', () => ({
  ROLE_KEY: /^[a-z][a-z0-9_]{1,39}$/,
  isUuid: (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v),
  authorise: async () => null,
  locateUnit: async (id: string) => {
    const row = h.units.get(id) ?? null
    return { scope: row === null ? null : { unit: row.appUnitId }, row }
  },
  reachFor: async () => ({ customerWide: true, units: [] }),
  scopeIdOf: async () => 'administration',
}))

vi.mock('./invite-reads', () => {
  const upTo = (at: number, until?: string | null) => until === undefined || until === null || at <= Number(until)
  return {
    personsByEmail: async (email: string) => h.people.filter((p) => p.email === email && p.state !== 'erased'),
    personBySubject: async (s: string) => h.people.find((p) => p.subject === s) ?? null,
    addressOfSubject: async () => null,
    today: async () => '2030-01-01',
    roleInfo: async (key: string) => ({ key, scopeLevel: key === 'council_admin' ? 'customer' : 'body', ownerOrgUnitId: null, active: true, privileged: key.endsWith('_admin') }),
    seatInfo: async () => null,
    holdsPrivileged: async () => false,
    liveMembership: async (personId: string, orgUnitId: string, until?: string | null) => {
      const m = h.memberships.find((x) => x.live && x.personId === personId && x.orgUnitId === orgUnitId && upTo(x.at, until))
      return m ? { id: m.id, kind: m.kind, voting: m.voting } : null
    },
    liveTenure: async () => null,
    liveGrant: async (personId: string, key: string, orgUnitId: string | null, until?: string | null) =>
      h.grants.find((g) => g.live && g.personId === personId && g.key === key && g.orgUnitId === orgUnitId && upTo(g.at, until))?.id ?? null,
    openGrants: async (ids: string[]) => h.grants.filter((g) => g.live && ids.includes(g.id)).map((g) => ({ grantId: g.id, key: g.key, orgUnitId: g.orgUnitId, privileged: true })),
    openTenure: async () => null,
    membershipOpen: async (id: string) => h.memberships.some((m) => m.id === id && m.live),
    holdsAnything: async (personId: string) => h.memberships.some((m) => m.live && m.personId === personId) || h.grants.some((g) => g.live && g.personId === personId),
  }
})

vi.mock('./invite-store', () => {
  const OPEN = ['pending', 'applied', 'failed']
  const copy = (r: any) => (r === undefined ? null : { ...structuredClone(r), claimFresh: !r.stale })
  const byId = (x: any) => h.rows.find((r) => r.id === (typeof x === 'string' ? x : x.id))
  const holds = (row: any, x: any) => typeof x === 'string' || row.claim === x.claim
  const take = (row: any) => Object.assign(row, { claim: `c${++h.claims}`, stale: false })
  const free = (row: any) => row.state === 'failed' || (row.state === 'pending' && row.stale)
  return {
    INVITE_LIFESPAN_SECONDS: 259200,
    inviteById: async (id: string) => copy(byId(id)),
    openInviteOf: async (kc: string) => copy(h.rows.find((r) => r.kcUserId === kc && OPEN.includes(r.state))),
    claimNewInvite: async (kcUserId: string, invitedBy: string, s: any) => {
      if (h.rows.some((r) => r.kcUserId === kcUserId && OPEN.includes(r.state))) return null
      const row = take({ ...structuredClone(s), id: randomUUID(), kcUserId, invitedBy, invitedAt: new Date(Date.now() + h.rows.length), expiresAt: new Date(Date.now() + 3_600_000), state: 'pending', appliedAt: null, resendCount: 0, lastErrorCode: null, placed: {} })
      h.rows.push(row)
      return copy(row)
    },
    reclaimInvite: async (id: string, s: any) => {
      const row = byId(id)
      if (!row || !free(row) || row.placed.revoking !== undefined) return null
      Object.assign(take(row), structuredClone(s), { state: 'pending', lastErrorCode: null })
      return copy(row)
    },
    claimResend: async (id: string, seen: number) => {
      const row = byId(id)
      if (!row || row.resendCount !== seen || !(row.state === 'applied' || free(row)) || row.placed.revoking !== undefined) return null
      delete row.placed.mail
      delete row.placed.accepted
      Object.assign(take(row), { state: 'pending', resendCount: seen + 1 })
      return copy(row)
    },
    claimRevoke: async (id: string) => {
      const row = byId(id)
      if (!row || !(row.state === 'applied' || row.state === 'expired' || free(row))) return null
      row.placed.revoking ??= row.state
      row.placed.revokedAt = String(++h.clock)
      take(row).state = row.state === 'expired' ? 'expired' : 'pending'
      return copy(row)
    },
    releaseRevoke: async (x: any) => {
      const row = byId(x)
      if (!row || !holds(row, x) || row.placed.revoking === undefined) return
      Object.assign(row, { state: row.placed.revoking, stale: true })
      delete row.placed.revoking
      delete row.placed.revokedAt
    },
    savePlaced: async (x: any, placed: any) => {
      const row = byId(x)
      if (!row || !holds(row, x)) return false
      row.placed = structuredClone(placed)
      return true
    },
    markApplied: async (x: any) => {
      const row = byId(x)
      if (row && holds(row, x) && (typeof x === 'string' ? row.state !== 'revoked' : row.state === 'pending')) Object.assign(row, { state: 'applied', lastErrorCode: null })
    },
    markFailed: async (x: any, code: string) => {
      const row = byId(x)
      if (row && holds(row, x) && row.state === 'pending') Object.assign(row, { state: 'failed', lastErrorCode: code })
    },
    markRevoked: async (x: any) => {
      const row = byId(x)
      if (!row || !holds(row, x) || row.state === 'revoked') return false
      if (typeof x !== 'string' && row.placed.revoking === undefined) return false
      delete row.placed.revoking
      row.state = 'revoked'
      return true
    },
    markAccepted: async (id: string) => {
      const row = byId(id)
      if (row && row.state === 'applied') row.placed.accepted = true
    },
    switchedOffByRevoke: async () => false,
    listOpenInvites: async (_units: unknown, limit: number) =>
      h.rows
        .filter((r) => OPEN.includes(r.state) && r.placed.accepted !== true)
        .sort((a, b) => b.invitedAt.getTime() - a.invitedAt.getTime())
        .slice(0, limit)
        .map(copy),
  }
})

const before = async (op: string) => h.before.get(op)?.()
const at = () => ++h.clock

vi.mock('$lib/server/roster/write-fence', async (original) => ({
  ...(await original<object>()),
  rosterWrite: async (_tx: unknown, branches: { kernel: (kw: unknown) => Promise<unknown> }) =>
    branches.kernel({
      ensurePerson: async (i: { idpSubject: string; email: string }) => {
        await before('ensurePerson')
        let p = h.people.find((x) => x.subject === i.idpSubject)
        if (!p) h.people.push((p = { personId: randomUUID(), subject: i.idpSubject, email: i.email, state: 'active' }))
        return { personId: p.personId, accountState: p.state }
      },
      startMembership: async (_body: string, i: { personId: string; orgUnitId: string; participationKind: string; voting: boolean }) => {
        await before('startMembership')
        const id = randomUUID()
        h.memberships.push({ id, personId: i.personId, orgUnitId: i.orgUnitId, kind: i.participationKind, voting: i.voting, live: true, at: at() })
        return { id }
      },
      endMembership: async (id: string) => {
        await before('endMembership')
        h.memberships.find((m) => m.id === id)!.live = false
      },
    }),
}))
vi.mock('$lib/server/roster/kernel-rights-writes', () => ({
  kernelRightsWrites: () => ({
    issueAuthzGrant: async (i: { subjectPersonId: string; key: string; resource?: { id: string } }) => {
      await before('issueAuthzGrant')
      const grantId = randomUUID()
      h.grants.push({ id: grantId, personId: i.subjectPersonId, key: i.key, orgUnitId: i.resource?.id ?? null, live: true, at: at() })
      return { grantId }
    },
    revokeAuthzGrant: async (id: string) => {
      await before('revokeAuthzGrant')
      h.grants.find((g) => g.id === id)!.live = false
    },
  }),
}))

import de from '$lib/i18n/messages/de.json'
import en from '$lib/i18n/messages/en.json'
import { KcAdminError, type KcUser } from '$lib/server/keycloak-admin'
import { portDeps, resetPortDepsForTest } from '$lib/server/roster/kernel-port'
import { KernelWriteError } from '$lib/server/roster/kernel-writes'
import { ProjectionError } from '$lib/server/roster/realm-projection'
import { inviteDeps, inviteMember, listPending, resendInvite, revokeInvite, type InviteActor, type InviteKc } from './invite'
import { POST as invitePOST } from '../../../routes/api/members/invite/+server'
import { POST as resendPOST } from '../../../routes/api/members/invite/[id]/resend/+server'
import { POST as revokePOST } from '../../../routes/api/members/invite/[id]/revoke/+server'

// ---- the directory -----------------------------------------------------------------------------------------------------------

interface FakeUser {
  id: string
  email: string
  enabled: boolean
  credentials: boolean
  otp: boolean
}
function directory() {
  const users = new Map<string, FakeUser>()
  const log: string[] = []
  const state = { fail: new Map<string, Error>() }
  const enter = (op: string) => {
    const err = state.fail.get(op)
    if (err) throw err
  }
  const out = (u: FakeUser): KcUser => ({ id: u.id, username: `u${u.id.slice(0, 6)}`, email: u.email, firstName: 'Grace', lastName: 'Sample', enabled: u.enabled, emailVerified: false })
  const add = (email: string, o: Partial<FakeUser> = {}) => {
    const u: FakeUser = { id: randomUUID(), email, enabled: true, credentials: false, otp: false, ...o }
    users.set(u.id, u)
    return u
  }
  const kc: InviteKc = {
    findUserByEmail: async (email) => {
      enter('findUserByEmail')
      const u = [...users.values()].find((x) => x.email === email)
      return u ? out(u) : null
    },
    createInvitedUser: async (i) => {
      enter('createInvitedUser')
      return add(i.email).id
    },
    hasCredentials: async (id) => {
      enter('hasCredentials')
      return users.get(id)!.credentials
    },
    executeActionsEmail: async (id, actions) => {
      enter('executeActionsEmail')
      log.push(`mail ${id} ${actions.join('+')}`)
    },
    getUser: async (id) => {
      enter('getUser')
      const u = users.get(id)
      if (!u) throw new Error('User not found')
      return out(u)
    },
    updateUser: async (id, data) => {
      enter('updateUser')
      if (data.enabled !== undefined) users.get(id)!.enabled = data.enabled
    },
    addRequiredActions: async (id, actions) => {
      enter('addRequiredActions')
      log.push(`require ${id} ${actions.join('+')}`)
    },
    hasOtpCredential: async (id) => {
      enter('hasOtpCredential')
      return users.get(id)!.otp
    },
  }
  return { kc, users, log, state, add, mails: () => log.filter((l) => l.startsWith('mail ')) }
}

// ---- the world ---------------------------------------------------------------------------------------------------------------

const ADDRESS = 'ada.example@example.org'
const U1 = randomUUID()
const U2 = randomUUID()
const actor: InviteActor = { id: randomUUID(), roles: [], groups: [], loa: 2, authTime: Math.floor(Date.now() / 1000), email: 'admin@example.org' } as InviteActor
const SAVED_KC = inviteDeps.kc
let dir: ReturnType<typeof directory>
let projected: { personId: string; endSessions: boolean }[]
let projectionFault: null | ((endSessions: boolean) => void)
let logged: string[]

const body = (unit: string | null = U1, over: Record<string, unknown> = {}) => ({ firstName: 'Ada', lastName: 'Example', email: ADDRESS, language: 'de', ...(unit === null ? {} : { unitId: unit, standing: 'voting' }), ...over })
const invite = (b: Record<string, unknown> = body()) => inviteMember(actor, b)
const row = () => h.rows[0]
const liveMemberships = () => h.memberships.filter((m) => m.live)
const liveGrants = () => h.grants.filter((g) => g.live)

/** Holds the next call of a kernel operation until `open()`. `reached` resolves when the run stands at the gate. */
function gate(op: string) {
  let open!: () => void
  let arrived!: () => void
  const reached = new Promise<void>((r) => (arrived = r))
  const held = new Promise<void>((r) => (open = r))
  h.before.set(op, async () => {
    h.before.delete(op)
    arrived()
    await held
  })
  return { reached, open }
}

beforeEach(() => {
  Object.assign(h, { rows: [], people: [], memberships: [], grants: [], clock: 0, claims: 0, scopeUnreadable: false, audited: [] })
  h.before.clear()
  h.units.clear()
  for (const [id, kernelId] of [[U1, randomUUID()], [U2, randomUUID()]] as const) h.units.set(id, { appUnitId: id, orgUnitId: kernelId, bodyId: 'body', kindKey: 'committee', state: 'active' })
  dir = directory()
  inviteDeps.kc = () => dir.kc
  projected = []
  projectionFault = null
  resetPortDepsForTest()
  portDeps.project = async (personId, deps) => {
    projected.push({ personId, endSessions: deps?.endSessions === true })
    projectionFault?.(deps?.endSessions === true)
    return undefined as never
  }
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')))
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)

})
afterEach(() => {
  inviteDeps.kc = SAVED_KC
  resetPortDepsForTest()
  vi.restoreAllMocks()
})

// ---- the claim ---------------------------------------------------------------------------------------------------------------

describe('a revoke and another run of the same invitation exclude each other', () => {
  it('a resend that arrives while a revoke is at work is told so: no mail, nothing placed again, the row ends revoked', async () => {
    const first = await invite()
    const g = gate('endMembership')
    const revoking = revokeInvite(actor, first.inviteId!)
    await g.reached
    await expect(resendInvite(actor, first.inviteId!)).rejects.toMatchObject({ code: 'invite_in_progress' })
    g.open()
    await revoking
    expect(row().state).toBe('revoked')
    expect(dir.mails()).toHaveLength(1)
    expect(liveMemberships()).toEqual([])
  })

  it('a retry of a failed invitation that arrives while a revoke is at work is told so', async () => {
    dir.state.fail.set('executeActionsEmail', new KcAdminError(500, ''))
    const first = await invite()
    expect(row().state).toBe('failed')
    dir.state.fail.clear()
    const g = gate('endMembership')
    const revoking = revokeInvite(actor, first.inviteId!)
    await g.reached
    await expect(invite()).rejects.toMatchObject({ code: 'invite_in_progress' })
    g.open()
    await revoking
    expect([row().state, dir.mails().length, liveMemberships().length]).toEqual(['revoked', 0, 0])
  })

  it('a run that lost its row to a revoke places nothing and sends nothing', async () => {
    const g = gate('ensurePerson')
    const running = invite()
    await g.reached
    row().stale = true
    await revokeInvite(actor, row().id)
    g.open()
    expect(await running).toMatchObject({ result: 'partial', code: 'invite_in_progress' })
    expect([row().state, dir.mails().length, liveMemberships().length]).toEqual(['revoked', 0, 0])
  })

  it('a revoke the kernel refuses gives the row back as it was', async () => {
    const first = await invite()
    h.before.set('endMembership', () => {
      throw new KernelWriteError('last_council_admin', 409, { problem: 'last-council-admin' } as never)
    })
    await expect(revokeInvite(actor, first.inviteId!)).rejects.toMatchObject({ code: 'last_council_admin' })
    expect(row().state).toBe('applied')
    expect(row().placed.revoking).toBeUndefined()
    h.before.clear()
    expect(await resendInvite(actor, first.inviteId!)).toMatchObject({ result: 'resent' })
  })

  it('a revoke that was cut off is completed by the next revoke, and no resend takes the row over in between', async () => {
    const first = await invite()
    const g = gate('endMembership')
    void revokeInvite(actor, first.inviteId!).catch(() => undefined)
    await g.reached
    row().stale = true
    await expect(resendInvite(actor, first.inviteId!)).rejects.toMatchObject({ code: 'invite_not_open' })
    await revokeInvite(actor, first.inviteId!)
    expect([row().state, liveMemberships().length, dir.mails().length]).toEqual(['revoked', 0, 1])
  })

  it('a repeated revoke ends a write that arrived after the first one looked, and leaves what was given since', async () => {
    h.before.set('startMembership', () => {
      throw new KernelWriteError('kernel_timeout', 502, { outcomeUnknown: true })
    })
    const first = await invite()
    expect(first).toMatchObject({ result: 'partial', code: 'outcome_unknown' })
    const person = h.people[0]!.personId
    const writtenBefore = ++h.clock
    await revokeInvite(actor, first.inviteId!)
    // the kernel's transaction began before the revoke and committed after it had looked
    h.memberships.push({ id: 'late', personId: person, orgUnitId: h.units.get(U1)!.orgUnitId, kind: 'initiative_member', voting: true, live: true, at: writtenBefore })
    await revokeInvite(actor, first.inviteId!)
    expect(liveMemberships()).toEqual([])

    // what somebody gives after the revoke stays
    delete row().placed.membershipId
    h.memberships.push({ id: 'since', personId: person, orgUnitId: h.units.get(U1)!.orgUnitId, kind: 'non_voting_helper', voting: false, live: true, at: ++h.clock })
    await revokeInvite(actor, first.inviteId!)
    expect(liveMemberships().map((m) => m.id)).toEqual(['since'])
  })
})

// ---- one mail ----------------------------------------------------------------------------------------------------------------

describe('one intended send is one mail', () => {
  it('a run that died after noting that the mail went is completed without a second mail', async () => {
    await invite()
    Object.assign(row(), { state: 'pending', stale: true })
    expect(row().placed.mail).toBe('sent')
    expect(await invite()).toMatchObject({ result: 'created', steps: { mail: 'skipped' } })
    expect([dir.mails().length, row().state]).toEqual([1, 'applied'])
  })
})

// ---- the second factor -------------------------------------------------------------------------------------------------------

describe('an invited administrator whose account existed already gets the second factor like a new one', () => {
  const required = (id: string) => `require ${id} CONFIGURE_TOTP`

  it('an account without a credential: required on the account before the mail, at the invite and at a resend', async () => {
    const u = dir.add(ADDRESS)
    const first = await invite(body(U1, { admin: true }))
    expect(dir.log).toEqual([required(u.id), `mail ${u.id} UPDATE_PASSWORD+CONFIGURE_TOTP`])
    dir.log.length = 0
    await resendInvite(actor, first.inviteId!)
    expect(dir.log).toEqual([required(u.id), `mail ${u.id} UPDATE_PASSWORD+CONFIGURE_TOTP`])
  })

  it('a council admin role counts like the committee admin', async () => {
    const u = dir.add(ADDRESS)
    await invite(body(null, { roleKeys: ['council_admin'] }))
    expect(dir.log[0]).toBe(required(u.id))
  })

  it('an account with a credential: required before the admin grant is given', async () => {
    const u = dir.add(ADDRESS, { credentials: true })
    let asked = false
    h.before.set('issueAuthzGrant', () => {
      asked = dir.log.includes(required(u.id))
    })
    await invite(body(U1, { admin: true }))
    expect(asked).toBe(true)
  })

  it('when it cannot be required, no admin grant is given and no mail goes', async () => {
    dir.add(ADDRESS)
    dir.state.fail.set('addRequiredActions', new KcAdminError(403, ''))
    expect(await invite(body(U1, { admin: true }))).toMatchObject({ result: 'partial', code: 'directory_failed', steps: { roles: 'failed' } })
    expect([liveGrants().length, dir.mails().length, row().state]).toEqual([0, 0, 'failed'])
  })

  it('an account that has a second factor keeps it, and an ordinary invite asks for none', async () => {
    dir.add(ADDRESS, { otp: true })
    await invite(body(U1, { admin: true }))
    dir.add('b.example@example.org')
    await invite(body(U1, { email: 'b.example@example.org' }))
    expect(dir.log.filter((l) => l.startsWith('require '))).toEqual([])
  })
})

// ---- the direct placement ----------------------------------------------------------------------------------------------------

describe('a direct placement and another, unfinished invitation of the account', () => {
  const unfinished = async () => {
    h.before.set('startMembership', () => {
      throw new KernelWriteError('kernel_unavailable', 503, { problem: 'customer-unavailable' } as never)
    })
    await invite(body(U2))
    h.before.clear()
    expect(row().state).toBe('failed')
    dir.users.get(row().kcUserId)!.credentials = true
  }

  it('leaves it failed when its choices were not the ones applied', async () => {
    await unfinished()
    expect(await invite(body(U1))).toMatchObject({ result: 'existing_placed' })
    expect([row().state, row().unitId]).toEqual(['failed', U2])
  })

  it('completes it when the same choices were applied, and records what it wrote', async () => {
    await unfinished()
    expect(await invite(body(U2))).toMatchObject({ result: 'existing_placed' })
    expect(row().state).toBe('applied')
    expect(row().placed.membershipId).toBe(liveMemberships()[0]!.id)
  })

  it('leaves a row that another run holds alone', async () => {
    await unfinished()
    Object.assign(row(), { state: 'pending', stale: false })
    await invite(body(U2))
    expect([row().state, row().placed.membershipId]).toEqual(['pending', undefined])
  })
})

describe('a membership that is there with another standing', () => {
  const holder = () => {
    const u = dir.add(ADDRESS, { credentials: true })
    h.people.push({ personId: 'p', subject: u.id, email: ADDRESS, state: 'active' })
    h.memberships.push({ id: 'm', personId: 'p', orgUnitId: h.units.get(U1)!.orgUnitId, kind: 'non_voting_helper', voting: false, live: true, at: 0 })
    return u
  }

  it('is told to the caller, for a direct placement and for an invitation', async () => {
    holder()
    expect((await invite()).warnings).toEqual([{ code: 'standing_kept' }])
    dir.users.clear()
    const u = dir.add(ADDRESS)
    h.people[0]!.subject = u.id
    expect((await invite()).warnings).toEqual([{ code: 'standing_kept' }])
  })

  it('says nothing when the standing is the one asked for', async () => {
    holder()
    expect((await invite(body(U1, { standing: 'non_voting' }))).warnings).toEqual([])
  })
})

// ---- the sessions ------------------------------------------------------------------------------------------------------------

describe('a revoke whose projection removed a role and could not end the sessions', () => {
  const owed = (endSessions: boolean) => {
    void endSessions
    throw new ProjectionError('sessions_not_ended', 'x')
  }
  const invited = async () => {
    const first = await invite(body(null, { roleKeys: ['council_admin'] }))
    projected.length = 0
    return first.inviteId!
  }

  it('asks again with endSessions in the same call, and a repeat asks again while it is owed, and no longer', async () => {
    const id = await invited()
    projectionFault = owed
    const out = await revokeInvite(actor, id)
    expect(out.warnings).toEqual([{ code: 'projection_failed', detail: 'sessions_not_ended' }])
    expect(projected.map((p) => p.endSessions)).toEqual([false, true])
    // the trail names the logout that is owed, for the revoke of the grant itself
    expect(h.audited.filter((a) => a.field === 'admin.revoke').at(-1)!.value).toMatch(/:projection_failed$/)

    projectionFault = null
    projected.length = 0
    expect((await revokeInvite(actor, id)).warnings).toEqual([])
    expect(projected.map((p) => p.endSessions)).toEqual([true])
    projected.length = 0
    await revokeInvite(actor, id)
    expect(projected.map((p) => p.endSessions)).toEqual([false])
  })
})

// ---- the routes and the log --------------------------------------------------------------------------------------------------

describe('a scope that cannot be read', () => {
  it('answers 503 with a stable code on the invite, resend and revoke routes, never 500', async () => {
    const first = await invite()
    const unplaced = await invite(body(null, { email: 'c.example@example.org' }))
    h.scopeUnreadable = true
    const event = (b: unknown, params: Record<string, string> = {}, method = 'POST') => ({
      locals: { user: actor },
      params,
      url: new URL('http://localhost/api/members/invite'),
      request: new Request('http://localhost/api/members/invite', { method, headers: { 'content-type': 'application/json' }, ...(b === undefined ? {} : { body: JSON.stringify(b) }) }),
    })
    const answers = [
      await invitePOST(event(body(null, { email: 'd.example@example.org' })) as never),
      await resendPOST(event(undefined, { id: unplaced.inviteId! }) as never),
      await revokePOST(event(undefined, { id: unplaced.inviteId! }) as never),
    ]
    for (const r of answers) expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([503, 'roster_unreadable'])
    // and a revoke that stopped there left the row as it was
    expect(h.rows.find((r) => r.id === unplaced.inviteId).state).toBe('applied')
    expect(first.inviteId).toBeTruthy()
  })
})

describe('a failure of the directory or of the mail is logged by operation, class and status', () => {
  const fault = new KcAdminError(403, `no role for ${ADDRESS} (Ada Example)`)
  const line = (op: string) => new RegExp(`${op}.*KcAdminError.*403`)
  const clean = () => expect(logged.join('\n')).not.toMatch(/@|Ada|Example/)

  it('at the invite, the resend, the mail, the list and the revoke', async () => {
    dir.state.fail.set('findUserByEmail', fault)
    await expect(invite()).rejects.toMatchObject({ code: 'directory_failed' })
    expect(logged.join('\n')).toMatch(line('findUserByEmail'))
    dir.state.fail.clear()

    dir.state.fail.set('executeActionsEmail', fault)
    const first = await invite()
    expect(logged.join('\n')).toMatch(line('executeActionsEmail'))
    dir.state.fail.clear()

    dir.state.fail.set('getUser', fault)
    await expect(resendInvite(actor, first.inviteId!)).rejects.toMatchObject({ code: 'directory_failed' })
    expect(logged.join('\n')).toMatch(line('getUser'))

    logged.length = 0
    expect((await listPending(actor)).directoryUnavailable).toBe(true)
    expect(logged.filter((l) => line('getUser').test(l))).toHaveLength(1)

    dir.state.fail.clear()
    dir.state.fail.set('updateUser', fault)
    expect((await revokeInvite(actor, first.inviteId!)).warnings).toEqual([{ code: 'projection_failed', detail: 'account_not_disabled' }])
    expect(logged.join('\n')).toMatch(line('updateUser'))
    clean()
  })
})

// ---- the pending list --------------------------------------------------------------------------------------------------------

describe('the pending list', () => {
  it('notes an invitation it finds accepted, so that it takes no place in later lists and is not asked about again', async () => {
    const first = await invite()
    await invite(body(U1, { email: 'b.example@example.org' }))
    dir.users.get(h.rows[0].kcUserId)!.credentials = true
    expect((await listPending(actor)).invites.map((i) => i.inviteId)).toEqual([h.rows[1].id])
    expect(h.rows[0].placed.accepted).toBe(true)
    const asked = vi.spyOn(dir.kc, 'hasCredentials')
    expect((await listPending(actor)).invites).toHaveLength(1)
    expect(asked.mock.calls.map((c) => c[0])).not.toContain(h.rows[0].kcUserId)
    expect(first.inviteId).toBe(h.rows[0].id)
  })
})

// ---- the texts ---------------------------------------------------------------------------------------------------------------

describe('the text of the resend limit', () => {
  const text = (lang: 'de' | 'en') => (lang === 'de' ? de : en)['api.invite.resend_limit']

  it('says that revoking an invitation that was never accepted switches the account off, and who switches it on', () => {
    expect(text('en')).toContain('Revoking an invitation that was never accepted switches the account off.')
    expect(text('en')).toContain('manages persons for the whole organisation')
    expect(text('de')).toContain('Nimmst du eine nie angenommene Einladung zurück, wird das Konto deaktiviert.')
    expect(text('de')).toContain('Personen für die ganze Organisation verwaltet')
  })
})
