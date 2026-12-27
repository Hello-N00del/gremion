// Invitations (user management, U20a; Review Focus 5) against the app database, the kernel model, the stand-in kernel on a real socket and a
// fake Keycloak directory, through the route handlers and with the REAL shared right check and realm-role projection.
//
// The shared test database: every file runs one after another against ONE database. The world rebuilds the kernel model, and this file empties
// `member_invite` before and after each test, so no later file finds a row of it.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '$lib/server/db'
import { __resetRateLimits, RATE_LIMITS } from '$lib/server/rate-limit'
import { resetRolloutCacheForTest, setRollout } from '$lib/server/rollout'
import { KcAdminError, KcUserExistsError, type KcUser } from '$lib/server/keycloak-admin'
import { portDeps } from '$lib/server/roster/kernel-port'
import { kernelRead } from '$lib/server/roster/kernel-read'
import { projectRealmRoles } from '$lib/server/roster/realm-projection'
import { kernelWrite } from '$lib/server/roster/system-writer'
import { TENANT_HOST } from '$lib/server/roster/testing/port-world'
import { startRightsWorld, type Person, type RightsWorld, type Unit } from './testing/world'
import { inviteDeps, type InviteKc } from './invite'

import { POST as invitePOST } from '../../../routes/api/members/invite/+server'
import { POST as resendPOST } from '../../../routes/api/members/invite/[id]/resend/+server'
import { POST as revokePOST } from '../../../routes/api/members/invite/[id]/revoke/+server'
import { GET as pendingGET } from '../../../routes/api/members/invite/pending/+server'

// ---- the directory ------------------------------------------------------------------------------------------------------------

interface FakeUser {
  id: string
  username: string
  email: string
  firstName: string
  lastName: string
  enabled: boolean
  credentials: boolean
  otp: boolean
}

function fakeDirectory() {
  const users = new Map<string, FakeUser>()
  const calls: string[] = []
  const created: { id: string; email: string; locale: string; requiredActions: string[] }[] = []
  const mails: { userId: string; actions: string[]; opts: unknown }[] = []
  const requiredActions: { userId: string; actions: string[] }[] = []
  const state = {
    /** every call fails the test: nothing may reach the directory */
    forbidden: false,
    down: new Set<string>(),
    mailError: null as Error | null,
    onCreate: null as null | (() => Promise<void>),
  }
  const enter = (op: string) => {
    calls.push(op)
    if (state.forbidden) throw new Error(`the directory must not be called (${op})`)
    if (state.down.has(op)) throw new Error('directory down')
  }
  const byEmail = (email: string) => [...users.values()].find((u) => u.email === email.trim().toLowerCase())
  const out = (u: FakeUser): KcUser => ({ id: u.id, username: u.username, email: u.email, firstName: u.firstName, lastName: u.lastName, enabled: u.enabled, emailVerified: false })
  const add = (email: string, o: Partial<FakeUser> = {}): FakeUser => {
    const u: FakeUser = { id: randomUUID(), username: `h${users.size}${randomUUID().slice(0, 6)}`, email: email.toLowerCase(), firstName: 'Grace', lastName: 'Sample', enabled: true, credentials: false, otp: false, ...o }
    users.set(u.id, u)
    return u
  }
  const kc: InviteKc = {
    async findUserByEmail(email) {
      enter('findUserByEmail')
      const u = byEmail(email)
      return u ? out(u) : null
    },
    async createInvitedUser(i) {
      enter('createInvitedUser')
      await Promise.resolve()
      if (byEmail(i.email)) throw new KcUserExistsError('user_exists')
      const u = add(i.email, { firstName: i.firstName, lastName: i.lastName })
      created.push({ id: u.id, email: u.email, locale: i.locale, requiredActions: [...i.requiredActions] })
      await state.onCreate?.()
      return u.id
    },
    async hasCredentials(id) {
      enter('hasCredentials')
      return users.get(id)!.credentials
    },
    async executeActionsEmail(userId, actions, opts) {
      enter('executeActionsEmail')
      if (state.mailError) throw state.mailError
      mails.push({ userId, actions: [...actions], opts })
    },
    async getUser(id) {
      enter('getUser')
      const u = users.get(id)
      if (!u) throw new Error('User not found')
      return out(u)
    },
    async updateUser(id, data) {
      enter('updateUser')
      if (data.enabled !== undefined) users.get(id)!.enabled = data.enabled
    },
    async addRequiredActions(userId, actions) {
      enter('addRequiredActions')
      requiredActions.push({ userId, actions: [...actions] })
    },
    async hasOtpCredential(id) {
      enter('hasOtpCredential')
      return users.get(id)!.otp
    },
  }
  return { kc, users, calls, created, mails, requiredActions, state, add }
}

// ---- the world ----------------------------------------------------------------------------------------------------------------

let w: RightsWorld
let dir: ReturnType<typeof fakeDirectory>
let council: Person
let u1: Unit
let u2: Unit
let admin1: Person
let nobody: Person
let floor = 0
const SAVED_KC = inviteDeps.kc

const now = () => Math.floor(Date.now() / 1000)
const byText = (a: unknown, b: unknown) => String(a).localeCompare(String(b))
type Handler = (e: never) => Promise<Response>
interface Opts {
  body?: unknown
  params?: Record<string, string>
  loa?: number
  authTime?: number
  email?: string
}

async function call(handler: unknown, p: Person | null, o: Opts = {}, method = 'POST'): Promise<Response> {
  const user = p === null ? null : { id: p.sub, roles: [], groups: [], loa: o.loa ?? 2, authTime: o.authTime ?? now(), signInAt: now(), email: o.email ?? `${p.handle}@example.org` }
  const url = 'http://localhost/api/members/invite'
  const event = {
    locals: { user },
    params: o.params ?? {},
    url: new URL(url),
    request: new Request(url, { method, headers: { 'content-type': 'application/json' }, ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }) }),
  }
  return w.as(p?.sub ?? randomUUID(), () => (handler as Handler)(event as never))
}
const json = async (r: Response) => (await r.json()) as Record<string, any>
const invite = (p: Person | null, body: Record<string, unknown>, o: Opts = {}) => call(invitePOST, p, { ...o, body })
const resend = (p: Person | null, id: string, o: Opts = {}) => call(resendPOST, p, { ...o, params: { id } })
const revoke = (p: Person | null, id: string, o: Opts = {}) => call(revokePOST, p, { ...o, params: { id } })
const pending = (p: Person | null) => call(pendingGET, p, {}, 'GET')

const stale = { loa: 1, authTime: 1 }

const newBody = (over: Record<string, unknown> = {}) => ({ firstName: 'Ada', lastName: 'Example', email: 'ada.example@example.org', language: 'de', ...over })
const placed = (unit: Unit, standing = 'voting', over: Record<string, unknown> = {}) => newBody({ unitId: unit.appUnitId, standing, ...over })

interface InviteRowT {
  id: string
  kc_user_id: string
  state: string
  unit_id: string | null
  standing: string | null
  resend_count: number
  last_error_code: string | null
  expires_at: Date
  applied_at: Date | null
  invited_by: string
  placed: Record<string, any>
}
const rows = async () => (await getDb()`SELECT * FROM member_invite ORDER BY invited_at, id`) as unknown as InviteRowT[]
const memberships = (subject: string) =>
  kernelRead(
    async (tx) =>
      (await tx`
        SELECT m.membership_id::text AS id, coalesce(u.app_unit_id, u.org_unit_id)::text AS unit, m.participation_kind AS kind, m.voting, idt.is_live(m.valid_from, m.valid_until, m.ended_at) AS live
          FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id
         WHERE p.idp_subject = ${subject} ORDER BY m.created_at`) as unknown as { id: string; unit: string; kind: string; voting: boolean; live: boolean }[],
  )
