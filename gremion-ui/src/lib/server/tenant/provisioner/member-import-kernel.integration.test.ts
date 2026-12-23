// The member import and the vertical seed in KERNEL mode, over a real database with the kernel chain applied (user management, U14): the roster is read
// from the kernel model, so a rerun adds nobody again; a disabled person is never reactivated; the realm roles are projected after the commit and a
// failed projection is repaired by running the import again.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyImport, loadVertical, validateList, type AccountResult, type MemberImportTarget } from '@gremion/member-import'
import { getDb } from '../../db'
import { resetRolloutCacheForTest, setRollout } from '../../rollout'
import { kernelRead } from '../../roster/kernel-read'
import { kernelWrite, systemWriter } from '../../roster/system-writer'
import { createUnit } from '../../roster/system-structure'
import { accounts as kcAccounts, fakeKc, legacy, realmKc, resetRosterWorld, sub, type FakeKcUser } from '../../roster/testing/backfill-world'
import { adoptKernelRoster } from './kernel-adoption'
import { memberImportTarget, seedVertical, type SeedPorts } from './member-import-adapters'
import { kernelOrgStore, orgStoreForCurrentTenant, RosterSourceChanged } from './member-import-kernel'

const FIXTURE = join(process.cwd(), '..', 'packages', 'member-import', 'test', 'fixtures', 'verticals', 'fixture')
const vertical = () => loadVertical((f) => readFileSync(join(FIXTURE, f), 'utf8'), 'fixture')

beforeEach(async () => {
  await resetRosterWorld()
  resetRolloutCacheForTest()
}, 120_000)
afterEach(async () => {
  await getDb()`TRUNCATE rollout_flag`
  resetRolloutCacheForTest()
})

const goKernel = () => setRollout('roster.source', 'kernel', 'test')

/** Keycloak as the import sees it: accounts by address, created on demand (the same fake serves the account step and the user read). */
function realm() {
  const down = new Set<string>()
  const users: (FakeKcUser & { email: string })[] = []
  const rolesHeld: Record<string, string[]> = {}
  const projection = realmKc(rolesHeld)
  const kc = fakeKc({ users })
  const getUser = async (id: string) => {
    const u = users.find((x) => x.id === id)
    if (!u) throw new Error('User not found')
    return { id: u.id, username: u.username ?? u.email, email: u.email, firstName: u.firstName ?? 'Test', lastName: u.lastName ?? 'Person', enabled: u.enabled !== false, emailVerified: true }
  }
  const store = (kernel?: Parameters<typeof kernelOrgStore>[0]['kernel']) =>
    kernelOrgStore({
      kc: {
        getUser,
        ...projection.kc,
        // a person the test marks as unreachable: the realm answers an outage for them
        async listUserRoles(id: string) {
          if (down.has(id)) throw new Error('Keycloak is down')
          return projection.kc.listUserRoles(id)
        },
      } as never,
      ...(kernel ? { kernel } : {}),
    })
  const accounts: Pick<MemberImportTarget, 'findUserId' | 'ensureAccount'> = {
    async findUserId(email) {
      return users.find((u) => u.email === email)?.id ?? null
    },
    async ensureAccount(a): Promise<AccountResult> {
      const have = users.find((u) => u.email === a.email)
      if (have) return { userId: have.id, created: false, invited: false }
      const u = { id: randomUUID(), email: a.email, firstName: a.firstName, lastName: a.lastName }
      users.push(u)
      // the account step of the import gives the realm role `member` (D-5)
      rolesHeld[u.id] = ['member']
      return { userId: u.id, created: true, invited: true }
    },
  }
  return { users, kc, accounts, projection, store, rolesHeld, down }
}

const LIST = (rows: [string, string, string][]) => `name,email,body,role\n${rows.map(([n, e, r]) => `${n},${e},Assembly,${r}`).join('\n')}\n`

async function world() {
  await goKernel()
  const root = await createUnit({ name: 'Assembly', description: null, parentId: null, kind: 'council', visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false })
  return { root }
}

const memberships = async () => Number(((await kernelRead(async (tx) => (await tx`SELECT count(*)::int AS n FROM idt.membership`) as unknown as { n: number }[]))[0]!.n))
const persons = async () => Number(((await kernelRead(async (tx) => (await tx`SELECT count(*)::int AS n FROM idt.person`) as unknown as { n: number }[]))[0]!.n))

