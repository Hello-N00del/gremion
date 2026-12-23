// The blueprint seed in KERNEL mode (user management, U14), over a real database with the kernel chain applied: there is no signed-in person, so the
// roster is written through the system writer, the anchor and the kernel unit of a committee together, and the legacy roster tables stay empty. A rerun
// writes nothing twice, and a model that is not ready is refused before a single Keycloak account exists.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runSeed } from './seed'
import { STURA_BLUEPRINT } from './stura-fixture'
import { getDb } from '../db'
import type { Adapters, ProvisioningSubsystem } from '../governance/provisioning/types'
import { resetRolloutCacheForTest, setRollout } from '../rollout'
import { kernelRead } from '../roster/kernel-read'
import { kernelWrite, RosterPreconditionError, systemWriter } from '../roster/system-writer'
import { applyKernelChain } from '../roster/testing/apply-kernel-chain'
import { resetRosterWorld } from '../roster/testing/backfill-world'

beforeEach(async () => {
  await resetRosterWorld()
  resetRolloutCacheForTest()
}, 120_000)
afterEach(async () => {
  await getDb()`TRUNCATE rollout_flag`
  resetRolloutCacheForTest()
})

function fakeKc() {
  let next = 0
  const existing = new Map<string, string>()
  return {
    created: [] as string[],
    existing,
    async createUser(data: { username: string }) {
      if (existing.has(data.username)) throw new Error('409 user exists')
      this.created.push(data.username)
      const id = `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`
      existing.set(data.username, id)
      return id
    },
    async listUsers(opts: { search?: string }) {
      const id = existing.get(opts.search ?? '')
      return id ? [{ id, username: opts.search }] : []
    },
    async listRealmRoles() {
      return ['guest', 'member', 'finance', 'council-admin', 'it-admin'].map((n) => ({ id: `role-${n}`, name: n }))
    },
    async assignRoles() {},
    async listGroups() {
      return []
    },
    async addUserToGroup() {},
  }
}

function adapter(name: ProvisioningSubsystem['name']): ProvisioningSubsystem {
  let n = 0
  return {
    name,
    async ensureResource() {
      return { externalId: `${name}-${++n}` }
    },
    async removeResource() {},
    async addMember() {},
    async removeMember() {},
    async reconcileMembers() {},
  }
}
const adapters = (): Adapters => ({ keycloak: adapter('keycloak'), matrix: adapter('matrix'), nextcloud: adapter('nextcloud') })

const count = async (table: string) => Number(((await kernelRead(async (tx) => (await tx.unsafe(`SELECT count(*)::int AS n FROM idt.${table}`)) as unknown as { n: number }[]))[0]!.n))
const legacyCount = async (table: string) => Number(((await getDb().unsafe(`SELECT count(*)::int AS n FROM ${table}`)) as unknown as { n: number }[])[0]!.n)