const liveGrants = (subject: string) =>
  kernelRead(
    async (tx) =>
      (await tx`
        SELECT g.grant_id::text AS id, coalesce(g.role_key, g.capability_key) AS key, g.source, g.resource_id::text AS resource FROM idt.authz_grant g
          JOIN idt.person p ON p.person_id = g.subject_person_id
         WHERE p.idp_subject = ${subject} AND g.state IN ('active', 'scheduled') AND (g.valid_until IS NULL OR g.valid_until > now())`) as unknown as { id: string; key: string; source: string; resource: string | null }[],
  )
const tenures = (subject: string) =>
  kernelRead(
    async (tx) =>
      (await tx`SELECT t.tenure_id::text AS id, t.seat_id::text AS seat, idt.is_live(t.starts_on, t.ended_on, t.ended_at) AS live FROM idt.tenure t JOIN idt.person p ON p.person_id = t.person_id WHERE p.idp_subject = ${subject}`) as unknown as { id: string; seat: string; live: boolean }[],
  )
const audits = async (field: string) =>
  (await getDb()`SELECT user_id, new_value FROM audit_log WHERE field = ${field} AND id > ${floor} ORDER BY id`) as unknown as { user_id: string; new_value: string }[]
const allAudits = async () => (await getDb()`SELECT field, new_value, old_value FROM audit_log WHERE id > ${floor}`) as unknown as { field: string; new_value: string; old_value: string | null }[]
const realmRolesOf = (subject: string) => [...(w.realm.held.get(subject) ?? [])]
/** a custom role of a committee; `keys` may hold a privileged right */
async function customRole(unit: Unit, keys: string[], privileged = false): Promise<string> {
  const key = `cr_${randomUUID().replace(/-/g, '').slice(0, 12)}`
  await kernelWrite(async (tx) => {
    await tx`INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, owner_org_unit_id, origin, state, created_by_kind, updated_by_kind)
             VALUES (${key}, idt.current_customer_id(), 'Rolle', 'Role', 'body', ${privileged}, ${keys}::text[], ${unit.unitId}::uuid, 'customer_defined', 'active', 'system', 'system')`
  })
  return key
}
/** a person the model holds as invited (no account bound yet) under this address */
async function invitedPerson(email: string, state: 'invited' | 'disabled' = 'invited'): Promise<string> {
  return kernelWrite(async (tx) => {
    const [r] = (await tx`
      INSERT INTO idt.person (customer_id, display_name, email, pseudonym, account_state, disabled_at, created_by_kind, updated_by_kind)
      VALUES (idt.current_customer_id(), 'Test Person', ${email}, ${`p_${randomUUID().replace(/-/g, '')}`}, ${state}, ${state === 'disabled' ? new Date() : null}, 'system', 'system')
      RETURNING person_id::text AS id`) as unknown as { id: string }[]
    return r!.id
  })
}

beforeEach(async () => {
  __resetRateLimits()
  w = await startRightsWorld()
  await getDb()`TRUNCATE member_invite`
  floor = Number(((await getDb()`SELECT coalesce(max(id), 0)::int AS m FROM audit_log`) as unknown as { m: number }[])[0]!.m)
  dir = fakeDirectory()
  inviteDeps.kc = () => dir.kc
  portDeps.projection = { kc: w.realm.kc, mode: 'shadow', retryDelayMs: 0 }
  portDeps.project = (personId, deps) => projectRealmRoles(personId, deps)
  council = await w.person({ role: 'council_admin' })
  u1 = await w.unit()
  u2 = await w.unit()
  admin1 = await w.person()
  await w.bodyAdmin(admin1, u1)
  nobody = await w.person()
}, 120_000)
afterEach(async () => {
  inviteDeps.kc = SAVED_KC
  await getDb()`TRUNCATE member_invite`
  await w?.close()
})

// ---- the tests ------------------------------------------------------------------------------------------------------------------

describe('a new address', () => {
  it('a voting member: one account, one membership with the vote, the member realm role, one mail, state applied, one audit entry', async () => {
    const r = await invite(council, placed(u1, 'voting', { email: '  Ada.Example@EXAMPLE.org ' }))
    const body = await json(r)
    expect([r.status, body.data.result, body.data.steps]).toEqual([201, 'created', { account: 'ok', mail: 'ok', placement: 'ok', roles: 'skipped' }])
    expect(dir.created).toHaveLength(1)
    const sub = dir.created[0]!.id
    expect(dir.created[0]).toMatchObject({ email: 'ada.example@example.org', locale: 'de', requiredActions: ['UPDATE_PASSWORD'] })
    expect(dir.mails).toEqual([{ userId: sub, actions: ['UPDATE_PASSWORD'], opts: { lifespanSeconds: 259200, clientId: 'gremion-ui', redirectUri: `https://${TENANT_HOST}/` } }])
    expect(await memberships(sub)).toMatchObject([{ unit: u1.appUnitId, kind: 'initiative_member', voting: true, live: true }])
    expect(realmRolesOf(sub)).toEqual(['member'])
    const [row] = await rows()
    expect(row).toMatchObject({ id: body.data.inviteId, kc_user_id: sub, state: 'applied', unit_id: u1.appUnitId, standing: 'voting', invited_by: council.sub, last_error_code: null })
    expect(row!.applied_at).not.toBeNull()
    expect(row!.expires_at.getTime() - Date.now()).toBeGreaterThan(71 * 3_600_000)
    expect(JSON.stringify(row)).not.toMatch(/@|Ada/)
    expect(await audits('member.invite')).toEqual([{ user_id: council.sub, new_value: `${u1.appUnitId}:${body.data.inviteId}:created` }])
    expect(await audits('member.place')).toHaveLength(1)
    // the subject the kernel got is the account the directory answered
    expect(w.kernel.forwarded.filter((c) => c.op === 'ensurePerson').map((c) => c.body.idpSubject)).toEqual([sub])
  })

  it('a non-voting participant: a helper membership without the vote, and the member realm role all the same', async () => {
    const r = await invite(council, placed(u1, 'non_voting'))
    expect(r.status).toBe(201)
    const sub = dir.created[0]!.id
    expect(await memberships(sub)).toMatchObject([{ kind: 'non_voting_helper', voting: false }])
    expect(realmRolesOf(sub)).toEqual(['member'])
  })

  it('an elected member needs a basis and can take an elected office in the same invite', async () => {
    const seat = await w.office(u1, { title: 'Vorsitz' })
    const r = await invite(council, placed(u1, 'elected', { basis: { kind: 'election', note: 'Wahl' }, seatId: seat.seatId }))
    expect(await json(r)).toMatchObject({ data: { result: 'created', steps: { placement: 'ok' } } })
    const sub = dir.created[0]!.id
    expect(await memberships(sub)).toMatchObject([{ kind: 'elected_member', voting: true }])
    expect(await tenures(sub)).toMatchObject([{ seat: seat.seatId, live: true }])
    expect(w.kernel.forwarded.find((c) => c.op === 'startMembership')!.body).toMatchObject({ basis: { kind: 'election', note: 'Wahl' } })
    expect(await audits('office.assign')).toHaveLength(1)
  })

  it('no unit: a council admin invites an unplaced person; the person has no membership and no realm role', async () => {
    const r = await invite(council, newBody({ language: 'en' }))
    expect(await json(r)).toMatchObject({ data: { result: 'created', steps: { account: 'ok', mail: 'ok', placement: 'skipped' } } })
    const sub = dir.created[0]!.id
    expect(dir.created[0]!.locale).toBe('en')
    expect(await memberships(sub)).toEqual([])
    expect(realmRolesOf(sub)).toEqual([])
  })

  it('roles of the committee and a committee admin: granted in the committee; an admin gets the second factor at the first sign-in', async () => {
    const role = await customRole(u1, ['idt.members.view'])
    const r = await invite(council, placed(u1, 'voting', { roleKeys: [role], admin: true }))
    expect(await json(r)).toMatchObject({ data: { result: 'created', steps: { roles: 'ok' } } })
    const sub = dir.created[0]!.id
    expect(dir.created[0]!.requiredActions).toEqual(['UPDATE_PASSWORD', 'CONFIGURE_TOTP'])
    expect(dir.mails[0]!.actions).toEqual(['UPDATE_PASSWORD', 'CONFIGURE_TOTP'])
    const granted = (await liveGrants(sub)).filter((g) => g.source !== 'membership_default').map((g) => [g.key, g.resource])
    expect(granted.sort(byText)).toEqual([['body_admin', u1.unitId], [role, u1.unitId]].sort(byText))
    expect(await audits('admin.grant')).toHaveLength(1)
    expect(await audits('role.grant')).toHaveLength(1)
  })

  it('a committee admin with no realm role invites into their own committee', async () => {
    const r = await invite(admin1, placed(u1))
    expect(r.status).toBe(201)
    expect(dir.mails).toHaveLength(1)
  })
})