async function run(r: ReturnType<typeof realm>, text: string) {
  const store = r.store()
  const report = validateList(text, { bodies: await store.listBodies(), roles: vertical().roles })
  expect(report.status).toBe('validated')
  return applyImport(report, vertical().roles, memberImportTarget(r.accounts, store), report.sha256)
}

describe('the member import in kernel mode', () => {
  it('names the root committee as the body, by its anchor id', async () => {
    const { root } = await world()
    expect(await realm().store().listBodies()).toEqual([{ id: root.id, name: 'Assembly' }])
  })

  it('a row becomes person, membership and derived grant, with the kind of the backfill, and the realm role stays member', async () => {
    await world()
    const r = realm()
    const res = await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member'], ['Ben Beta', 'ben@example.org', 'helper']]))
    expect(res.counts).toMatchObject({ created: 2, unchanged: 0, accounts_created: 2 })
    expect(res.projection).toEqual({ projected: 2, failed: [] })
    const rows = await kernelRead(async (tx) => (await tx`
      SELECT p.idp_subject, m.participation_kind, m.voting, m.source, g.role_key
        FROM idt.membership m JOIN idt.person p ON p.person_id = m.person_id
        LEFT JOIN idt.authz_grant g ON g.origin_membership_id = m.membership_id AND g.state = 'active'
       ORDER BY p.display_name`) as unknown as { idp_subject: string; participation_kind: string; voting: boolean; source: string; role_key: string }[])
    expect(rows.map((x) => [x.participation_kind, x.voting, x.source, x.role_key])).toEqual([
      ['elected_member', true, 'provisioning', 'member'],
      ['non_voting_helper', false, 'provisioning', 'helper'],
    ])
    // the legacy tables are not written (they are frozen)
    expect(Number(((await getDb()`SELECT count(*)::int AS n FROM org_unit_members`) as unknown as { n: number }[])[0]!.n)).toBe(0)
    for (const u of r.users) expect(r.projection.held.get(u.id)?.has('member')).toBe(true)
  })

  it('a rerun creates nobody, mails nobody and writes no row: the roster is read from the kernel model', async () => {
    await world()
    const r = realm()
    const text = LIST([['Ada Alpha', 'ada@example.org', 'member'], ['Ben Beta', 'ben@example.org', 'helper']])
    await run(r, text)
    const before = { m: await memberships(), p: await persons() }
    const again = await run(r, text)
    expect(again.counts).toMatchObject({ created: 0, unchanged: 2, accounts_created: 0, invites_sent: 0, rejected: 0 })
    expect(again.status).toBe('applied')
    expect({ m: await memberships(), p: await persons() }).toEqual(before)
  })

  it('a disabled person is not reactivated, not placed and not duplicated; the row says what happened and nothing was changed', async () => {
    await world()
    const r = realm()
    await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    const ada = r.users[0]!
    const personId = (await kernelRead(async (tx) => (await tx`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = ${ada.id}`) as unknown as { id: string }[]))[0]!.id
    await kernelWrite((tx) => systemWriter(tx).endAllForUser(personId))
    await kernelWrite((tx) => systemWriter(tx).setPersonState(personId, 'disabled'))
    const before = { m: await memberships(), p: await persons() }
    // Keycloak is not touched for the person: no role mapping, no invite mail
    const touched: string[] = []
    const ensure = r.accounts.ensureAccount
    r.accounts.ensureAccount = async (a) => {
      touched.push(a.email)
      return ensure(a)
    }
    const again = await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    expect(touched).toEqual([])
    expect(again.skipped).toEqual([{ row: 2, code: 'person_disabled' }])
    expect(again.counts).toMatchObject({ created: 0, unchanged: 0 })
    expect({ m: await memberships(), p: await persons() }).toEqual(before)
    const state = (await kernelRead(async (tx) => (await tx`SELECT account_state FROM idt.person WHERE person_id = ${personId}::uuid`) as unknown as { account_state: string }[]))[0]!.account_state
    expect(state).toBe('disabled')
    expect(JSON.stringify(again)).not.toMatch(/@|Ada/)
  })

  it('a person whose membership was ended today does not stop the list: the row is skipped by code, earlier rows stay, later rows are placed, nothing is rewritten', async () => {
    await world()
    const r = realm()
    await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    const ada = r.users[0]!
    const personId = (await kernelRead(async (tx) => (await tx`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = ${ada.id}`) as unknown as { id: string }[]))[0]!.id
    // removed in the product on the day it was made: it started and ended today
    const mid = (await kernelRead(async (tx) => (await tx`SELECT membership_id::text AS id FROM idt.membership WHERE person_id = ${personId}::uuid`) as unknown as { id: string }[]))[0]!.id
    await kernelWrite((tx) => systemWriter(tx).endMembership(mid, { reason: 'removed', now: true }))
    const before = await memberships()
    const res = await run(r, LIST([['Ben Beta', 'ben@example.org', 'member'], ['Ada Alpha', 'ada@example.org', 'member'], ['Cem Gamma', 'cem@example.org', 'member']]))
    expect(res.status).toBe('applied')
    expect(res.skipped).toEqual([{ row: 3, code: 'same_day_restart' }])
    expect(res.counts).toMatchObject({ created: 2 })
    expect(await memberships()).toBe(before + 2)
    expect(JSON.stringify(res)).not.toMatch(/@|Ada/)
  })

  it('a placed person whose membership was changed later is never rewritten by a rerun that names another role: the list is refused as before', async () => {
    await world()
    const r = realm()
    await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    const store = r.store()
    const report = validateList(LIST([['Ada Alpha', 'ada@example.org', 'helper']]), { bodies: await store.listBodies(), roles: vertical().roles })
    const res = await applyImport(report, vertical().roles, memberImportTarget(r.accounts, store), report.sha256)
    expect(res.status).toBe('rejected')
    expect(res.rows.map((x) => x.reason)).toEqual(['role_changed'])
    expect(await memberships()).toBe(1)
  })

  it('a failed projection leaves the membership, is reported by row and code, and a rerun repairs it', async () => {
    await world()
    const r = realm()
    const text = LIST([['Ada Alpha', 'ada@example.org', 'member'], ['Ben Beta', 'ben@example.org', 'member']])
    // the realm is unreachable for the second person once the account exists
    const ensure = r.accounts.ensureAccount
    r.accounts.ensureAccount = async (a) => {
      const res = await ensure(a)
      if (a.email === 'ben@example.org' && res.created) r.down.add(res.userId)
      return res
    }
    const first = await run(r, text)
    expect(first.counts.created).toBe(2)
    expect(first.projection).toEqual({ projected: 1, failed: [{ row: 3, code: 'keycloak_failed' }] })
    expect(await memberships()).toBe(2)
    expect(JSON.stringify(first)).not.toMatch(/@|Ben|Beta|down/i)
    r.down.clear()
    const second = await run(r, text)
    expect(second.counts).toMatchObject({ created: 0, unchanged: 2 })
    expect(second.projection).toEqual({ projected: 2, failed: [] })
    expect(await memberships()).toBe(2)
  })

  it('a removed role whose second logout keeps failing is followed up in the same run: the sessions are ended and the row counts as projected', async () => {
    await world()
    const r = realm()
    await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    const ada = r.users[0]!
    // an admin realm role nobody granted: the projection takes it away and ends the sessions before and after
    r.projection.held.set(ada.id, new Set(['member', 'it-admin']))
    let calls = 0
    r.projection.kc.logoutUser = async () => {
      calls += 1
      // the logout before the removal works, the three attempts after it fail, the follow-up works
      if (calls >= 2 && calls <= 4) throw new Error('Keycloak is down')
    }
    const again = await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    expect(again.projection).toEqual({ projected: 1, failed: [] })
    expect(calls).toBe(5)
    expect([...r.projection.held.get(ada.id)!]).toEqual(['member'])
  })

  it('sessions that could not be ended at all are ended by the next run of the import, once', async () => {
    await world()
    const r = realm()
    const text = LIST([['Ada Alpha', 'ada@example.org', 'member']])
    await run(r, text)
    const ada = r.users[0]!
    r.projection.held.set(ada.id, new Set(['member', 'it-admin']))
    let calls = 0
    let down = true
    r.projection.kc.logoutUser = async () => {
      calls += 1
      // the logout before the removal works, everything after it fails until the directory is back
      if (down && calls >= 2) throw new Error('Keycloak is down')
    }
    expect((await run(r, text)).projection).toEqual({ projected: 0, failed: [{ row: 2, code: 'sessions_not_ended' }] })
    down = false
    calls = 0
    expect((await run(r, text)).projection).toEqual({ projected: 1, failed: [] })
    expect(calls).toBe(1)
    calls = 0
    await run(r, text)
    expect(calls).toBe(0)
  })

  it('an account that is switched off is not placed: a new one is left alone before the account step, and so is one whose person exists already', async () => {
    await world()
    const r = realm()
    // no person row yet
    r.users.push({ id: sub(), email: 'ada@example.org', enabled: false })
    // a person the model holds, unplaced, whose account was switched off
    const ben = { id: sub(), email: 'ben@example.org', enabled: false }
    r.users.push(ben)
    await kernelWrite((tx) => systemWriter(tx).ensurePerson(ben.id, { name: 'Test Person', email: ben.email }))
    const touched: string[] = []
    const ensure = r.accounts.ensureAccount
    r.accounts.ensureAccount = async (a) => {
      touched.push(a.email)
      return ensure(a)
    }
    const res = await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member'], ['Ben Beta', 'ben@example.org', 'member']]))
    expect(res.skipped).toEqual([{ row: 2, code: 'account_disabled' }, { row: 3, code: 'account_disabled' }])
    expect(res.counts).toMatchObject({ created: 0, unchanged: 0 })
    expect(touched).toEqual([])
    expect(await memberships()).toBe(0)
    // and the store itself refuses the write for such an account
    const root = (await r.store().listBodies())[0]!
    expect(await r.store().addMembership({ bodyId: root.id, userId: ben.id, role: vertical().roles.roles[0]! })).toBe('skipped_account_disabled')
    expect(await memberships()).toBe(0)
  })

  it('an erased person is not recognised: erasing clears the account id, so an account that outlives it is placed as a new person', async () => {
    await world()
    const r = realm()
    await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    const ada = r.users[0]!
    const personId = (await kernelRead(async (tx) => (await tx`SELECT person_id::text AS id FROM idt.person WHERE idp_subject = ${ada.id}`) as unknown as { id: string }[]))[0]!.id
    await kernelWrite((tx) => systemWriter(tx).erasePerson(personId))
    const res = await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    expect(res.skipped).toBeUndefined()
    expect(res.counts).toMatchObject({ created: 1 })
    expect(await persons()).toBe(2)
  })
})

