// @vitest-environment node
// The rules of the invite flow that need no database: who may act on an invitation while another run holds it, one mail per intended send, the
// second factor of an invited admin, what a direct placement completes, and what a repeated revoke ends. The invitation rows and the roster model
// are stood in for in memory; the stand-in of the rows keeps the conditions of the statements in invite-store.ts. The statements themselves are
// exercised against a database in invite-flow.integration.test.ts.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The return addresses a client of the customer's realm accepts: the exact list of the realm template, on this customer's host. */
const REALM = JSON.parse(readFileSync(resolve(__dirname, '../../../../../docker/keycloak/realm-export.base.json'), 'utf8')) as { clients: { clientId: string; redirectUris?: string[] }[] }
const returnAddresses = (clientId: string | undefined): string[] =>
  (REALM.clients.find((c) => c.clientId === clientId)?.redirectUris ?? []).map((u) => u.replace('__APEX_DOMAIN__', 'tenant.example.org')).filter((u) => u.startsWith('https://tenant.example.org/'))

const h = vi.hoisted(() => ({
  rows: [] as any[],
  people: [] as { personId: string; subject: string | null; email: string; state: 'invited' | 'active' | 'disabled' | 'erased' }[],
  memberships: [] as { id: string; personId: string; orgUnitId: string; kind: string; voting: boolean; live: boolean; at: number }[],
  grants: [] as { id: string; personId: string; key: string; orgUnitId: string | null; live: boolean; at: number }[],
  seats: new Map<string, { orgUnitId: string; title: string }>(),
  tenures: [] as { id: string; personId: string; seatId: string; live: boolean }[],
  /** the reads of the roster model that fail */
  modelDown: new Set<string>(),
  labelReads: [] as string[][],
  /** the roster reads that are running, the most that ran at the same time, and the memberships asked about */
  reads: { running: 0, peak: 0, memberships: [] as string[] },
  units: new Map<string, { appUnitId: string; orgUnitId: string; bodyId: string; kindKey: string; state: string }>(),
  clock: 0,
  claims: 0,
  scopeUnreadable: false,
  /** the membership id whose read fails */
  unreadableMembership: null as null | string,
  audited: [] as { field: string; value: string }[],
  /** the grants of the person who acts; null: a council admin */
  actorGrants: null as null | { roleKey: string; bodyId: string; resourceId: string | null }[],
  /** the server side of the rights answers from those grants; without it every act is allowed */
  judged: false,
  /** runs before a kernel write of this operation is carried out; may throw */
  before: new Map<string, () => Promise<void> | void>(),
  /** the external systems of a committee, in the order they were asked: the removal outbox, the roster end and the member calls */
  ext: {
    trace: [] as string[],
    marked: [] as string[],
    fail: new Set<string>(),
    /** the provisioning rows that are not "finished, with its resource", by `<committee>/<system>`; `givenUp`: the worker no longer takes it */
    rows: new Map<string, { status: 'pending' | 'ok' | 'failed'; external_id: string | null; last_error: string | null; givenUp: boolean }>(),
    /** the ledger refuses writes / reads */
    ledgerDown: false,
    ledgerUnreadable: false,
    /** the client of the identity provider cannot be built, so no adapter is */
    noAdapters: false,
    modules: { messages: true, files: true } as Record<string, boolean>,
    rosterDown: false,
    /** the committees whose lock a removal took */
    locked: [] as string[],
    call(op: 'add' | 'remove', system: string, resource: string, user: string) {
      if (this.fail.has(`${op} ${system}`)) throw new Error('service down')
      this.trace.push(`${op} ${system} ${resource} ${user}`)
    },
  },
}))

// The ledger, the removal outbox and the adapters stand in; the fan-out of the orchestrator is the real one.
vi.mock('$lib/server/governance/provisioning/ledger', async (original) => {
  const rowOf = (unitId: string, subsystem: string) =>
    h.ext.rows.get(`${unitId}/${subsystem}`) ?? { status: 'ok' as const, external_id: `${subsystem}-of-${unitId}`, last_error: null, givenUp: false }
  return {
    ...(await original<object>()),
    getResources: async (unitId: string) => {
      if (h.ext.ledgerUnreadable) throw new Error('ledger unreadable')
      return ['keycloak', 'matrix', 'nextcloud'].map((subsystem) => ({ org_unit_id: unitId, subsystem, ...rowOf(unitId, subsystem) }))
    },
    markResourceFailed: async (unitId: string, subsystem: string, error: string) => {
      if (h.ext.ledgerDown) throw new Error('ledger down')
      h.ext.marked.push(`${subsystem} ${error}`)
      h.ext.rows.set(`${unitId}/${subsystem}`, { ...rowOf(unitId, subsystem), status: 'failed', last_error: error })
    },
    keepResourceDue: async (unitId: string, subsystem: string) => {
      if (h.ext.ledgerDown) throw new Error('ledger down')
      const row = rowOf(unitId, subsystem)
      if (row.status === 'ok') return false
      h.ext.rows.set(`${unitId}/${subsystem}`, { ...row, givenUp: false })
      return true
    },
  }
})
vi.mock('$lib/server/module-gate', async (original) => ({
  ...(await original<object>()),
  enqueueModulesForCurrentTenant: async () => h.ext.modules,
}))
// The lock of a committee is in the process: a run that a test leaves hanging stands for a process that died, which holds no lock.
vi.mock('$lib/server/governance/provisioning/mutex', () => ({
  withUnitLock: async (unitId: string, run: () => Promise<unknown>) => {
    h.ext.locked.push(unitId)
    return run()
  },
}))
vi.mock('$lib/server/governance/provisioning/member-remove-guard', async (original) => ({
  ...(await original<object>()),
  enqueueDormantRemoveOps: async (_unitId: string, userId: string, subsystems: string[]) => {
    h.ext.trace.push(`queue ${userId} ${subsystems.join('+')}`)
    return subsystems.map((s) => `op-${s}`)
  },
  activateRemoveOps: async (ids: string[]) => void h.ext.trace.push(`due ${ids.length}`),
  dropRemoveOps: async (ids: string[]) => void h.ext.trace.push(`drop ${ids.length}`),
}))
vi.mock('$lib/server/governance/org-units-db', async (original) => ({
  ...(await original<object>()),
  getOrgUnit: async (id: string) => ({ id, wants_matrix_room: true, wants_nextcloud_folder: true }),
  addOrgUnitMember: async () => ({}),
  isMemberOf: async (unitId: string, subject: string) => {
    if (h.ext.rosterDown) throw new Error('roster down')
    const person = h.people.find((p) => p.subject === subject)
    return h.memberships.some((m) => m.live && m.personId === person?.personId && m.orgUnitId === h.units.get(unitId)?.orgUnitId)
  },
}))
vi.mock('$lib/server/keycloak-admin', async (original) => ({
  ...(await original<object>()),
  getKeycloakAdminClientForCurrentTenant: () => {
    if (h.ext.noAdapters) throw new Error('no admin client')
    return {
      addUserToGroup: async (user: string, group: string) => h.ext.call('add', 'keycloak', group, user),
      removeUserFromGroup: async (user: string, group: string) => h.ext.call('remove', 'keycloak', group, user),
    }
  },
}))
vi.mock('$lib/server/modules/runtime-registry', async (original) => {
  const adapter = (system: string) => ({
    addMember: async (resource: string, user: string) => h.ext.call('add', system, resource, user),
    removeMember: async (resource: string, user: string) => h.ext.call('remove', system, resource, user),
  })
  return { ...(await original<object>()), buildModuleProvisioningSubsystems: () => ({ matrix: adapter('matrix'), nextcloud: adapter('nextcloud') }) }
})

vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/rate-limit', () => ({ requireInviteRateLimit: () => null }))
vi.mock('$lib/server/rollout', async (original) => ({ ...(await original<object>()), getRolloutFresh: async () => 'kernel', getRollout: async () => 'shadow' }))
vi.mock('$lib/server/tenant/context', async (original) => ({ ...(await original<object>()), getTenantOrNull: () => ({ primaryHost: 'tenant.example.org' }) }))
vi.mock('$lib/rights/can', async () => {
  const { evaluate } = await import('@gremion/rights')
  const { loadFacts } = await import('$lib/rights/load')
  return { can: async (user: { id: string }, right: never, scope: never) => !h.judged || evaluate(await loadFacts(user), right, scope) }
})
vi.mock('$lib/rights/load', async () => {
  const { vendorRoleFacts } = await import('@gremion/rights')
  const council = { roleKey: 'council_admin', bodyId: 'administration-body', resourceId: null }
  return {
    loadFacts: async () => ({
      now: new Date(),
      verwaltungBodyId: 'administration-body',
      grants: (h.actorGrants ?? [council]).map((g) => ({ kind: 'role', state: 'active', validFrom: new Date(0), validUntil: null, ...g })),
      unitBody: new Map([...h.units.keys()].map((id) => [id, 'body'])),
      // an office whose bundle holds the invite right and nothing else
      roles: vendorRoleFacts().set('ofc_invite', { capabilityKeys: ['idt.invite.send'], scopeLevel: 'body', state: 'active' }),
      disabledModules: new Set(),
      votingUnits: new Set(),
      officeUnits: new Set(),
      accountActive: true,
    }),
  }
})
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
vi.mock('./scope', async () => {
  const { can } = await import('$lib/rights/can')
  return {
  ROLE_KEY: /^[a-z][a-z0-9_]{1,39}$/,
  isUuid: (v: unknown) => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v),
  // as the real one: a scope that does not resolve is refused
  authorise: async (_event: unknown, user: { id: string }, right: never, scope: never) =>
    !h.judged || (scope !== null && (await can(user, right, scope))) ? null : { code: 'forbidden', scopeId: 'administration' },
  locateUnit: async (id: string) => {
    const row = h.units.get(id) ?? null
    return { scope: row === null ? null : { unit: row.appUnitId }, row }
  },
  reachFor: async () => ({ customerWide: true, units: [] }),
  scopeIdOf: async () => 'administration',
  }
})

vi.mock('./invite-reads', () => {
  const upTo = (at: number, until?: string | null) => until === undefined || until === null || at <= Number(until)
  const up = (read: string) => {
    if (h.modelDown.has(read)) throw new Error('model down')
  }
  /** A read that takes a turn of the event loop, so that reads that are started together are seen together. */
  const counted = async <T>(answer: () => T): Promise<T> => {
    h.reads.peak = Math.max(h.reads.peak, ++h.reads.running)
    await new Promise((r) => setTimeout(r, 0))
    h.reads.running--
    return answer()
  }
  return {
    roleLabels: async (keys: readonly string[]) => {
      up('roleLabels')
      h.labelReads.push([...keys])
      return new Map(keys.map((k) => [k, { labelDe: `${k} de`, labelEn: `${k} en` }]))
    },
    officeTitles: async (ids: readonly string[]) => {
      up('officeTitles')
      return new Map(ids.flatMap((id) => (h.seats.has(id) ? [[id, h.seats.get(id)!.title] as const] : [])))
    },
    personsByEmail: async (email: string) => h.people.filter((p) => p.email === email && p.state !== 'erased'),
    personBySubject: async (s: string) => h.people.find((p) => p.subject === s) ?? null,
    addressOfSubject: async () => null,
    today: async () => '2030-01-01',
    roleInfo: (key: string) => counted(() => ({ key, scopeLevel: key === 'council_admin' ? 'customer' : 'body', ownerOrgUnitId: null, active: true, privileged: key.endsWith('_admin') })),
    seatInfo: async (id: string) => {
      const seat = h.seats.get(id)
      return seat ? { seatId: id, orgUnitId: seat.orgUnitId, bodyId: 'body', active: true, single: true, heldBy: h.tenures.filter((t) => t.live && t.seatId === id).map((t) => t.personId), conferredRoleKey: null } : null
    },
    holdsPrivileged: async () => false,
    liveMembership: async (personId: string, orgUnitId: string, until?: string | null) => {
      up('liveMembership')
      const m = h.memberships.find((x) => x.live && x.personId === personId && x.orgUnitId === orgUnitId && upTo(x.at, until))
      return m ? { id: m.id, kind: m.kind, voting: m.voting } : null
    },
    liveTenure: async (personId: string, seatId: string) => h.tenures.find((t) => t.live && t.personId === personId && t.seatId === seatId)?.id ?? null,
    liveGrant: async (personId: string, key: string, orgUnitId: string | null, until?: string | null) =>
      h.grants.find((g) => g.live && g.personId === personId && g.key === key && g.orgUnitId === orgUnitId && upTo(g.at, until))?.id ?? null,
    openGrants: (ids: string[]) => counted(() => h.grants.filter((g) => g.live && ids.includes(g.id)).map((g) => ({ grantId: g.id, key: g.key, orgUnitId: g.orgUnitId, privileged: true }))),
    openTenure: async () => null,
    membershipOpen: (id: string) => {
      h.reads.memberships.push(id)
      return counted(() => {
        if (id === h.unreadableMembership) throw new Error('model down')
        return h.memberships.some((m) => m.id === id && m.live)
      })
    },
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
      startTenure: async (seatId: string, i: { personId: string }) => {
        await before('startTenure')
        const id = randomUUID()
        h.tenures.push({ id, personId: i.personId, seatId, live: true })
        return { id }
      },
      endMembership: async (id: string) => {
        await before('endMembership')
        h.memberships.find((m) => m.id === id)!.live = false
        h.ext.trace.push('end membership')
      },
    }),
}))
/**
 * The kernel's part of a refusal, which the app does not ask itself: a role is given or taken back only by somebody who holds a built-in role
 * that grants roles of its level (`roleIncludes` of the kernel's catalogue).
 */