describe('repeats', () => {
  it('the same call again: no second account, membership, row or mail', async () => {
    const first = await json(await invite(council, placed(u1)))
    const r = await invite(council, placed(u1))
    expect([r.status, (await json(r)).data]).toMatchObject([200, { result: 'existing_placed', inviteId: first.data.inviteId, steps: { account: 'skipped', mail: 'skipped' } }])
    expect([dir.created.length, dir.mails.length, (await rows()).length, (await memberships(dir.created[0]!.id)).length]).toEqual([1, 1, 1, 1])
  })

  it('an invitation that is open and asks for something else, or has run out, offers the resend and sends nothing', async () => {
    const first = await json(await invite(council, placed(u1)))
    const other = await invite(council, placed(u1, 'non_voting'))
    expect([other.status, await json(other)]).toMatchObject([409, { code: 'resend_available', inviteId: first.data.inviteId }])
    await getDb()`UPDATE member_invite SET expires_at = now() - interval '1 hour'`
    const late = await invite(council, placed(u1))
    expect([late.status, (await json(late)).code]).toEqual([409, 'resend_available'])
    expect(dir.mails).toHaveLength(1)
  })

  it('an open invitation of another committee is not offered to a committee admin who does not manage it', async () => {
    await invite(council, placed(u2))
    const r = await invite(admin1, placed(u1))
    const body = await json(r)
    expect([r.status, body.code, body.inviteId]).toEqual([409, 'invite_open', undefined])
    expect(await memberships(dir.created[0]!.id)).toHaveLength(1)
  })

  it('two admins at the same moment: one account, one membership, one row, one mail', async () => {
    const [a, b] = await Promise.all([invite(council, placed(u1)), invite(admin1, placed(u1))])
    const answers = [await json(a), await json(b)]
    expect(dir.users.size).toBe(1)
    expect(dir.mails).toHaveLength(1)
    expect(await rows()).toHaveLength(1)
    expect(await memberships([...dir.users.keys()][0]!)).toHaveLength(1)
    expect(answers.filter((x) => x.data?.result === 'created')).toHaveLength(1)
    for (const x of answers.filter((y) => y.data?.result !== 'created')) expect(['invite_in_progress', 'resend_available', 'existing_placed']).toContain(x.code ?? x.data.result)
  })

  it('a kernel failure after the account: the row is failed, and the same call completes it with no second account and exactly one mail', async () => {
    w.kernel.fake.script('startMembership', { kind: 'problem', status: 503, type: 'customer-unavailable' })
    const r = await invite(council, placed(u1))
    const body = await json(r)
    expect([r.status, body.data.result, body.data.steps, body.data.code]).toEqual([200, 'partial', { account: 'ok', mail: 'skipped', placement: 'failed', roles: 'skipped' }, 'kernel_unavailable'])
    expect(await rows()).toMatchObject([{ state: 'failed', last_error_code: 'kernel_unavailable' }])
    expect(dir.mails).toHaveLength(0)
    expect((await audits('member.invite'))[0]!.new_value).toMatch(/:failed$/)

    const again = await invite(council, placed(u1))
    expect(await json(again)).toMatchObject({ data: { result: 'created', steps: { account: 'skipped', placement: 'ok', mail: 'ok' } } })
    expect([dir.created.length, dir.mails.length, (await rows()).length]).toEqual([1, 1, 1])
    expect((await rows())[0]).toMatchObject({ state: 'applied', last_error_code: null })
  })

  it('a kernel write whose answer is lost: the retry finds it, does not write it twice, and a revoke still ends it', async () => {
    w.kernel.fake.script('startMembership', { kind: 'commit_then_drop' })
    expect(await json(await invite(council, placed(u1)))).toMatchObject({ data: { result: 'partial', code: 'outcome_unknown' } })
    const again = await json(await invite(council, placed(u1)))
    expect(again.data.result).toBe('created')
    const sub = dir.created[0]!.id
    expect(await memberships(sub)).toHaveLength(1)
    await revoke(council, again.data.inviteId)
    expect(await memberships(sub)).toMatchObject([{ live: false }])
  })

  it('a run that died: a fresh claim answers in progress; a stale claim is resumed; a mail that may have gone is never sent again by the same call', async () => {
    const first = await json(await invite(council, placed(u1)))
    await getDb()`UPDATE member_invite SET state = 'pending', placed = placed - 'mail', claimed_at = now()`
    const busy = await invite(council, placed(u1))
    expect([busy.status, (await json(busy)).code]).toEqual([409, 'invite_in_progress'])
    expect((await resend(council, first.data.inviteId)).status).toBe(409)
    await getDb()`UPDATE member_invite SET claimed_at = now() - interval '1 hour'`
    expect(await json(await invite(council, placed(u1)))).toMatchObject({ data: { result: 'created', steps: { mail: 'ok' } } })
    expect(dir.mails).toHaveLength(2)

    // died between the mail call and the note that it went
    await getDb()`UPDATE member_invite SET state = 'pending', placed = jsonb_set(placed, '{mail}', '"sending"'), claimed_at = now() - interval '1 hour'`
    const unsure = await json(await invite(council, placed(u1)))
    expect(unsure.data).toMatchObject({ result: 'partial', code: 'mail_outcome_unknown', steps: { mail: 'skipped' } })
    expect(dir.mails).toHaveLength(2)
    expect((await resend(council, first.data.inviteId)).status).toBe(200)
    expect(dir.mails).toHaveLength(3)
  })

  it('a mail Keycloak refused is sent by the retry; a mail with an unknown outcome is left to the resend', async () => {
    dir.state.mailError = new KcAdminError(500, '')
    expect(await json(await invite(council, placed(u1)))).toMatchObject({ data: { result: 'partial', code: 'mail_failed', steps: { mail: 'failed', placement: 'ok' } } })
    dir.state.mailError = null
    expect(await json(await invite(council, placed(u1)))).toMatchObject({ data: { result: 'created' } })
    expect(dir.mails).toHaveLength(1)

    dir.state.mailError = new Error('Keycloak PUT /users timed out after 15000ms')
    const other = newBody({ email: 'b.example@example.org', unitId: u1.appUnitId, standing: 'voting' })
    expect(await json(await invite(council, other))).toMatchObject({ data: { result: 'partial', code: 'mail_outcome_unknown' } })
    dir.state.mailError = null
    expect(await json(await invite(council, other))).toMatchObject({ data: { result: 'partial', code: 'mail_outcome_unknown', steps: { mail: 'skipped' } } })
    expect(dir.mails).toHaveLength(1)
  })

  it('a failed invitation that already wrote something is completed as it was asked, not replaced by another request', async () => {
    const seat = await w.office(u1)
    w.kernel.fake.script('startTenure', { kind: 'problem', status: 503, type: 'customer-unavailable' })
    const first = await json(await invite(council, placed(u1, 'voting', { seatId: seat.seatId })))
    expect(first.data).toMatchObject({ result: 'partial', code: 'kernel_unavailable' })
    // the membership is written: another committee or standing would leave it behind without a record
    for (const other of [placed(u2), placed(u1, 'non_voting')]) {
      const r = await invite(council, other)
      expect([r.status, await json(r)]).toMatchObject([409, { code: 'resend_available', inviteId: first.data.inviteId }])
    }
    // the office was never written: the same committee without it is taken over
    expect(await json(await invite(council, placed(u1)))).toMatchObject({ data: { result: 'created', inviteId: first.data.inviteId } })
    expect(await memberships(dir.created[0]!.id)).toHaveLength(1)
  })

  it('a role retired between the invite and its application is skipped and named; the rest is applied and mailed', async () => {
    const role = await customRole(u1, ['idt.members.view'])
    dir.state.onCreate = async () => {
      await kernelWrite(async (tx) => {
        await tx`UPDATE idt.role SET state = 'retired' WHERE role_key = ${role}`
      })
    }
    const r = await json(await invite(council, placed(u1, 'voting', { roleKeys: [role] })))
    expect(r.data).toMatchObject({ result: 'created', steps: { roles: 'skipped', placement: 'ok', mail: 'ok' }, skipped: [{ key: role, code: 'role_unavailable' }] })
    expect((await liveGrants(dir.created[0]!.id)).map((g) => g.key)).not.toContain(role)
  })
})