describe('the source is read fresh', () => {
  it('app mode gets the legacy store, kernel mode the kernel store, and a flag that changes after the choice refuses the write', async () => {
    const app = await orgStoreForCurrentTenant({ kc: realm().kc as never })
    // the legacy store reads org_units: empty here
    expect(await app.listBodies()).toEqual([])
    await world()
    const chosen = realm()
    const account = sub()
    chosen.users.push({ id: account, email: 'kay@example.org' })
    const kernel = await orgStoreForCurrentTenant({ kc: { ...chosen.projection.kc, getUser: async () => ({ id: account, email: 'kay@example.org', enabled: true }) } as never })
    const [body] = await kernel.listBodies()
    // which store was chosen: only the kernel store settles and skips, and only it writes into the kernel model
    expect([typeof app.settle, typeof app.skips, typeof kernel.settle, typeof kernel.skips]).toEqual(['undefined', 'undefined', 'function', 'function'])
    expect(await kernel.addMembership({ bodyId: body!.id, userId: account, role: vertical().roles.roles[0]! })).toBe('added')
    expect(await memberships()).toBe(1)
    expect(Number(((await getDb()`SELECT count(*)::int AS n FROM org_unit_members`) as unknown as { n: number }[])[0]!.n)).toBe(0)
    // a rollback after the choice
    const r = realm()
    const store = r.store()
    r.users.push({ id: 'u1', email: 'x@example.org' })
    await getDb()`TRUNCATE rollout_flag`
    resetRolloutCacheForTest()
    await expect(store.addMembership({ bodyId: randomUUID(), userId: 'u1', role: vertical().roles.roles[0]! })).rejects.toBeInstanceOf(RosterSourceChanged)
  })
})