describe('runSeed in kernel mode', () => {
  it('refuses a model that is not ready BEFORE the first Keycloak account is made', async () => {
    await getDb().unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
    await applyKernelChain(getDb()) // the chain, no catalogue
    await setRollout('roster.source', 'kernel', 'test')
    const kc = fakeKc()
    await expect(runSeed(STURA_BLUEPRINT, { kc: kc as never, adapters: adapters(), password: 'pw' })).rejects.toBeInstanceOf(RosterPreconditionError)
    expect(kc.created).toEqual([])
    expect(await legacyCount('org_units')).toBe(0)
  })

  it('writes the units as anchor and kernel unit, the members, the offices, the tenures, the persons and the grants of the admins; the legacy roster stays empty', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const kc = fakeKc()
    const report = await runSeed(STURA_BLUEPRINT, { kc: kc as never, adapters: adapters(), password: 'pw' })
    expect(report.orgUnits).toBe(STURA_BLUEPRINT.orgUnits.length)
    expect(report.errors).toEqual([])
    // one id for the anchor and the kernel unit
    const units = await kernelRead(async (tx) => (await tx`SELECT org_unit_id::text AS id, app_unit_id::text AS app FROM idt.org_unit`) as unknown as { id: string; app: string }[])
    expect(units).toHaveLength(STURA_BLUEPRINT.orgUnits.length)
    for (const u of units) expect(u.id).toBe(u.app)
    const anchors = (await getDb()`SELECT id::text AS id FROM org_units`) as unknown as { id: string }[]
    expect(anchors.map((a) => a.id).sort()).toEqual(units.map((u) => u.id).sort())
    // people and structure
    expect(await count('seat')).toBe(STURA_BLUEPRINT.roles.length)
    expect(await count('tenure')).toBe(STURA_BLUEPRINT.assignments.length)
    expect(await count('membership')).toBe(STURA_BLUEPRINT.memberships.length)
    expect(await count('person')).toBe(STURA_BLUEPRINT.users.length)
    // the seeded it-admin holds its customer-level grant, audited as the service principal
    const adminGrants = await kernelRead(async (tx) => (await tx`SELECT role_key FROM idt.authz_grant WHERE source = 'migration' AND state = 'active' ORDER BY role_key`) as unknown as { role_key: string }[])
    const wanted = new Set(STURA_BLUEPRINT.users.filter((u) => u.realmRole === 'it-admin' || u.realmRole === 'council-admin').map((u) => (u.realmRole === 'it-admin' ? 'it_admin' : 'council_admin')))
    expect(new Set(adminGrants.map((g) => g.role_key))).toEqual(wanted)
    const audited = (await getDb()`SELECT user_id FROM audit_log WHERE field = 'admin.grant' ORDER BY id DESC LIMIT ${adminGrants.length}`) as unknown as { user_id: string }[]
    expect(new Set(audited.map((a) => a.user_id))).toEqual(new Set(['seed-service']))
    // the legacy roster tables are not written
    for (const t of ['org_unit_members', 'committee_roles', 'role_assignments']) expect(await legacyCount(t)).toBe(0)
  })

  it('a rerun writes nothing twice', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const kc = fakeKc()
    await runSeed(STURA_BLUEPRINT, { kc: kc as never, adapters: adapters(), password: 'pw' })
    // the units of a second run would be new committees: the route refuses a seeded database. What is idempotent is the people and offices part,
    // run again over the same committees:
    const before = { person: await count('person'), grant: await count('authz_grant'), membership: await count('membership'), seat: await count('seat'), tenure: await count('tenure') }
    const { seedMemberships, seedRoles, seedAssignments } = await import('./seed')
    const units = (await getDb()`SELECT id::text AS id, name FROM org_units`) as unknown as { id: string; name: string }[]
    const idMap = new Map(STURA_BLUEPRINT.orgUnits.map((o) => [o.key, units.find((u) => u.name === o.name)!.id]))
    const userMap = new Map(kc.existing)
    await seedMemberships(STURA_BLUEPRINT, userMap, idMap, adapters())
    const roleMap = await seedRoles(STURA_BLUEPRINT, idMap)
    await seedAssignments(STURA_BLUEPRINT, roleMap, userMap)
    expect({ person: await count('person'), grant: await count('authz_grant'), membership: await count('membership'), seat: await count('seat'), tenure: await count('tenure') }).toEqual(before)
  })

  it('says which memberships it did not add and why, by outcome and unit key, never by person', async () => {
    await setRollout('roster.source', 'kernel', 'test')
    const kc = fakeKc()
    await runSeed(STURA_BLUEPRINT, { kc: kc as never, adapters: adapters(), password: 'pw' })
    const first = STURA_BLUEPRINT.memberships[0]!
    const sub = kc.existing.get(first.userKey)!
    await kernelWrite(async (tx) => {
      const w = systemWriter(tx)
      const personId = await w.ensurePerson(sub, { name: 'Test Person', email: 'kept@example.org' })
      await w.endAllForUser(personId)
      await w.setPersonState(personId, 'disabled')
    })
    const units = (await getDb()`SELECT id::text AS id, name FROM org_units`) as unknown as { id: string; name: string }[]
    const idMap = new Map(STURA_BLUEPRINT.orgUnits.map((o) => [o.key, units.find((u) => u.name === o.name)!.id]))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const { seedMemberships } = await import('./seed')
      await seedMemberships(STURA_BLUEPRINT, new Map(kc.existing), idMap, adapters())
      const line = warn.mock.calls.map((c) => c.join(' ')).find((l) => l.startsWith('[seed] memberships not added'))!
      expect(line).toContain('person_disabled')
      expect(line).toContain('present')
      expect(line).toContain(first.orgUnitKey)
      expect(line).not.toContain('@')
      expect(line).not.toContain(sub)
    } finally {
      warn.mockRestore()
    }
  })
})