describe('an account that is there already', () => {
  it('with a credential: placed directly, no account, no mail, no row; a committee admin role adds the second factor', async () => {
    const u = dir.add('grace@example.org', { credentials: true })
    const r = await invite(council, placed(u1, 'voting', { email: 'grace@example.org', admin: true }))
    expect(await json(r)).toMatchObject({ data: { result: 'existing_placed', inviteId: null, steps: { account: 'skipped', mail: 'skipped', placement: 'ok', roles: 'ok' } } })
    expect([dir.created.length, dir.mails.length, (await rows()).length]).toEqual([0, 0, 0])
    expect(await memberships(u.id)).toHaveLength(1)
    expect(dir.requiredActions).toEqual([{ userId: u.id, actions: ['CONFIGURE_TOTP'] }])
    const again = await invite(council, placed(u1, 'voting', { email: 'grace@example.org', admin: true }))
    expect(await json(again)).toMatchObject({ data: { result: 'existing_placed', steps: { placement: 'skipped', roles: 'skipped' } } })
    expect(await memberships(u.id)).toHaveLength(1)
    expect((await audits('member.invite')).map((a) => a.new_value)).toEqual([`${u1.appUnitId}:none:existing_placed`, `${u1.appUnitId}:none:existing_placed`])
  })

  it('set up since the invitation: placed again without touching the accepted row', async () => {
    await invite(council, placed(u1))
    dir.users.get(dir.created[0]!.id)!.credentials = true
    await getDb()`UPDATE member_invite SET expires_at = now() - interval '1 day'`
    const before = (await rows())[0]!
    expect(await json(await invite(council, placed(u2)))).toMatchObject({ data: { result: 'existing_placed' } })
    expect((await rows())[0]).toEqual(before)
  })

  it('without a credential and never invited: the invitation takes it over, with one mail and no second account', async () => {
    const u = dir.add('grace@example.org')
    const r = await invite(council, placed(u1, 'voting', { email: 'grace@example.org' }))
    expect(await json(r)).toMatchObject({ data: { result: 'created', steps: { account: 'skipped', mail: 'ok' } } })
    expect([dir.created.length, dir.mails.length, (await rows()).length]).toEqual([0, 1, 1])
    // the name the kernel model gets is the account's, not the form's
    expect(w.kernel.forwarded.find((c) => c.op === 'ensurePerson')!.body).toMatchObject({ idpSubject: u.id, displayName: 'Grace Sample' })
  })

  it('switched off: 409 account_disabled, nothing placed, nothing switched on, no mail', async () => {
    const u = dir.add('grace@example.org', { enabled: false })
    const r = await invite(council, placed(u1, 'voting', { email: 'grace@example.org' }))
    expect([r.status, (await json(r)).code]).toEqual([409, 'account_disabled'])
    expect([dir.users.get(u.id)!.enabled, dir.mails.length, (await rows()).length]).toEqual([false, 0, 0])
    expect(w.kernel.forwarded).toHaveLength(0)
  })

  it('two accounts for one address, and a person of another account with the address: defined codes, nothing written', async () => {
    dir.kc.findUserByEmail = async () => {
      const { KcInviteError } = await import('$lib/server/keycloak-admin')
      throw new KcInviteError('ambiguous_email')
    }
    expect((await json(await invite(council, placed(u1)))).code).toBe('ambiguous_email')
    dir = fakeDirectory()
    inviteDeps.kc = () => dir.kc
    const other = await w.person()
    const email = `${other.sub.slice(0, 8)}@example.org`
    const r = await invite(council, placed(u1, 'voting', { email }))
    expect([r.status, (await json(r)).code]).toEqual([409, 'email_conflict'])
    expect(dir.created).toHaveLength(0)
  })

  it('an erased person invited again gets a new person', async () => {
    const old = await invitedPerson('ada.example@example.org')
    await kernelWrite(async (tx) => {
      await tx`UPDATE idt.person SET account_state = 'erased', display_name = NULL, email = NULL, idp_subject = NULL, erased_at = now(), erasure_trigger_kind = 'admin_erasure' WHERE person_id = ${old}::uuid`
    })
    expect((await invite(council, placed(u1))).status).toBe(201)
    const people = (await kernelRead(async (tx) => (await tx`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = ${dir.created[0]!.id}`) as unknown as { id: string }[]))
    expect(people).toHaveLength(1)
    expect(people[0]!.id).not.toBe(old)
  })
})

