// The world of the cutover suites (user management, U7): a clean kernel model, a clean legacy roster, a Keycloak stand-in, and
// the SQL that writes legacy rows. Test code only.
//
// A CLEAN kernel model matters here: the backfill counts both sides, and the idt tables refuse DELETE, so rows of an earlier file or run
// would blur every count. The schema is dropped and the chain applied again (the shared integration database is the test database, never a
// customer's), then the vendor roles, the capabilities and the unit kinds are seeded.
import { randomUUID } from 'node:crypto'
import { getDb } from '../../db'
import { resetRolloutCacheForTest } from '../../rollout'
import { requireTenant } from '../../tenant/context'
import type { KcSource } from '../backfill'
import { ADMIN_REALM_ROLES, MEMBER_REALM_ROLE } from '../mapping'
import type { ProjectionKc } from '../realm-projection'
import { applyKernelChain } from './apply-kernel-chain'
import { inKernel, seedKernelBase } from './idt-fixture'

export async function clearLegacyRoster(): Promise<void> {
  const sql = getDb()
  await sql`DELETE FROM rollout_flag`
  await sql`DELETE FROM roster_cutover_run`
  // Members, roles, assignments and history go with them. TRUNCATE, not DELETE: the suites share one database, and a protocol
  // that an earlier file left behind refuses the DELETE (protocols_committee_id_fkey has no cascade).
  await sql`TRUNCATE org_units RESTART IDENTITY CASCADE`
  resetRolloutCacheForTest()
}

/** Drops idt, applies the chain, seeds the base and the administration body kind, clears the legacy roster. Returns the customer id. */
export async function resetRosterWorld(): Promise<{ customerId: string }> {
  const sql = getDb()
  await clearLegacyRoster()
  await sql.unsafe('DROP SCHEMA IF EXISTS idt CASCADE')
  await applyKernelChain(sql)
  const customerId = requireTenant().id
  await seedKernelBase(sql, customerId)
  await inKernel(sql, customerId, async (tx) => {
    await tx`INSERT INTO idt.org_unit_kind (kind_key, customer_id, level, label_de, label_en, can_hold_seats, origin, created_by_kind, updated_by_kind)
             VALUES ('verwaltung', ${customerId}, 'body', 'verwaltung', 'administration', true, 'vendor_default', 'system', 'system')
             ON CONFLICT (kind_key) DO NOTHING`
  })
  return { customerId }
}

// ---- the legacy roster ---------------------------------------------------------------------------------------------

const sqlOf = () => getDb()
/** A SQL date expression or null, spliced (test values only). */
const expr = (e: string | null | undefined, fallback = 'NULL') => (e === undefined ? fallback : e === null ? 'NULL' : e)

export const legacy = {
  async unit(o: { id?: string; name: string; parent?: string | null; kind?: string }): Promise<string> {
    const id = o.id ?? randomUUID()
    await sqlOf()`INSERT INTO org_units (id, name, parent_id, kind) VALUES (${id}, ${o.name}, ${o.parent ?? null}, ${o.kind ?? 'committee'})`
    return id
  },
  async member(o: { unit: string; sub: string; type?: 'elected' | 'unelected' | 'employee'; voting?: boolean; termStart?: string | null; termEnd?: string | null; joinedAt?: string }): Promise<void> {
    await sqlOf().unsafe(
      `INSERT INTO org_unit_members (org_unit_id, user_keycloak_id, membership_type, voting, term_start, term_end, joined_at) VALUES ($1, $2, $3, $4, ${expr(o.termStart)}, ${expr(o.termEnd)}, ${o.joinedAt ?? "'2025-03-01 09:00:00+00'"})`,
      [o.unit, o.sub, o.type ?? 'elected', o.voting ?? true],
    )
  },
  async seat(o: { id?: string; unit: string; name: string; method?: 'helios' | 'poll' | 'manual'; elected?: boolean; grace?: number }): Promise<string> {
    const id = o.id ?? randomUUID()
    await sqlOf()`INSERT INTO committee_roles (id, org_unit_id, name, election_method, is_elected, grace_period_days)
                  VALUES (${id}, ${o.unit}, ${o.name}, ${o.method ?? 'manual'}, ${o.elected ?? false}, ${o.grace ?? 14})`
    return id
  },
  async assignment(o: { seat: string; sub: string; start?: string | null; end?: string | null; status?: 'active' | 'grace' | 'expired' | 'vacated'; helios?: string | null; createdAt?: string; by?: string }): Promise<string> {
    const rows = (await sqlOf().unsafe(
      `INSERT INTO role_assignments (role_id, user_keycloak_id, start_date, end_date, status, assigned_by_keycloak_id, helios_election_id, created_at)
       VALUES ($1, $2, ${expr(o.start, 'current_date - 30')}, ${expr(o.end, 'current_date + 300')}, $3, $4, $5, ${o.createdAt ?? "'2026-01-05 10:00:00+00'"}) RETURNING id::text AS id`,
      [o.seat, o.sub, o.status ?? 'active', o.by ?? o.sub, o.helios ?? null],
    )) as unknown as { id: string }[]
    return rows[0]!.id
  },
  async history(o: { seat: string; sub: string | null; start: string; end: string; reason?: 'expired' | 'resigned' | 'removed' | 'recalled'; createdAt?: string }): Promise<string> {
    const rows = (await sqlOf().unsafe(
      `INSERT INTO role_assignment_history (role_id, user_keycloak_id, start_date, end_date, ended_reason, created_at)
       VALUES ($1, $2, ${o.start}, ${o.end}, $3, ${o.createdAt ?? `(${o.end})::timestamptz`}) RETURNING id::text AS id`,
      [o.seat, o.sub, o.reason ?? 'expired'],
    )) as unknown as { id: string }[]
    return rows[0]!.id
  },
}