const kernelReach = (key: string) => {
  if (!h.judged) return
  const level = VENDOR_ROLES.find((r) => r.key === key)!.scopeLevel
  const reaches = (h.actorGrants ?? [{ roleKey: 'council_admin' }]).some((g) => {
    const grants = VENDOR_ROLES.find((r) => r.key === g.roleKey)?.grants
    return grants === 'all' || (grants === 'body' && level === 'body')
  })
  if (!reaches) throw new KernelWriteError('granter_role_mismatch', 403)
}
vi.mock('$lib/server/roster/kernel-rights-writes', () => ({
  kernelRightsWrites: () => ({
    issueAuthzGrant: async (i: { subjectPersonId: string; key: string; resource?: { id: string } }) => {
      await before('issueAuthzGrant')
      kernelReach(i.key)
      const grantId = randomUUID()
      h.grants.push({ id: grantId, personId: i.subjectPersonId, key: i.key, orgUnitId: i.resource?.id ?? null, live: true, at: at() })
      return { grantId }
    },
    revokeAuthzGrant: async (id: string) => {
      await before('revokeAuthzGrant')
      const grant = h.grants.find((g) => g.id === id)!
      kernelReach(grant.key)
      grant.live = false
    },
  }),
}))

import { VENDOR_ROLES } from '@gremion/rights'
import de from '$lib/i18n/messages/de.json'
import en from '$lib/i18n/messages/en.json'
import { KcAdminError, type KcUser } from '$lib/server/keycloak-admin'
import { portDeps, resetPortDepsForTest } from '$lib/server/roster/kernel-port'
import { KernelWriteError } from '$lib/server/roster/kernel-writes'
import { ProjectionError } from '$lib/server/roster/realm-projection'
import { inviteDeps, inviteMember, listPending, resendInvite, revokeInvite, type InviteActor, type InviteKc } from './invite'
import { InviteRefusal } from './invite-errors'
import { personMark } from '$lib/server/members/person-mark'
import { addMember } from '$lib/server/governance/provisioning/orchestrator'
import { POST as invitePOST } from '../../../routes/api/members/invite/+server'
import { POST as resendPOST } from '../../../routes/api/members/invite/[id]/resend/+server'
import { POST as revokePOST } from '../../../routes/api/members/invite/[id]/revoke/+server'

// ---- the directory -----------------------------------------------------------------------------------------------------------