describe('refusals that are known beforehand: no directory call, no mail, nothing written', () => {
  async function expectRefused(p: Person, body: Record<string, unknown>, expected: [number, string], o: Opts = {}) {
    dir.state.forbidden = true
    const r = await invite(p, body, o)
    const b = await json(r)
    expect([r.status, b.code ?? b.error], JSON.stringify(body)).toEqual(expected)
    expect(dir.calls).toEqual([])
    expect(await rows()).toHaveLength(0)
    expect(w.kernel.forwarded).toHaveLength(0)
  }

  it('the right: nobody, a committee admin in another committee, without a committee, or handing out a customer-wide role', async () => {
    await expectRefused(nobody, placed(u1), [403, 'forbidden'])
    await expectRefused(admin1, placed(u2), [403, 'unit_scope'])
    await expectRefused(admin1, newBody(), [403, 'unit_scope'])
    await expectRefused(admin1, placed(u1, 'voting', { roleKeys: ['council_admin'] }), [403, 'unit_scope'])
    expect((await audits('member.invite.refused')).length).toBe(4)
  })

  it('the own address, however it is written', async () => {
    await expectRefused(council, placed(u1, 'voting', { email: '  ME@Example.ORG ' }), [403, 'self_grant'], { email: 'me@example.org' })
    await expectRefused(council, placed(u1, 'voting', { email: `${council.sub.slice(0, 8)}@example.org` }), [403, 'self_grant'], { email: 'other@example.org' })
    expect(dir.created).toEqual([])
  })

  it('the shape of the request', async () => {
    const foreignSeat = await w.office(u2)
    await expectRefused(council, newBody({ unitId: u1.appUnitId }), [422, 'standing_required'])
    await expectRefused(council, newBody({ standing: 'voting' }), [422, 'unit_required'])
    await expectRefused(council, newBody({ admin: true }), [422, 'unit_required'])
    await expectRefused(council, placed(u1, 'elected'), [422, 'basis_required'])
    await expectRefused(council, placed(u1, 'voting', { seatId: foreignSeat.seatId }), [422, 'office_unknown'])
    await expectRefused(council, placed(u1, 'voting', { roleKeys: ['member'] }), [422, 'role_not_grantable'])
    await expectRefused(council, placed(u1, 'voting', { roleKeys: [await customRole(u2, [])] }), [422, 'role_owner_scope'])
    await expectRefused(council, placed(u1, 'voting', { roleKeys: ['cr_000000000001'] }), [422, 'role_unavailable'])
    await expectRefused(council, placed(u1, 'voting', { firstName: 'A<b>' }), [400, 'invalid_name'])
    await expectRefused(council, placed(u1, 'voting', { email: 'not-an-address' }), [400, 'invalid_email'])
    await expectRefused(council, placed(u1, 'voting', { idpSubject: randomUUID() }), [400, 'bad_request'])
    await expectRefused(council, placed(u1, 'voting', { language: 'fr' }), [400, 'bad_request'])
    expect(dir.created).toEqual([])
  })

  it('an office that someone holds is not taken from them by an invite', async () => {
    const holder = await w.person()
    const seat = await w.office(u1, { holder })
    await expectRefused(council, placed(u1, 'voting', { seatId: seat.seatId }), [422, 'office_held'])
    expect(dir.created).toEqual([])
  })

  it('a person the model holds as switched off', async () => {
    await invitedPerson('ada.example@example.org', 'disabled')
    await expectRefused(council, placed(u1), [409, 'account_disabled'])
    expect(dir.created).toEqual([])
  })

  it('a fresh second factor: committee admin, privileged role, privileged office, and binding a person who already holds a privileged grant', async () => {
    const role = await customRole(u1, ['idt.membership.manage'], true)
    const seat = await w.office(u1, { capabilityKeys: ['idt.role.manage'] })
    const asked: [Record<string, unknown>][] = [[placed(u1, 'voting', { admin: true })], [placed(u1, 'voting', { roleKeys: [role] })], [placed(u1, 'voting', { seatId: seat.seatId })]]
    for (const [body] of asked) {
      dir.state.forbidden = true
      const r = await invite(council, body, stale)
      expect([r.status, await json(r)], JSON.stringify(body)).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    }
    // a second factor that is older than the window is not fresh either
    expect((await invite(council, placed(u1, 'voting', { admin: true }), { loa: 2, authTime: now() - 3600 })).status).toBe(401)
    const bound = await invitedPerson('ada.example@example.org')
    await kernelWrite(async (tx) => {
      await tx`INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, valid_from, granter_kind, source, state, created_by_kind, updated_by_kind)
               VALUES (uuidv7(), idt.current_customer_id(), ${w.administrationBodyId}::uuid, ${bound}::uuid, 'role', 'it_admin', now(), 'system', 'migration', 'active', 'system', 'system')`
    })
    expect((await invite(council, placed(u1), stale)).status).toBe(401)
    expect([dir.calls, (await rows()).length, w.kernel.forwarded.length]).toEqual([[], 0, 0])
    expect(await audits('member.invite.refused')).toEqual([])
    dir.state.forbidden = false
    expect((await invite(council, placed(u1, 'voting', { roleKeys: [role] }))).status).toBe(201)
  })

  it('an ordinary invite asks for no second factor', async () => {
    expect((await invite(council, placed(u1), stale)).status).toBe(201)
  })

  it('while roster.source is app: every route answers 409 roster_not_cut_over', async () => {
    await setRollout('roster.source', 'app', 'test')
    resetRolloutCacheForTest()
    dir.state.forbidden = true
    const id = randomUUID()
    for (const who of [council, admin1, nobody]) {
      for (const r of [await invite(who, placed(u1)), await resend(who, id), await revoke(who, id), await pending(who)]) {
        expect([r.status, (await json(r)).code]).toEqual([409, 'roster_not_cut_over'])
      }
    }
    expect(dir.calls).toEqual([])
  })

  it('nobody signed in: 403 on every route', async () => {
    dir.state.forbidden = true
    const id = randomUUID()
    for (const r of [await invite(null, placed(u1)), await resend(null, id), await revoke(null, id), await pending(null)]) expect(r.status).toBe(403)
    expect(dir.calls).toEqual([])
  })
})