// ---- Keycloak ------------------------------------------------------------------------------------------------------

export interface FakeKcUser {
  id: string
  username?: string
  email?: string
  firstName?: string
  lastName?: string
  /** default true */
  enabled?: boolean
}

export interface FakeKc extends KcSource {
  calls: { getUser: number; listRealmRoleMembers: number }
}

/**
 * `users` are the accounts Keycloak knows (any other id: getUser throws the same "User not found" the real client throws),
 * `roles` maps a realm role to the ids that hold it directly, `groups` maps a group name to its members.
 * `fail: true` makes getUser fail like an outage (a plain error, not "not found").
 */
export function fakeKc(o: { users: FakeKcUser[]; roles?: Record<string, string[]>; groups?: Record<string, string[]>; roleGroups?: Record<string, string[]>; children?: Record<string, string[]>; fail?: boolean }): FakeKc {
  const byId = new Map(o.users.map((u) => [u.id, u]))
  const full = (u: FakeKcUser) => ({ username: u.username ?? `user-${u.id.slice(0, 6)}`, email: u.email ?? `${u.id.slice(0, 8)}@example.org`, firstName: u.firstName ?? 'Test', lastName: u.lastName ?? `User ${u.id.slice(0, 4)}`, enabled: true, emailVerified: true, ...u })
  const calls = { getUser: 0, listRealmRoleMembers: 0 }
  return {
    calls,
    async getUser(id: string) {
      calls.getUser++
      if (o.fail) throw new Error('Keycloak is down')
      const u = byId.get(id)
      if (!u) throw new Error('User not found')
      return full(u)
    },
    async listRealmRoleMembers(role: string) {
      calls.listRealmRoleMembers++
      return (o.roles?.[role] ?? []).map((id) => full(byId.get(id) ?? { id }))
    },
    async listGroups() {
      return Object.keys(o.groups ?? {}).map((name) => ({ id: `g-${name}`, name, path: `/${name}` }))
    },
    // realm groups that carry a realm role (by group name), and the subgroups of a group (by group name)
    async listRealmRoleGroups(role: string) {
      return (o.roleGroups?.[role] ?? []).map((name) => ({ id: `g-${name}`, name, path: `/${name}` }))
    },
    async listSubGroups(groupId: string) {
      return (o.children?.[groupId.replace(/^g-/, '')] ?? []).map((name) => ({ id: `g-${name}`, name, path: `/${name}` }))
    },
    async getGroupMembers(groupId: string) {
      const name = groupId.replace(/^g-/, '')
      return (o.groups?.[name] ?? []).map((id) => full(byId.get(id) ?? { id }))
    },
  } as FakeKc
}

export const sub = () => randomUUID()
export const accounts = (...ids: string[]): FakeKcUser[] => ids.map((id) => ({ id }))

// ---- the realm, for the projection ----------------------------------------------------------------------------------

export const REALM = [...ADMIN_REALM_ROLES.map((r) => r.realmRole as string), MEMBER_REALM_ROLE, 'custom-role'].map((name) => ({ id: `role-${name}`, name }))

/** A realm that remembers: the roles each user holds directly, the required actions, the logouts, who has a second factor. */
export function realmKc(initial: Record<string, string[]> = {}, o: { otp?: string[]; down?: boolean; inherited?: Record<string, string[]> } = {}) {
  const held = new Map(Object.entries(initial).map(([k, v]) => [k, new Set(v)]))
  const log = { actions: [] as { user: string; actions: string[] }[], logouts: [] as string[] }
  const guard = () => {
    if (o.down) throw new Error('Keycloak is down')
  }
  const kc: ProjectionKc = {
    async listRealmRoles() {
      guard()
      return REALM
    },
    async listUserRoles(id) {
      guard()
      // effective roles: the direct ones and the ones a group or a composite gives
      return REALM.filter((r) => held.get(id)?.has(r.name) || o.inherited?.[id]?.includes(r.name))
    },
    async listDirectRealmRoles(id) {
      guard()
      return REALM.filter((r) => held.get(id)?.has(r.name))
    },
    async assignRoles(id, roles) {
      guard()
      const s = held.get(id) ?? new Set<string>()
      for (const r of roles) s.add(r.name)
      held.set(id, s)
    },
    async removeRealmRoles(id, roles) {
      guard()
      for (const r of roles) held.get(id)?.delete(r.name)
    },
    async addRequiredActions(id, actions) {
      guard()
      log.actions.push({ user: id, actions: [...actions] })
    },
    async logoutUser(id) {
      guard()
      log.logouts.push(id)
    },
    async hasOtpCredential(id) {
      guard()
      return (o.otp ?? []).includes(id)
    },
  }
  return { kc, held, log }
}