interface FakeUser {
  id: string
  firstName: string
  lastName: string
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
  const out = (u: FakeUser): KcUser => ({ id: u.id, username: `u${u.id.slice(0, 6)}`, email: u.email, firstName: u.firstName, lastName: u.lastName, enabled: u.enabled, emailVerified: false })
  const add = (email: string, o: Partial<FakeUser> = {}) => {
    const u: FakeUser = { id: randomUUID(), email, firstName: 'Grace', lastName: 'Sample', enabled: true, credentials: false, otp: false, ...o }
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
      return add(i.email, { firstName: i.firstName, lastName: i.lastName }).id
    },
    hasCredentials: async (id) => {
      enter('hasCredentials')
      return users.get(id)!.credentials
    },
    executeActionsEmail: async (id, actions, opts) => {
      enter('executeActionsEmail')
      // as Keycloak answers: a return address outside the client's exact list is a 400, and no mail goes
      if (opts?.redirectUri !== undefined && !returnAddresses(opts.clientId).includes(opts.redirectUri)) throw new KcAdminError(400, '{"errorMessage":"Invalid redirect uri."}')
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
  Object.assign(h, { rows: [], people: [], memberships: [], grants: [], tenures: [], labelReads: [], clock: 0, claims: 0, scopeUnreadable: false, unreadableMembership: null, audited: [], actorGrants: null, judged: false, reads: { running: 0, peak: 0, memberships: [] } })
  h.before.clear()
  h.units.clear()
  h.seats.clear()
  h.modelDown.clear()
  Object.assign(h.ext, { trace: [], marked: [], locked: [], ledgerDown: false, ledgerUnreadable: false, noAdapters: false, modules: { messages: true, files: true }, rosterDown: false })
  h.ext.fail.clear()
  h.ext.rows.clear()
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

  it.each([
    ['after other removals of the same revoke, is told as outcome unknown', { admin: true }, true],
    ['as the first removal, stays a plain request to sign in again', {}, false],
  ])('a membership end that asks to sign in again, %s', async (_name, over, outcomeUnknown) => {
    const first = await invite(body(U1, over))
    h.before.set('endMembership', () => {
      throw new KernelWriteError('sign_in_again', 403, { problem: 'sign-in-again' })
    })
    await expect(revokeInvite(actor, first.inviteId!)).rejects.toMatchObject({ code: 'sign_in_again', outcomeUnknown })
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

describe('the pending list takes away the buttons the server would answer with a refusal', () => {
  const officeOnly = () => (h.actorGrants = [{ roleKey: 'ofc_invite', bodyId: 'body', resourceId: U1 }])
  const itAdmin = () => (h.actorGrants = [{ roleKey: 'it_admin', bodyId: 'administration-body', resourceId: null }])
  const stored = (over: Record<string, unknown> = {}) => {
    const account = dir.add(`stored${h.rows.length}@example.org`)
    h.rows.push({
      id: randomUUID(), kcUserId: account.id, invitedBy: actor.id, invitedAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000), state: 'failed', resendCount: 0,
      lastErrorCode: null, claim: 'c0', placed: {}, language: 'de', unitId: U1, standing: 'voting', basis: null, seatId: null, roleKeys: [], admin: false, ...over,
    })
  }
  const buttons = async () => (await listPending(actor)).invites.map((i) => ({ canResend: i.canResend ?? true, canRevoke: i.canRevoke ?? true }))
  /**
   * What the server says to both acts on a stored invitation, each on the world as it is now: false where it refuses for a missing right. Any
   * other way an act can stop is thrown on.
   */
  const server = async (nth = 0) => {
    const world = structuredClone({ rows: h.rows, people: h.people, memberships: h.memberships, grants: h.grants })
    const id: string = h.rows[nth].id
    const allows = async (act: () => Promise<object>) => {
      h.judged = true
      try {
        const out = (await act()) as { result?: string; code?: string }
        if (out.result !== 'partial') return true
        // the kernel refused a write of a send that had started
        if (out.code === 'granter_role_mismatch') return false
        throw new Error(`unfinished for another reason: ${out.code}`)
      } catch (err) {
        if (err instanceof InviteRefusal && ['forbidden', 'unit_scope', 'no_granter_role'].includes(err.code)) return false
        if (err instanceof KernelWriteError && err.code === 'granter_role_mismatch') return false
        throw err
      } finally {
        h.judged = false
        Object.assign(h, structuredClone(world))
      }
    }
    return { canResend: await allows(() => resendInvite(actor, id)), canRevoke: await allows(() => revokeInvite(actor, id)) }
  }
  /** the account of the first stored invitation has its person in the model */
  const bound = () => h.people.push({ personId: 'p1', subject: h.rows[0].kcUserId, email: 'stored0@example.org', state: 'active' })
  const membership = (id = 'm1') => {
    h.memberships.push({ id, personId: 'p1', orgUnitId: h.units.get(U1)!.orgUnitId, kind: 'initiative_member', voting: true, live: true, at: 1 })
    return id
  }
  const councilRole = () => {
    h.grants.push({ id: 'g1', personId: 'p1', key: 'council_admin', orgUnitId: null, live: true, at: 1 })
    return { council_admin: 'g1' }
  }

  // a customer's pool of database connections is small
  it('reads the buttons of three invitations at a time, and nothing for one that was accepted', async () => {
    officeOnly()
    for (let i = 0; i < 9; i++) stored({ placed: { membershipId: membership(`m${i}`) } })
    stored({ state: 'applied', placed: { membershipId: membership('accepted') } })
    dir.users.get(h.rows.at(-1).kcUserId)!.credentials = true
    expect(await buttons()).toEqual(Array.from({ length: 9 }, () => ({ canResend: false, canRevoke: false })))
    expect(h.reads.peak).toBe(3)
    expect(h.reads.memberships.toSorted()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'])
  })

  it('each row carries its own buttons, also beside an accepted one', async () => {
    officeOnly()
    stored({ placed: { membershipId: membership() } })
    stored({ state: 'applied', placed: { membershipId: membership('accepted') } })
    dir.users.get(h.rows[1].kcUserId)!.credentials = true
    stored()
    const listed = (await listPending(actor)).invites
    expect(listed).toHaveLength(2)
    const revocable = new Map(listed.map((i) => [i.inviteId, i.canRevoke ?? true]))
    expect(revocable.get(h.rows[0].id)).toBe(false)
    expect(revocable.get(h.rows[2].id)).toBe(true)
  })

  it('reads one after the other within an invitation', async () => {
    officeOnly()
    h.grants.push({ id: 'g1', personId: 'p1', key: 'auditor', orgUnitId: null, live: true, at: 1 }, { id: 'g2', personId: 'p1', key: 'finance', orgUnitId: null, live: true, at: 1 })
    stored({ placed: { grants: { auditor: 'g1', finance: 'g2' } } })
    expect(await buttons()).toHaveLength(1)
    expect(h.reads.peak).toBe(1)
  })

  it('a council admin keeps every button, and the rows say nothing about it', async () => {
    await invite(body(U1, { admin: true }))
    const [entry] = (await listPending(actor)).invites
    expect(Object.keys(entry!).filter((k) => k.startsWith('can'))).toEqual([])
    expect(await server()).toEqual({ canResend: true, canRevoke: true })
  })

  it('the invite right alone: nothing to send again, and an invitation that placed nothing can still be taken back', async () => {
    officeOnly()
    stored()
    expect(await buttons()).toEqual([{ canResend: false, canRevoke: true }])
    expect(await server()).toEqual({ canResend: false, canRevoke: true })
  })

  it('the invite right alone cannot take back what placed a membership', async () => {
    officeOnly()
    stored({ placed: { membershipId: membership() } })
    expect(await buttons()).toEqual([{ canResend: false, canRevoke: false }])
    expect(await server()).toEqual({ canResend: false, canRevoke: false })
  })

  // the membership alone would take the button away (see above): only the unanswered write keeps it
  it('a write whose answer was lost keeps the button', async () => {
    officeOnly()
    stored({ placed: { membershipId: membership(), intent: ['membership', 'tenure'] } })
    expect((await buttons())[0]!.canRevoke).toBe(true)
    // the button stays although the act is refused: what the lost write made is not known
    expect((await server()).canRevoke).toBe(false)
  })

  it('a role the person holds already, given beside the invitation, is not one still to be given', async () => {
    itAdmin()
    stored({ unitId: null, standing: null, roleKeys: ['council_admin'] })
    bound()
    councilRole()
    expect(await buttons()).toEqual([{ canResend: true, canRevoke: true }])
    expect(await server()).toEqual({ canResend: true, canRevoke: true })
  })

  it('a row that cannot be read keeps its buttons and the list still answers', async () => {
    officeOnly()
    stored({ placed: { membershipId: membership() } })
    stored()
    h.unreadableMembership = 'm1'
    // newest first: the row that placed nothing is judged as ever, the unreadable one is left as it was
    expect((await buttons()).sort((a, b) => Number(a.canResend) - Number(b.canResend))).toEqual([
      { canResend: false, canRevoke: true },
      { canResend: true, canRevoke: true },
    ])
    expect(logged.filter((l) => l.includes('limits_unread'))).toHaveLength(1)
    expect(await server(1)).toEqual({ canResend: false, canRevoke: true })
    // the buttons the unreadable one keeps: taking it back fails on the same read
    await expect(revokeInvite(actor, h.rows[0].id)).rejects.toThrow('model down')
  })

  it('an IT admin cannot take back a role of the whole organisation, and may send it again while it is in place', async () => {
    itAdmin()
    stored({ unitId: null, standing: null, roleKeys: ['council_admin'], placed: { grants: councilRole() } })
    bound()
    expect(await buttons()).toEqual([{ canResend: true, canRevoke: false }])
    expect(await server()).toEqual({ canResend: true, canRevoke: false })
  })

  it('an IT admin cannot send an invitation whose role of the whole organisation is still to be given', async () => {
    itAdmin()
    stored({ unitId: null, standing: null, roleKeys: ['council_admin'] })
    expect(await buttons()).toEqual([{ canResend: false, canRevoke: true }])
    expect(await server()).toEqual({ canResend: false, canRevoke: true })
  })

  it('an IT admin may do both where the invitation only made a committee admin', async () => {
    itAdmin()
    stored({ admin: true })
    expect(await buttons()).toEqual([{ canResend: true, canRevoke: true }])
    expect(await server()).toEqual({ canResend: true, canRevoke: true })
  })
})

// ---- the end of the link -----------------------------------------------------------------------------------------------------

describe('when the link of an invitation ends', () => {
  const LIFE = 259_200_000
  const START = Date.parse('2030-03-01T10:00:00.000Z')
  const iso = (ms: number) => new Date(ms).toISOString()
  const listed = async () => (await listPending(actor)).invites[0]!
  /** The mail call takes `takes` ms and then answers, or fails with `error`. */
  function mail(takes = 0, error: Error | null = null) {
    dir.kc.executeActionsEmail = async () => {
      vi.setSystemTime(Date.now() + takes)
      if (error) throw error
    }
  }
  const refused = () => new KcAdminError(400, 'refused')
  const lost = () => new Error('time-out')

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(START)
    actor.authTime = Math.floor(START / 1000)
  })
  afterEach(() => vi.useRealTimers())

  it('is counted from before the mail call, so that it is never later than the real one, and is in the answer and the list', async () => {
    mail(9_000)
    const first = await invite()
    expect(first.linkEndsAt).toBe(iso(START + LIFE))
    expect(await listed()).toMatchObject({ expiresAt: iso(START + LIFE), mayEndAt: null, expired: false })
    vi.setSystemTime(START + LIFE)
    expect((await listed()).expired).toBe(true)
  })

  it('the invite route answers it', async () => {
    mail()
    const request = new Request('http://localhost/api/members/invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()) })
    const answer = await invitePOST({ locals: { user: actor }, params: {}, request, url: new URL(request.url) } as never)
    expect(((await answer.json()) as { data: { linkEndsAt: string } }).data.linkEndsAt).toBe(iso(START + LIFE))
  })

  it('there is none after a mail that was refused', async () => {
    mail(0, refused())
    expect((await invite()).linkEndsAt).toBeUndefined()
    vi.setSystemTime(START + 2 * LIFE)
    expect(await listed()).toMatchObject({ expiresAt: null, mayEndAt: null, expired: false })
  })

  it('a resend moves it, and a refused resend keeps the end of the earlier link', async () => {
    mail()
    const first = await invite()
    vi.setSystemTime(START + 60_000)
    expect((await resendInvite(actor, first.inviteId!)).linkEndsAt).toBe(iso(START + 60_000 + LIFE))
    vi.setSystemTime(START + 120_000)
    mail(0, refused())
    expect((await resendInvite(actor, first.inviteId!)).linkEndsAt).toBeUndefined()
    expect(await listed()).toMatchObject({ expiresAt: iso(START + 60_000 + LIFE), mayEndAt: null })
  })

  it('a mail that may have gone says until when its link would work, and is not called expired before that', async () => {
    mail(9_000, lost())
    expect((await invite()).linkEndsAt).toBeUndefined()
    expect(await listed()).toMatchObject({ expiresAt: null, mayEndAt: iso(START + LIFE), expired: false })
    vi.setSystemTime(START + LIFE)
    expect((await listed()).expired).toBe(true)
  })

  it('a refused resend after that keeps what may have gone', async () => {
    mail(0, lost())
    const first = await invite()
    vi.setSystemTime(START + 60_000)
    mail(0, refused())
    await resendInvite(actor, first.inviteId!)
    expect(await listed()).toMatchObject({ expiresAt: null, mayEndAt: iso(START + LIFE) })
  })

  it('a confirmed resend after that replaces what may have gone', async () => {
    mail(0, lost())
    const first = await invite()
    vi.setSystemTime(START + 60_000)
    mail()
    await resendInvite(actor, first.inviteId!)
    expect(await listed()).toMatchObject({ expiresAt: iso(START + 60_000 + LIFE), mayEndAt: null })
  })

  it('a confirmed link and a later one that may have gone are both said, and it runs out with the later', async () => {
    mail()
    const first = await invite()
    vi.setSystemTime(START + 60_000)
    mail(0, lost())
    await resendInvite(actor, first.inviteId!)
    vi.setSystemTime(START + LIFE)
    expect(await listed()).toMatchObject({ expiresAt: iso(START + LIFE), mayEndAt: iso(START + 60_000 + LIFE), expired: false })
  })

  it('an invitation sent before the end was recorded shows the expiry of its row, one that was never sent shows none', async () => {
    mail()
    await invite()
    delete row().placed.linkEndsAt
    expect((await listed()).expiresAt).toBe(row().expiresAt.toISOString())
    delete row().placed.mail
    expect(await listed()).toMatchObject({ expiresAt: null, expired: false })
  })
})

// ---- what the invitation gives ---------------------------------------------------------------------------------------------

describe('the pending list says what access an invitation gives, as the model holds it', () => {
  const SEAT = randomUUID()
  const listed = async () => (await listPending(actor)).invites
  const only = async () => (await listed())[0]!
  const full = () => body(U1, { seatId: SEAT, roleKeys: ['treasurer', 'council_admin'], admin: true })
  beforeEach(() => void h.seats.set(SEAT, { orgUnitId: h.units.get(U1)!.orgUnitId, title: 'Kasse' }))

  it('committee, office, roles and the committee admin, each as given', async () => {
    await invite(full())
    expect(await only()).toMatchObject({
      standing: 'voting',
      access: {
        standing: true,
        office: { title: 'Kasse', given: true },
        roles: [
          { key: 'treasurer', labelDe: 'treasurer de', labelEn: 'treasurer en', given: true },
          { key: 'council_admin', labelDe: 'council_admin de', labelEn: 'council_admin en', given: true },
        ],
        admin: true,
      },
    })
  })

  it('what a run could not write is said to be not given', async () => {
    h.before.set('startMembership', () => {
      throw new KernelWriteError('kernel_unavailable', 503)
    })
    await invite(full())
    expect(await only()).toMatchObject({
      standing: 'voting',
      access: { standing: false, office: { title: 'Kasse', given: false }, roles: [{ given: false }, { given: false }], admin: false },
    })
  })

  it('shows the standing the person has now, not the one once chosen', async () => {
    await invite()
    h.memberships[0]!.voting = false
    h.memberships[0]!.kind = 'non_voting_helper'
    expect(await only()).toMatchObject({ standing: 'non_voting', access: { standing: true, office: null, roles: [], admin: null } })
  })

  it('an invitation into no committee has no standing to give', async () => {
    await invite(body(null, { roleKeys: ['council_admin'] }))
    expect(await only()).toMatchObject({ standing: null, access: { standing: null, office: null, roles: [{ key: 'council_admin', given: true }], admin: null } })
  })

  it('reads the labels once for the whole list', async () => {
    await invite(body(U1, { roleKeys: ['treasurer'] }))
    await invite(body(U1, { email: 'b.example@example.org', roleKeys: ['treasurer'] }))
    h.labelReads.length = 0
    await listed()
    expect(h.labelReads).toEqual([['treasurer']])
  })

  it('a model that cannot be read leaves the row listed, says nothing it does not know, and it can still be revoked', async () => {
    await invite(full())
    h.modelDown.add('liveMembership').add('roleLabels').add('officeTitles')
    const one = await only()
    expect(one).toMatchObject({
      standing: 'voting',
      access: { standing: null, office: { title: null, given: null }, roles: [{ key: 'treasurer', labelDe: null, given: null }, { given: null }], admin: null },
    })
    expect(logged.join('\n')).toContain('access_unreadable')
    h.modelDown.clear()
    await expect(revokeInvite(actor, one.inviteId)).resolves.toMatchObject({ inviteId: one.inviteId })
  })

  it('says when the account is switched off', async () => {
    await invite()
    expect((await only()).accountOff).toBe(false)
    dir.users.get(row().kcUserId)!.enabled = false
    expect((await only()).accountOff).toBe(true)
  })

  it('two invitees with one name are told apart, and the account ids stay inside', async () => {
    await invite()
    await invite(body(U1, { email: 'b.example@example.org' }))
    await invite(body(U1, { email: 'c.example@example.org', firstName: 'Grace', lastName: 'Sample' }))
    const names = (await listed()).map((i) => i.name)
    expect(new Set(names)).toEqual(new Set([`Ada Example (${personMark(h.rows[0].kcUserId)})`, `Ada Example (${personMark(h.rows[1].kcUserId)})`, 'Grace Sample']))
    expect(JSON.stringify(await listed())).not.toContain(h.rows[0].kcUserId)
  })

  it('an inviting person who shares the name of the invited one is told apart too', async () => {
    await invite()
    dir.users.set(actor.id, { ...dir.users.get(row().kcUserId)!, id: actor.id })
    const one = await only()
    expect(one.name).toBe(`Ada Example (${personMark(row().kcUserId)})`)
    expect(one.invitedBy.name).toBe(`Ada Example (${personMark(actor.id)})`)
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

// ---- the external systems of the committee ------------------------------------------------------------------------------------

const SYSTEMS = ['keycloak', 'matrix', 'nextcloud']
const calls = (op: 'add' | 'remove') => h.ext.trace.filter((l) => l.startsWith(`${op} `))
const callsFor = (op: 'add' | 'remove', user: string, systems = SYSTEMS) => systems.map((s) => `${op} ${s} ${s}-of-${U1} ${user}`)
const subject = () => [...dir.users.values()][0]!.id

describe('a placement reaches the group, the room and the folder of the committee', () => {
  it('for a new account', async () => {
    expect(await invite()).toMatchObject({ result: 'created', warnings: [] })
    expect(calls('add')).toEqual(callsFor('add', subject()))
  })

  it('for an account that is there already and is placed directly', async () => {
    const u = dir.add(ADDRESS, { credentials: true })
    expect(await invite()).toMatchObject({ result: 'existing_placed', warnings: [] })
    expect(calls('add')).toEqual(callsFor('add', u.id))
  })

  it('again at a resend', async () => {
    const first = await invite()
    h.ext.trace.length = 0
    expect(await resendInvite(actor, first.inviteId!)).toMatchObject({ result: 'resent', warnings: [] })
    expect(calls('add')).toEqual(callsFor('add', subject()))
  })

  it('at the run that resumes after the answer of the placement was lost', async () => {
    h.before.set('startMembership', () => {
      h.before.delete('startMembership')
      h.memberships.push({ id: 'unanswered', personId: h.people[0]!.personId, orgUnitId: h.units.get(U1)!.orgUnitId, kind: 'initiative_member', voting: true, live: true, at: ++h.clock })
      throw new KernelWriteError('kernel_timeout', 502, { outcomeUnknown: true })
    })
    expect(await invite()).toMatchObject({ result: 'partial', code: 'outcome_unknown' })
    expect(await invite()).toMatchObject({ result: 'created' })
    expect(calls('add')).toEqual(callsFor('add', subject()))
  })

  it('and nothing is asked of them for a person who is placed nowhere', async () => {
    expect(await invite(body(null))).toMatchObject({ result: 'created', warnings: [] })
    expect(h.ext.trace).toEqual([])
  })

  const behind = [{ code: 'provisioning_incomplete' }]
  const unrecorded = [{ code: 'provisioning_incomplete', detail: 'repeat_not_recorded' }]
  const ledgerRow = (system: string) => h.ext.rows.get(`${U1}/${system}`)
  const failedRow = (system: string, lastError: string, over: { external_id?: string | null; givenUp?: boolean } = {}) =>
    h.ext.rows.set(`${U1}/${system}`, { status: 'failed', external_id: `${system}-of-${U1}`, last_error: lastError, givenUp: true, ...over })

  it('a service that fails leaves the placement, is recorded for the worker and is named in the answer; a repeat makes it up', async () => {
    h.ext.fail.add('add nextcloud')
    const first = await invite()
    expect(first).toMatchObject({ result: 'created', steps: { placement: 'ok', mail: 'ok' }, warnings: [{ code: 'provisioning_incomplete' }] })
    expect(calls('add')).toEqual(callsFor('add', subject(), ['keycloak', 'matrix']))
    expect(h.ext.marked).toEqual(['nextcloud member add: service down'])
    expect([row().state, liveMemberships().length, dir.mails().length]).toEqual(['applied', 1, 1])
    expect(ledgerRow('nextcloud')).toMatchObject({ status: 'failed', givenUp: false })

    h.ext.fail.clear()
    h.ext.trace.length = 0
    // the add is made now; the answer still names the row, which is failed until the worker's pass has run
    expect((await resendInvite(actor, first.inviteId!)).warnings).toEqual(behind)
    expect(calls('add')).toEqual(callsFor('add', subject()))

    h.ext.rows.clear() // the worker's pass finished the row
    expect(await resendInvite(actor, first.inviteId!)).toMatchObject({ result: 'resent', warnings: [] })
  })

  it('a row the worker had given up is named in the answer and taken up again, with the add where the resource is there', async () => {
    failedRow('nextcloud', 'member add: service down')
    h.ext.fail.add('add nextcloud')
    expect((await invite()).warnings).toEqual(behind)
    expect(calls('add')).toEqual(callsFor('add', subject(), ['keycloak', 'matrix']))
    expect(h.ext.marked).toEqual(['nextcloud member add: service down'])
    expect(ledgerRow('nextcloud')).toMatchObject({ status: 'failed', givenUp: false })
  })

  it.each([
    ['that was never finished', 'ensure: service down', 'half-made'],
    ['that was never made', 'ensure: service down', null],
  ])('a resource %s is not asked to add, is named in the answer and stays for the worker', async (_what, lastError, externalId) => {
    failedRow('nextcloud', lastError, { external_id: externalId })
    expect((await invite()).warnings).toEqual(behind)
    expect(calls('add')).toEqual(callsFor('add', subject(), ['keycloak', 'matrix']))
    expect(ledgerRow('nextcloud')).toMatchObject({ status: 'failed', givenUp: false, last_error: lastError })
  })

  it('a failed row of a module that is switched off owes nothing', async () => {
    h.ext.modules = { messages: false, files: true }
    failedRow('matrix', 'ensure: service down', { external_id: null })
    expect((await invite()).warnings).toEqual([])
    expect(ledgerRow('matrix')).toMatchObject({ givenUp: true })
  })

  it('a ledger that cannot be read is a warning, and the add is queued on the identity row', async () => {
    h.ext.ledgerUnreadable = true
    expect((await invite()).warnings).toEqual(behind)
    expect(calls('add')).toEqual([])
    expect(ledgerRow('keycloak')).toMatchObject({ status: 'failed', givenUp: false })
  })

  it('a ledger that can neither be read nor written promises no repeat', async () => {
    h.ext.ledgerUnreadable = true
    h.ext.ledgerDown = true
    expect((await invite()).warnings).toEqual(unrecorded)
  })

  it('systems that cannot be reached at all promise no repeat', async () => {
    h.ext.noAdapters = true
    expect((await invite()).warnings).toEqual(unrecorded)
    expect(row().state).toBe('applied')
  })

  it('the same request again, while the invitation is good, names a service that is still behind', async () => {
    h.ext.fail.add('add nextcloud')
    await invite()
    h.ext.trace.length = 0
    expect(await invite()).toMatchObject({ result: 'existing_placed', warnings: behind })
    expect(calls('add')).toEqual(callsFor('add', subject(), ['keycloak', 'matrix']))
  })

  it('the committee add route answers for its own fan-out as before', async () => {
    failedRow('nextcloud', 'member add: service down')
    expect(await addMember(U1, 'account-1', 'unelected', null, null)).toMatchObject({ overall: 'ok' })
    expect(calls('add')).toEqual(callsFor('add', 'account-1', ['keycloak', 'matrix']))
    expect(ledgerRow('nextcloud')).toMatchObject({ givenUp: true })
  })

  it('a failure that cannot be recorded either is still a warning, not an error, and promises no repeat', async () => {
    h.ext.fail.add('add matrix')
    h.ext.ledgerDown = true
    const answer = await invite()
    expect(answer).toMatchObject({ result: 'created' })
    expect(answer.warnings).toEqual(unrecorded)
    // the systems after the failing one are still asked
    expect(calls('add')).toEqual(callsFor('add', subject(), ['keycloak', 'nextcloud']))
    expect(row().state).toBe('applied')
  })

  it('a direct placement completes an unfinished invitation although a service failed', async () => {
    h.before.set('startMembership', () => {
      h.before.delete('startMembership')
      throw new KernelWriteError('kernel_unavailable', 503)
    })
    await invite()
    expect(row().state).toBe('failed')
    dir.users.get(subject())!.credentials = true
    h.ext.fail.add('add matrix')
    expect(await invite()).toMatchObject({ result: 'existing_placed', warnings: [{ code: 'provisioning_incomplete' }] })
    expect(row().state).toBe('applied')
  })

  it('the route sends the warning with its own text', async () => {
    h.ext.fail.add('add matrix')
    const user = { id: actor.id, roles: [], groups: [], loa: 2, authTime: actor.authTime, email: actor.email }
    const request = new Request('http://localhost/api/members/invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()) })
    const answer = (await (await invitePOST({ locals: { user }, params: {}, request, url: new URL(request.url) } as never)).json()) as { warnings: unknown[] }
    const text = (c: unknown) => (c as Record<string, string>)['api.rights.provisioning_incomplete']
    expect(answer.warnings).toEqual([{ code: 'provisioning_incomplete', error: expect.stringMatching(/./) }])
    expect([text(de), text(en)]).toContain((answer.warnings[0] as { error: string }).error)
  })

  it('the route sends a text without a promise when no repeat is recorded', async () => {
    h.ext.fail.add('add matrix')
    h.ext.ledgerDown = true
    const user = { id: actor.id, roles: [], groups: [], loa: 2, authTime: actor.authTime, email: actor.email }
    const request = new Request('http://localhost/api/members/invite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body()) })
    const answer = (await (await invitePOST({ locals: { user }, params: {}, request, url: new URL(request.url) } as never)).json()) as { warnings: { error: string }[] }
    const text = (c: unknown) => (c as Record<string, string>)['api.rights.provisioning_not_recorded']
    expect(answer.warnings).toEqual([{ code: 'provisioning_incomplete', detail: 'repeat_not_recorded', error: expect.stringMatching(/./) }])
    expect([text(de), text(en)]).toContain(answer.warnings[0]!.error)
  })
})

describe('taking an invitation back takes the person out of the group, the room and the folder', () => {
  /** an invitation with a committee, and the trace of the invite forgotten */
  async function invited(over: Record<string, unknown> = {}) {
    const first = await invite(body(U1, over))
    h.ext.trace.length = 0
    return { id: first.inviteId!, user: subject() }
  }

  describe('asks the caller to confirm before the first removal', () => {
    const again = () => new Response(null, { status: 403 })

    it('a confirmation that answers stops the revoke: nothing is removed and the invitation stays open', async () => {
      const { id } = await invited()
      const before = row().state
      await expect(revokeInvite(actor, id, 'site', again)).rejects.toMatchObject({ name: 'InviteSignInAgain' })
      expect(row().state).toBe(before)
      expect(liveMemberships()).toHaveLength(1)
      expect(h.ext.trace).toEqual([])
    })

    it('a confirmation that passes lets it go on', async () => {
      const { id } = await invited()
      await revokeInvite(actor, id, 'site', () => null)
      expect(liveMemberships()).toHaveLength(0)
    })
  })

  it('the removal is queued before the membership ends and carried out after it', async () => {
    const { id, user } = await invited()
    expect((await revokeInvite(actor, id)).warnings).toEqual([])
    expect(h.ext.trace).toEqual([`queue ${user} keycloak+matrix+nextcloud`, 'end membership', 'due 3', ...callsFor('remove', user)])
    expect(h.ext.locked).toEqual([U1])
  })

  it('a removal that is refused leaves nothing queued', async () => {
    const { id, user } = await invited()
    h.before.set('endMembership', () => {
      throw new KernelWriteError('last_council_admin', 409, { problem: 'last-council-admin' } as never)
    })
    await expect(revokeInvite(actor, id)).rejects.toMatchObject({ code: 'last_council_admin' })
    expect(h.ext.trace).toEqual([`queue ${user} keycloak+matrix+nextcloud`, 'drop 3'])
  })

  it('a removal with an unknown outcome stays queued for the worker', async () => {
    const { id, user } = await invited()
    h.before.set('endMembership', () => {
      throw new KernelWriteError('kernel_timeout', 502, { outcomeUnknown: true })
    })
    await expect(revokeInvite(actor, id)).rejects.toMatchObject({ code: 'kernel_timeout' })
    expect(h.ext.trace).toEqual([`queue ${user} keycloak+matrix+nextcloud`])
  })

  it('another live membership of the committee keeps the access', async () => {
    const { id } = await invited()
    h.memberships.push({ id: 'other', personId: h.people[0]!.personId, orgUnitId: h.units.get(U1)!.orgUnitId, kind: 'non_voting_helper', voting: false, live: true, at: ++h.clock })
    expect((await revokeInvite(actor, id)).warnings).toEqual([])
    expect(liveMemberships().map((m) => m.id)).toEqual(['other'])
    expect(calls('remove')).toEqual([])
  })

  it('a roster that cannot be asked leaves the removal to the worker, says so and logs the class of the error', async () => {
    const { id } = await invited()
    h.ext.rosterDown = true
    expect((await revokeInvite(actor, id)).warnings).toEqual([{ code: 'provisioning_incomplete' }])
    expect([row().state, calls('remove')]).toEqual(['revoked', []])
    expect(h.ext.trace).toContain('due 3')
    expect(logged.filter((l) => l.includes('code roster_unreadable, Error'))).toHaveLength(1)
    expect(logged.join('\n')).not.toContain('roster down')
  })

  it('a service that fails is recorded for the worker and named in the answer', async () => {
    const { id, user } = await invited()
    h.ext.fail.add('remove nextcloud')
    expect((await revokeInvite(actor, id)).warnings).toEqual([{ code: 'provisioning_incomplete' }])
    expect(calls('remove')).toEqual(callsFor('remove', user, ['keycloak', 'matrix']))
    expect(h.ext.marked).toEqual(['nextcloud member remove: service down'])
    expect(row().state).toBe('revoked')
  })

  it('a removal failure that cannot be recorded either is still a warning, and the invitation ends revoked', async () => {
    const { id } = await invited()
    h.ext.fail.add('remove matrix')
    h.ext.ledgerDown = true
    expect((await revokeInvite(actor, id)).warnings).toEqual([{ code: 'provisioning_incomplete' }])
    expect([row().state, liveMemberships().length]).toEqual(['revoked', 0])
  })

  it('nothing is queued for an invitation that placed nobody, nor by a repeat', async () => {
    const unplaced = await invite(body(null))
    await revokeInvite(actor, unplaced.inviteId!)
    expect(h.ext.trace).toEqual([])

    dir.users.get(subject())!.enabled = true
    const { id } = await invited()
    await revokeInvite(actor, id)
    h.ext.trace.length = 0
    await revokeInvite(actor, id)
    expect(h.ext.trace).toEqual([])
  })
})