describe('resend', () => {
  it('sends again with a new expiry, counts, and stops at the limit', async () => {
    const first = await json(await invite(council, placed(u1)))
    const id = first.data.inviteId as string
    await getDb()`UPDATE member_invite SET expires_at = now() - interval '1 hour'`
    const r = await resend(admin1, id)
    expect([r.status, (await json(r)).data]).toMatchObject([200, { result: 'resent', inviteId: id, steps: { account: 'skipped', mail: 'ok' } }])
    const [row] = await rows()
    expect(row).toMatchObject({ state: 'applied', resend_count: 1, invited_by: council.sub })
    expect(row!.expires_at.getTime()).toBeGreaterThan(Date.now() + 71 * 3_600_000)
    expect(dir.mails).toHaveLength(2)
    expect((await audits('member.invite')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${id}:resent`)
    for (let i = 0; i < 4; i++) expect((await resend(council, id)).status).toBe(200)
    const over = await resend(council, id)
    expect([over.status, (await json(over)).code]).toEqual([429, 'resend_limit'])
    expect(dir.mails).toHaveLength(6)
    expect(await memberships(dir.created[0]!.id)).toHaveLength(1)
  })

  it('refuses an accepted, a revoked and a foreign invitation, and an id nobody has', async () => {
    const first = await json(await invite(council, placed(u2)))
    const id = first.data.inviteId as string
    expect((await json(await resend(admin1, id))).code).toBe('unit_scope')
    expect((await json(await resend(admin1, randomUUID()))).code).toBe('unit_scope')
    expect((await json(await resend(admin1, 'nonsense'))).code).toBe('unit_scope')
    dir.users.get(dir.created[0]!.id)!.credentials = true
    expect((await json(await resend(council, id))).code).toBe('invite_accepted')
    dir.users.get(dir.created[0]!.id)!.credentials = false
    await revoke(council, id)
    expect((await json(await resend(council, id))).code).toBe('invite_not_open')
    expect(dir.mails).toHaveLength(1)
  })

  it('skips a role or office that is gone since the invite, names it and sends all the same', async () => {
    const role = await customRole(u1, ['idt.members.view'])
    const seat = await w.office(u1)
    const first = await json(await invite(council, placed(u1, 'voting', { roleKeys: [role], seatId: seat.seatId })))
    await kernelWrite(async (tx) => {
      await tx`UPDATE idt.role SET state = 'retired' WHERE role_key = ${role}`
      await tx`UPDATE idt.tenure SET ended_on = current_date, ended_at = now(), end_reason = 'removed' WHERE seat_id = ${seat.seatId}::uuid`
      await tx`UPDATE idt.seat SET state = 'retired', retired_at = now() WHERE seat_id = ${seat.seatId}::uuid`
    })
    const r = await resend(council, first.data.inviteId)
    expect((await json(r)).data).toMatchObject({ result: 'resent', skipped: [{ key: 'office', code: 'office_unavailable' }, { key: role, code: 'role_unavailable' }] })
    expect(dir.mails).toHaveLength(2)
  })

  it('asks for the fresh second factor when the person it would bind came to hold a privileged grant', async () => {
    w.kernel.fake.script('ensurePerson', { kind: 'problem', status: 503, type: 'customer-unavailable' })
    const first = await json(await invite(council, placed(u1)))
    const bound = await invitedPerson('ada.example@example.org')
    await kernelWrite(async (tx) => {
      await tx`INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, valid_from, granter_kind, source, state, created_by_kind, updated_by_kind)
               VALUES (uuidv7(), idt.current_customer_id(), ${w.administrationBodyId}::uuid, ${bound}::uuid, 'role', 'it_admin', now(), 'system', 'migration', 'active', 'system', 'system')`
    })
    const r = await resend(council, first.data.inviteId, stale)
    expect([r.status, (await json(r)).error]).toEqual([401, 'STEP_UP_REQUIRED'])
    expect((await rows())[0]).toMatchObject({ state: 'failed', resend_count: 0 })
  })

  it('checks the staged choices again: an admin choice asks for the fresh second factor', async () => {
    const first = await json(await invite(council, placed(u1, 'voting', { admin: true })))
    const r = await resend(council, first.data.inviteId, stale)
    expect([r.status, (await json(r)).error]).toEqual([401, 'STEP_UP_REQUIRED'])
    expect(dir.mails).toHaveLength(1)
  })
})

describe('revoke', () => {
  it('ends what the invite placed at once, removes the realm role after the flip and switches the unused account off', async () => {
    const seat = await w.office(u1)
    const role = await customRole(u1, ['idt.members.view'])
    const first = await json(await invite(council, placed(u1, 'voting', { seatId: seat.seatId, roleKeys: [role] })))
    const sub = dir.created[0]!.id
    portDeps.projection = { kc: w.realm.kc, mode: 'decide', retryDelayMs: 0 }
    const r = await revoke(admin1, first.data.inviteId)
    expect([r.status, (await json(r)).data]).toMatchObject([200, { inviteId: first.data.inviteId, accountDisabled: true }])
    expect(await memberships(sub)).toMatchObject([{ live: false }])
    expect(await tenures(sub)).toMatchObject([{ live: false }])
    expect(await liveGrants(sub)).toEqual([])
    expect(realmRolesOf(sub)).toEqual([])
    expect(dir.users.get(sub)!.enabled).toBe(false)
    expect(await rows()).toMatchObject([{ state: 'revoked' }])
    expect((await audits('member.invite')).at(-1)!.new_value).toBe(`${u1.appUnitId}:${first.data.inviteId}:revoked`)
    for (const field of ['member.unplace', 'office.end', 'role.revoke']) expect((await audits(field)).length, field).toBe(1)
    // a second revoke changes nothing and succeeds
    expect((await revoke(council, first.data.inviteId)).status).toBe(200)
    expect((await audits('member.unplace')).length).toBe(1)
  })

  it('never touches what the invite did not place, and never switches off a person who has something else or a credential', async () => {
    const first = await json(await invite(council, placed(u1)))
    const sub = dir.created[0]!.id
    const personId = (await kernelRead(async (tx) => (await tx`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = ${sub}`) as unknown as { id: string }[]))[0]!.id
    await w.member({ sub, personId, handle: 'x' }, u2, { voting: false, kind: 'non_voting_helper' })
    const r = await revoke(council, first.data.inviteId)
    expect((await json(r)).data.accountDisabled).toBe(false)
    expect((await memberships(sub)).map((m) => [m.unit, m.live])).toEqual(expect.arrayContaining([[u1.appUnitId, false], [u2.appUnitId, true]]))
    expect(dir.users.get(sub)!.enabled).toBe(true)

    const second = await json(await invite(council, newBody({ email: 'b.example@example.org', unitId: u1.appUnitId, standing: 'voting' })))
    dir.users.get(dir.created[1]!.id)!.credentials = true
    expect((await json(await revoke(council, second.data.inviteId))).data.accountDisabled).toBe(false)
    expect(dir.users.get(dir.created[1]!.id)!.enabled).toBe(true)
  })

  it('a repeated revoke never switches off an account a later invitation is open for', async () => {
    const first = await json(await invite(council, placed(u1)))
    const sub = dir.created[0]!.id
    dir.users.get(sub)!.credentials = true
    await revoke(council, first.data.inviteId)
    dir.users.get(sub)!.credentials = false
    const second = await json(await invite(council, placed(u2)))
    expect(second.data.result).toBe('created')
    await kernelWrite(async (tx) => {
      await tx`UPDATE idt.membership SET valid_until = current_date, ended_at = now(), end_reason = 'removed' WHERE ended_at IS NULL`
    })
    expect((await json(await revoke(council, first.data.inviteId))).data.accountDisabled).toBe(false)
    expect(dir.users.get(sub)!.enabled).toBe(true)
  })

  it('a privileged choice needs the fresh second factor, and nothing is ended without it; a kernel refusal leaves the invitation open', async () => {
    const first = await json(await invite(council, placed(u1, 'voting', { admin: true })))
    const r = await revoke(council, first.data.inviteId, stale)
    expect(r.status).toBe(401)
    expect(await memberships(dir.created[0]!.id)).toMatchObject([{ live: true }])
    w.kernel.script('revokeAuthzGrant', { kind: 'problem', status: 409, type: 'last-council-admin' })
    const refusedBy = await revoke(council, first.data.inviteId)
    expect([refusedBy.status, (await json(refusedBy)).code]).toEqual([409, 'last_council_admin'])
    expect(await rows()).toMatchObject([{ state: 'applied' }])
    expect(await memberships(dir.created[0]!.id)).toMatchObject([{ live: true }])
  })

  it('an invitation of another committee is refused like one nobody has', async () => {
    const first = await json(await invite(council, placed(u2)))
    expect((await json(await revoke(admin1, first.data.inviteId))).code).toBe('unit_scope')
    expect((await json(await revoke(admin1, randomUUID()))).code).toBe('unit_scope')
    expect((await rows())[0]!.state).toBe('applied')
  })
})

describe('a revoke and a write whose answer was lost: what the kernel wrote is ended, with no retry in between', () => {
  const personOf = async (sub: string) =>
    (await kernelRead(async (tx) => (await tx`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = ${sub}`) as unknown as { id: string }[]))[0]!.id
  const endByHand = () =>
    kernelWrite(async (tx) => {
      await tx`UPDATE idt.membership SET valid_from = current_date - 2, valid_until = current_date - 1, ended_at = now(), end_reason = 'removed' WHERE ended_at IS NULL`
    })
  const lost = async (body: Record<string, unknown>, code = 'outcome_unknown') => {
    const r = await json(await invite(council, body))
    expect(r.data).toMatchObject({ result: 'partial', code })
    return r.data.inviteId as string
  }

  it('a membership: ended, recorded, and the unused account switched off', async () => {
    w.kernel.fake.script('startMembership', { kind: 'commit_then_drop' })
    const id = await lost(placed(u1))
    const sub = dir.created[0]!.id
    expect(await memberships(sub)).toMatchObject([{ live: true }])
    const r = await revoke(council, id)
    const b = await json(r)
    expect([r.status, b.data.accountDisabled, b.warnings]).toEqual([200, true, undefined])
    const after = await memberships(sub)
    expect(after).toMatchObject([{ live: false }])
    expect((await rows())[0]!.placed.membershipId).toBe(after[0]!.id)
    expect(await audits('member.unplace')).toHaveLength(1)
  })

  it('an office term: ended', async () => {
    const seat = await w.office(u1)
    w.kernel.fake.script('startTenure', { kind: 'commit_then_drop' })
    const id = await lost(placed(u1, 'voting', { seatId: seat.seatId }))
    const sub = dir.created[0]!.id
    expect(await tenures(sub)).toMatchObject([{ live: true }])
    expect((await revoke(council, id)).status).toBe(200)
    expect(await tenures(sub)).toMatchObject([{ live: false }])
    expect(await memberships(sub)).toMatchObject([{ live: false }])
    expect(await audits('office.end')).toHaveLength(1)
  })

  it('a committee admin grant: it asks for the fresh second factor like a recorded one, and is then ended', async () => {
    w.kernel.script('issueAuthzGrant', { kind: 'commit_then_drop' })
    const id = await lost(placed(u1, 'voting', { admin: true }))
    const sub = dir.created[0]!.id
    const admins = async () => (await liveGrants(sub)).filter((g) => g.key === 'body_admin')
    expect(await admins()).toHaveLength(1)
    const early = await revoke(council, id, stale)
    expect([early.status, await json(early)]).toEqual([401, { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }])
    expect(await admins()).toHaveLength(1)
    expect(await memberships(sub)).toMatchObject([{ live: true }])
    expect((await rows())[0]!.state).toBe('failed')
    expect((await revoke(council, id)).status).toBe(200)
    expect(await admins()).toEqual([])
    expect(await audits('admin.revoke')).toHaveLength(1)
  })

  it('an answer that says unavailable after the write was committed counts as written', async () => {
    w.kernel.fake.script('startMembership', { kind: 'commit_then_problem', status: 503, type: 'customer-unavailable' })
    const id = await lost(placed(u1), 'kernel_unavailable')
    const sub = dir.created[0]!.id
    expect((await revoke(council, id)).status).toBe(200)
    expect(await memberships(sub)).toMatchObject([{ live: false }])
  })

  it('written anew by a resend after the first one was ended elsewhere: the new one is ended', async () => {
    const first = await json(await invite(council, placed(u1)))
    const sub = dir.created[0]!.id
    await endByHand()
    w.kernel.fake.script('startMembership', { kind: 'commit_then_drop' })
    expect((await json(await resend(council, first.data.inviteId))).data).toMatchObject({ result: 'partial', code: 'outcome_unknown' })
    expect((await memberships(sub)).filter((m) => m.live)).toHaveLength(1)
    expect((await revoke(council, first.data.inviteId)).status).toBe(200)
    expect((await memberships(sub)).filter((m) => m.live)).toEqual([])
  })

  it('a membership somebody else gave after the recorded one was ended is left alone', async () => {
    const first = await json(await invite(council, placed(u1)))
    const sub = dir.created[0]!.id
    await endByHand()
    await w.member({ sub, personId: await personOf(sub), handle: 'x' }, u1, { voting: false, kind: 'non_voting_helper' })
    expect((await revoke(council, first.data.inviteId)).status).toBe(200)
    expect((await memberships(sub)).filter((m) => m.live)).toMatchObject([{ kind: 'non_voting_helper' }])
  })

  it('a repeated revoke ends a noted write made before the first one, and nothing made after it', async () => {
    w.kernel.fake.script('startMembership', { kind: 'problem', status: 500, type: 'internal' })
    const id = await lost(placed(u1))
    const sub = dir.created[0]!.id
    expect((await revoke(council, id)).status).toBe(200)
    await w.member({ sub, personId: await personOf(sub), handle: 'x' }, u1, { voting: false, kind: 'non_voting_helper' })
    expect((await revoke(council, id)).status).toBe(200)
    expect(await memberships(sub)).toMatchObject([{ live: true }])
    // the same record counted as made before the revoke took the row, as a write that arrived after the revoke had looked. A record's creation time
    // cannot be changed, so the time of the revoke is moved
    await getDb()`UPDATE member_invite SET placed = jsonb_set(placed, '{revokedAt}', to_jsonb((now() + interval '1 hour')::text))`
    expect((await revoke(council, id)).status).toBe(200)
    expect((await memberships(sub)).filter((m) => m.live)).toEqual([])
  })
})

describe('one run at a time', () => {
  const held = (claimedAt: 'now' | 'stale') =>
    getDb()`UPDATE member_invite SET state = 'pending', placed = placed || '{"revoking": "applied"}'::jsonb,
                   claimed_at = CASE WHEN ${claimedAt === 'now'} THEN now() ELSE now() - interval '1 hour' END`

  it('a row a revoke holds is taken by no resend and no retry; a revoke that was cut off is completed by the next one', async () => {
    const first = await json(await invite(council, placed(u1)))
    const id = first.data.inviteId as string
    await held('now')
    for (const r of [await resend(council, id), await revoke(council, id), await invite(council, placed(u1))]) expect([r.status, (await json(r)).code]).toEqual([409, 'invite_in_progress'])
    await held('stale')
    expect((await json(await resend(council, id))).code).toBe('invite_not_open')
    expect((await json(await invite(council, placed(u1)))).code).toBe('invite_in_progress')
    expect((await revoke(council, id)).status).toBe(200)
    expect((await rows())[0]).toMatchObject({ state: 'revoked' })
    expect((await rows())[0]!.placed.revoking).toBeUndefined()
    expect(dir.mails).toHaveLength(1)
    expect((await memberships(dir.created[0]!.id)).filter((m) => m.live)).toEqual([])
  })

  it('a run that died after noting that the mail went is completed without a second one', async () => {
    await invite(council, placed(u1))
    await getDb()`UPDATE member_invite SET state = 'pending', claimed_at = now() - interval '1 hour'`
    expect(await json(await invite(council, placed(u1)))).toMatchObject({ data: { result: 'created', steps: { mail: 'skipped' } } })
    expect([dir.mails.length, (await rows())[0]!.state]).toEqual([1, 'applied'])
  })

  it('a direct placement completes an unfinished invitation only with exactly its choices, and names a standing it kept', async () => {
    w.kernel.fake.script('startMembership', { kind: 'problem', status: 503, type: 'customer-unavailable' })
    await invite(council, placed(u2))
    dir.users.get(dir.created[0]!.id)!.credentials = true
    expect(await json(await invite(council, placed(u1)))).toMatchObject({ data: { result: 'existing_placed' } })
    expect((await rows())[0]).toMatchObject({ state: 'failed', unit_id: u2.appUnitId })
    expect(await json(await invite(council, placed(u2)))).toMatchObject({ data: { result: 'existing_placed' } })
    expect((await rows())[0]).toMatchObject({ state: 'applied' })
    const other = await json(await invite(council, placed(u2, 'non_voting')))
    expect(other.warnings.map((x: any) => x.code)).toEqual(['standing_kept'])
  })

  it('the pending list shows what was not sent first, and leaves out what it once found accepted', async () => {
    w.kernel.fake.script('startMembership', { kind: 'problem', status: 503, type: 'customer-unavailable' })
    const unfinished = await json(await invite(council, placed(u1)))
    const sent = await json(await invite(council, newBody({ email: 'b.example@example.org', unitId: u1.appUnitId, standing: 'voting' })))
    const ids = async () => (await json(await pending(council))).data.invites.map((i: any) => i.inviteId)
    expect(await ids()).toEqual([unfinished.data.inviteId, sent.data.inviteId])
    dir.users.get(dir.created[1]!.id)!.credentials = true
    expect(await ids()).toEqual([unfinished.data.inviteId])
    expect((await rows()).find((r) => r.id === sent.data.inviteId)).toMatchObject({ state: 'applied', placed: { accepted: true } })
  })
})

describe('invite again after a revoke', () => {
  it('an account the revoke switched off answers its own code until it is switched on again', async () => {
    const first = await json(await invite(council, placed(u1)))
    const sub = dir.created[0]!.id
    expect((await json(await revoke(council, first.data.inviteId))).data.accountDisabled).toBe(true)
    for (const who of [council, admin1]) {
      const r = await invite(who, placed(u1, 'non_voting'))
      expect([r.status, (await json(r)).code]).toEqual([409, 'account_disabled_after_revoke'])
    }
    expect([dir.users.get(sub)!.enabled, dir.mails.length, (await rows()).length]).toEqual([false, 1, 1])
    // switched on again by someone who manages persons: the invitation goes through, with the new choices
    dir.users.get(sub)!.enabled = true
    const again = await invite(admin1, placed(u1, 'non_voting'))
    expect([again.status, (await json(again)).data.result]).toEqual([201, 'created'])
    expect((await memberships(sub)).filter((m) => m.live)).toMatchObject([{ kind: 'non_voting_helper' }])
    expect([dir.created.length, dir.mails.length]).toEqual([1, 2])
  })

  it('an account switched off otherwise keeps the plain code, also after a revoke that left it on', async () => {
    const first = await json(await invite(council, placed(u1)))
    const sub = dir.created[0]!.id
    dir.users.get(sub)!.credentials = true
    expect((await json(await revoke(council, first.data.inviteId))).data.accountDisabled).toBe(false)
    dir.users.get(sub)!.enabled = false
    expect((await json(await invite(council, placed(u1)))).code).toBe('account_disabled')
  })
})

describe('the pending list', () => {
  it('lists open invitations with the names the directory answers, not the accepted ones, and only the committees of the caller', async () => {
    const mine = await json(await invite(council, placed(u1)))
    const theirs = await json(await invite(council, newBody({ email: 'b.example@example.org', firstName: 'Alan', unitId: u2.appUnitId, standing: 'voting' })))
    const unplaced = await json(await invite(council, newBody({ email: 'c.example@example.org', firstName: 'Grace' })))

    const all = (await json(await pending(council))).data
    expect(all.invites.map((i: any) => i.inviteId).sort(byText)).toEqual([mine.data.inviteId, theirs.data.inviteId, unplaced.data.inviteId].sort(byText))
    expect(all.directoryUnavailable).toBe(false)
    const one = all.invites.find((i: any) => i.inviteId === mine.data.inviteId)
    expect(one).toMatchObject({ name: 'Ada Example', unitId: u1.appUnitId, standing: 'voting', language: 'de', state: 'applied', expired: false, resendCount: 0, handle: dir.users.get(dir.created[0]!.id)!.username })
    expect(JSON.stringify(all)).not.toContain(dir.created[0]!.id)

    const own = (await json(await pending(admin1))).data.invites
    expect(own.map((i: any) => i.inviteId)).toEqual([mine.data.inviteId])
    expect((await pending(nobody)).status).toBe(403)

    dir.users.get(dir.created[0]!.id)!.credentials = true
    expect((await json(await pending(admin1))).data.invites).toEqual([])
  })

  it('says when the directory could not be asked, and lists the invitation all the same', async () => {
    const mine = await json(await invite(council, placed(u1)))
    dir.state.down.add('getUser')
    const data = (await json(await pending(council))).data
    expect(data.directoryUnavailable).toBe(true)
    expect(data.invites).toMatchObject([{ inviteId: mine.data.inviteId, name: null, handle: null }])
  })
})

describe('namesakes in the pending list', () => {
  it('two invitees with one name get two labels, with no address and no account id in them', async () => {
    await invite(council, placed(u1))
    await invite(council, newBody({ email: 'b.example@example.org', unitId: u2.appUnitId, standing: 'voting' }))
    const names = (await json(await pending(council))).data.invites.map((i: any) => i.name as string)
    expect(new Set(names).size).toBe(2)
    for (const name of names) expect(name).toMatch(/^Ada Example \(#[2-9A-Z]{4}\)$/)
  })
})

describe('when the link ends', () => {
  const entry = async () => (await json(await pending(council))).data.invites[0]
  const stored = async () => (await rows())[0]!.placed

  it('a good send records it, a good resend moves it, a refused resend keeps it', async () => {
    const first = await json(await invite(council, placed(u1)))
    const end = first.data.linkEndsAt as string
    expect(Date.parse(end) - Date.now()).toBeGreaterThan(71 * 3_600_000)
    expect([(await stored()).linkEndsAt, (await stored()).linkMayEndAt]).toEqual([end, undefined])
    expect(await entry()).toMatchObject({ expiresAt: end, mayEndAt: null, expired: false })

    await new Promise((r) => setTimeout(r, 20))
    const later = (await json(await resend(council, first.data.inviteId))).data.linkEndsAt as string
    expect(Date.parse(later)).toBeGreaterThan(Date.parse(end))
    expect((await stored()).linkEndsAt).toBe(later)

    dir.state.mailError = new KcAdminError(500, '')
    await resend(council, first.data.inviteId)
    expect(await entry()).toMatchObject({ expiresAt: later, mayEndAt: null })
  })

  it('a refused first send leaves none; a send without an answer says until when a link may work', async () => {
    dir.state.mailError = new KcAdminError(500, '')
    const first = await json(await invite(council, placed(u1)))
    expect(await entry()).toMatchObject({ expiresAt: null, mayEndAt: null, expired: false })

    dir.state.mailError = new Error('Keycloak PUT /users timed out after 15000ms')
    await resend(council, first.data.inviteId)
    const listed = await entry()
    expect(listed).toMatchObject({ expiresAt: null, expired: false })
    expect(listed.mayEndAt).toBe((await stored()).linkMayEndAt)
  })
})

describe('the access an invitation gives', () => {
  const access = async () => (await json(await pending(council))).data.invites[0].access
  const chosen = async () => {
    const role = await customRole(u1, ['idt.members.view'])
    const seat = await w.office(u1, { title: 'Vorsitz' })
    return { role, body: placed(u1, 'voting', { seatId: seat.seatId, roleKeys: [role, 'council_admin'] }) }
  }

  it('committee, office, committee role and organisation role as the model holds them', async () => {
    const { role, body } = await chosen()
    expect((await invite(council, body)).status).toBe(201)
    expect(await access()).toMatchObject({
      standing: true,
      office: { title: 'Vorsitz', given: true },
      roles: [{ key: role, labelDe: 'Rolle', labelEn: 'Role', given: true }, { key: 'council_admin', given: true }],
      admin: null,
    })
  })

  it('what could not be written is said to be not given', async () => {
    const { body } = await chosen()
    w.kernel.fake.script('startMembership', { kind: 'problem', status: 503, type: 'customer-unavailable' })
    await invite(council, body)
    expect(await access()).toMatchObject({ standing: false, office: { title: 'Vorsitz', given: false }, roles: [{ given: false }, { given: false }] })
  })
})

describe('limits and the audit trail', () => {
  it('the invite routes share one budget per person', async () => {
    dir.state.forbidden = true
    for (let i = 0; i < RATE_LIMITS.invite.limit; i++) await invite(nobody, placed(u1))
    for (const r of [await invite(nobody, placed(u1)), await resend(nobody, randomUUID()), await revoke(nobody, randomUUID())]) expect(r.status).toBe(429)
    expect((await invite(council, newBody({ standing: 'voting' }))).status).toBe(422)
  }, 120_000)

  it('no audit entry holds an address or a name', async () => {
    const first = await json(await invite(council, placed(u1, 'voting', { admin: true })))
    await resend(council, first.data.inviteId)
    await revoke(council, first.data.inviteId)
    await invite(nobody, placed(u1))
    const all = await allAudits()
    expect(all.length).toBeGreaterThan(5)
    for (const a of all) expect(`${a.new_value} ${a.old_value ?? ''}`, a.field).not.toMatch(/@|Ada|Example/)
  })
})