describe('the vertical seed in kernel mode', () => {
  const ports = (store: SeedPorts['store']): SeedPorts => ({ store, modules: { messaging: false, files: false }, readConfig: () => '{}', writeConfig: () => {} })

  it('makes the units as anchor and kernel unit under one id and the office as a seat; a rerun finds everything', async () => {
    await goKernel()
    const store = realm().store()
    const first = await seedVertical(vertical(), ports(store))
    expect(first.units.created).toBe(3)
    expect(first.seats.created).toBe(1)
    const units = await kernelRead(async (tx) => (await tx`SELECT org_unit_id::text AS id, app_unit_id::text AS app, parent_org_unit_id IS NULL AS root, kind_key FROM idt.org_unit ORDER BY created_at`) as unknown as { id: string; app: string; root: boolean; kind_key: string }[])
    expect(units).toHaveLength(3)
    for (const u of units) expect(u.id).toBe(u.app)
    expect(units.map((u) => u.kind_key)).toEqual(['council', 'committee', 'group'])
    const anchors = (await getDb()`SELECT id::text AS id FROM org_units`) as unknown as { id: string }[]
    expect(anchors.map((a) => a.id).sort()).toEqual(units.map((u) => u.id).sort())
    const seats = await kernelRead(async (tx) => (await tx`SELECT title, conferred_role_key FROM idt.seat WHERE seat_kind = 'office'`) as unknown as { title: string; conferred_role_key: string }[])
    expect(seats).toHaveLength(1)
    expect(seats[0]!.title).toBe('Chair')
    // the legacy offices table is not written
    expect(Number(((await getDb()`SELECT count(*)::int AS n FROM committee_roles`) as unknown as { n: number }[])[0]!.n)).toBe(0)

    const second = await seedVertical(vertical(), ports(realm().store()))
    expect(second.units).toEqual({ created: 0, adopted: 0, present: 3 })
    expect(second.seats).toEqual({ created: 0, present: 1 })
    expect(await persons()).toBe(0)
  })
})

// What a new customer really goes through: its first root is a legacy anchor (made by tenant creation in app mode), the move to the kernel roster
// backfills it (the unit gets an id of its own, the anchor id is its app_unit_id), and only then the vertical is seeded under it and the list imported.
describe('the production sequence on a backfilled root', () => {
  it('adopt, then seed the vertical under the backfilled root, then import into it', async () => {
    const anchor = await legacy.unit({ name: 'Assembly', kind: 'council' })
    const council = sub()
    const it = sub()
    const kcAdopt = fakeKc({ users: kcAccounts(council, it), roles: { 'council-admin': [council], 'it-admin': [it] } })
    const proj = realmKc({ [council]: ['council-admin'], [it]: ['it-admin'] })
    expect((await adoptKernelRoster({ kc: Object.assign({}, kcAdopt, proj.kc), nextCommand: 'adopt-kernel-roster x' })).status).toBe('adopted')
    const root = (await kernelRead(async (tx) => (await tx`SELECT org_unit_id::text AS id, app_unit_id::text AS app, body_id::text AS body FROM idt.org_unit`) as unknown as { id: string; app: string; body: string }[]))[0]!
    expect(root.app).toBe(anchor)
    expect(root.id).not.toBe(anchor) // the backfilled unit has an id of its own

    const r = realm()
    const seeded = await seedVertical(vertical(), { store: r.store(), modules: { messaging: false, files: false }, readConfig: () => '{}', writeConfig: () => {} })
    expect(seeded.units).toEqual({ created: 2, adopted: 1, present: 0 })
    const units = await kernelRead(async (tx) => (await tx`SELECT name, body_id::text AS body, parent_org_unit_id::text AS parent FROM idt.org_unit ORDER BY created_at`) as unknown as { name: string; body: string; parent: string | null }[])
    expect(units.map((u) => u.name)).toEqual(['Assembly', 'Executive', 'Operations'])
    expect(new Set(units.map((u) => u.body)).size).toBe(1) // the children are in the body of the backfilled root
    expect(units[1]!.parent).toBe(root.id)

    // the list names the root by its anchor id and places people in the backfilled unit
    expect(await r.store().listBodies()).toEqual([{ id: anchor, name: 'Assembly' }])
    const res = await run(r, LIST([['Ada Alpha', 'ada@example.org', 'member']]))
    expect(res.counts.created).toBe(1)
    const placed = await kernelRead(async (tx) => (await tx`SELECT u.org_unit_id::text AS unit FROM idt.membership m JOIN idt.org_unit u ON u.org_unit_id = m.org_unit_id WHERE m.source = 'provisioning'`) as unknown as { unit: string }[])
    expect(placed).toEqual([{ unit: root.id }])
    // a second seed finds everything
    const again = await seedVertical(vertical(), { store: r.store(), modules: { messaging: false, files: false }, readConfig: () => '{}', writeConfig: () => {} })
    expect(again.units).toEqual({ created: 0, adopted: 0, present: 3 })
  })
})
