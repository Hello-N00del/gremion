// Shared seeding for the authz integration suites: two customers' worth of
// persons and bodies, the catalogue synced, grants inserted as the owner
// (bypassing RLS) so each test controls state exactly.
import type { Sql } from '@gremion/db'
import { syncAuthzCatalogue } from '../../src/authz/sync.ts'
import { buildKernelDb, uuidv7, type KernelDb } from './db.ts'

export const ALL_MODULES = ['publishing', 'votes', 'board', 'calendar', 'finance', 'elections', 'content', 'files', 'messaging', 'handover', 'vault']
export const moduleIds = new Map(ALL_MODULES.map((k) => [k, uuidv7()]))

/** A mutable stand-in for the per-request registry read: tests flip it between decisions. */
export function makeRegistry(initial: string[]) {
  let enabled = new Set(initial)
  let reads = 0
  return {
    read: async (_customerId: string): Promise<ReadonlySet<string>> => {
      reads++
      return new Set(enabled)
    },
    set(keys: string[]) {
      enabled = new Set(keys)
    },
    get reads() {
      return reads
    },
  }
}

/** An active person with every NOT NULL column 080-a's idt.person has. */
export async function insertPerson(admin: Sql, customerId: string, personId: string, sub: string): Promise<void> {
  await admin`
    INSERT INTO idt.person (person_id, customer_id, idp_subject, display_name, email, account_state, pseudonym, activated_at, created_by_kind, updated_by_kind)
    VALUES (${personId}::uuid, ${customerId}::uuid, ${sub}, ${sub}, ${sub + '@example.test'}, 'active', ${'p-' + personId}, now(), 'system', 'system')`
}

/** A body of `kindKey` (one verwaltung per customer, as 080-a's unique index holds). */
export async function insertBody(admin: Sql, customerId: string, bodyId: string, kindKey: string): Promise<void> {
  await admin`
    INSERT INTO idt.body (body_id, customer_id, kind_key, name, created_by_kind, updated_by_kind)
    VALUES (${bodyId}::uuid, ${customerId}::uuid, ${kindKey}, ${kindKey + '-' + bodyId.slice(-8)}, 'system', 'system')`
}

export interface World {
  db: KernelDb
  bodyA: string
  bodyB: string
  verwaltung: string
  persons: Record<string, string>
}

export async function buildWorld(name: string, enabled: string[] = ALL_MODULES, people = ['alice', 'bob', 'admin']): Promise<World> {
  const db = await buildKernelDb(name)
  const bodyA = uuidv7()
  const bodyB = uuidv7()
  const verwaltung = uuidv7()
  for (const [id, kind] of [[bodyA, 'fachschaftsrat'], [bodyB, 'fachschaftsrat'], [verwaltung, 'verwaltung']] as const) await insertBody(db.admin, db.customerId, id, kind)
  const persons: Record<string, string> = {}
  for (const p of people) {
    persons[p] = uuidv7()
    await insertPerson(db.admin, db.customerId, persons[p]!, 'sub-' + p)
  }
  await syncAuthzCatalogue(db.app, { customerId: db.customerId, moduleIds, enabledModules: new Set(enabled) })
  return { db, bodyA, bodyB, verwaltung, persons }
}

export interface GrantSeed {
  bodyId: string
  personId: string
  kind?: 'role' | 'capability'
  key: string
  state?: string
  validFrom?: string
  validUntil?: string | null
  resource?: { kind: string; id: string }
  source?: string
  granterKind?: 'operator' | 'person' | 'system'
}

/** Inserts one grant as the owner. Returns grant_id. */
export async function seedGrant(admin: Sql, customerId: string, g: GrantSeed): Promise<string> {
  const id = uuidv7()
  const kind = g.kind ?? 'role'
  const granterKind = g.granterKind ?? 'operator'
  const granter = granterKind === 'system' ? null : uuidv7()
  // audit columns keep a legal kind so a bogus granter_kind is refused by authz_grant_granter_check ALONE
  const auditKind = (granterKind as string) === 'customer_admin' ? 'person' : granterKind
  await admin`
    INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, capability_key, resource_kind, resource_id,
      valid_from, valid_until, granter_kind, granted_by, source, state, created_by_kind, created_by, updated_by_kind, updated_by)
    VALUES (${id}::uuid, ${customerId}::uuid, ${g.bodyId}::uuid, ${g.personId}::uuid, ${kind}, ${kind === 'role' ? g.key : null}, ${kind === 'capability' ? g.key : null},
      ${g.resource?.kind ?? null}, ${g.resource?.id ?? null}::uuid, ${g.validFrom ?? new Date().toISOString()}::timestamptz, ${g.validUntil ?? null}::timestamptz,
      ${granterKind}, ${granter}::uuid, ${g.source ?? 'control_panel'}, ${g.state ?? 'active'}, ${auditKind}, ${granter}::uuid, ${auditKind}, ${granter}::uuid)`
  return id
}

// ---------------------------------------------------------------------------------------------------------------
// Roster fixtures (U1: org units, seats, memberships, tenures; the derived-grant and guard suites). Additive: the
// grant suites above keep using buildWorld/seedGrant unchanged. Every insert runs as the owner (bypasses RLS) so a
// test controls the exact row; the triggers under test fire all the same.
// ---------------------------------------------------------------------------------------------------------------

/** `current_date + days` as 'YYYY-MM-DD', computed by the database (one clock, one timezone). */
export async function dayOffset(admin: Sql, days: number): Promise<string> {
  const r = await admin<{ d: string }[]>`SELECT (current_date + ${days}::int)::text AS d`
  return r[0]!.d
}

/** A unit (committee / group / council) of a body. */
export async function insertOrgUnit(admin: Sql, customerId: string, bodyId: string, kindKey: 'council' | 'committee' | 'group', name: string, extra: { id?: string; appUnitId?: string } = {}): Promise<string> {
  const id = extra.id ?? uuidv7()
  await admin`
    INSERT INTO idt.org_unit (org_unit_id, customer_id, body_id, kind_key, name, created_by_kind, updated_by_kind)
    VALUES (${id}::uuid, ${customerId}::uuid, ${bodyId}::uuid, ${kindKey}, ${name}, 'system', 'system')`
  if (extra.appUnitId) await admin`UPDATE idt.org_unit SET app_unit_id = ${extra.appUnitId}::uuid WHERE org_unit_id = ${id}::uuid`
  return id
}

export interface SeatSeed {
  bodyId: string
  orgUnitId: string | null
  title?: string
  conferredRoleKey?: string | null
  graceDays?: number
  cardinality?: 'single' | 'multiple'
}
export async function insertSeat(admin: Sql, customerId: string, s: SeatSeed): Promise<string> {
  const id = uuidv7()
  await admin`
    INSERT INTO idt.seat (seat_id, customer_id, body_id, org_unit_id, title, seat_kind, fill_mode, conferred_role_key, holder_cardinality, voting, created_by_kind, updated_by_kind)
    VALUES (${id}::uuid, ${customerId}::uuid, ${s.bodyId}::uuid, ${s.orgUnitId}::uuid, ${s.title ?? 'Vorsitz'}, 'office', 'appointment', ${s.conferredRoleKey ?? null}, ${s.cardinality ?? 'single'}, false, 'system', 'system')`
  if (s.graceDays !== undefined) await admin`UPDATE idt.seat SET grace_days = ${s.graceDays} WHERE seat_id = ${id}::uuid`
  return id
}

export interface MembershipSeed {
  bodyId: string
  orgUnitId: string | null
  personId: string
  kind?: 'elected_member' | 'non_voting_helper' | 'employee' | 'initiative_member' | 'initiative_lead'
  voting?: boolean
  validFrom: string
  validUntil?: string | null
}
export async function insertMembership(admin: Sql, customerId: string, m: MembershipSeed): Promise<string> {
  const id = uuidv7()
  const kind = m.kind ?? 'elected_member'
  await admin`
    INSERT INTO idt.membership (membership_id, customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, valid_until, source, created_by_kind, updated_by_kind)
    VALUES (${id}::uuid, ${customerId}::uuid, ${m.bodyId}::uuid, ${m.orgUnitId}::uuid, ${m.personId}::uuid, ${kind}, ${m.voting ?? kind === 'elected_member'}, ${m.validFrom}::date, ${m.validUntil ?? null}::date, 'admin', 'system', 'system')`
  return id
}

export interface TenureSeed {
  bodyId: string
  seatId: string
  personId: string
  startsOn: string
  plannedEndOn?: string | null
  endedOn?: string | null
}
export async function insertTenure(admin: Sql, customerId: string, t: TenureSeed): Promise<string> {
  const id = uuidv7()
  await admin`
    INSERT INTO idt.tenure (tenure_id, customer_id, body_id, seat_id, seat_holder_cardinality, person_id, starts_on, planned_end_on, ended_on, end_reason, source, created_by_kind, updated_by_kind)
    VALUES (${id}::uuid, ${customerId}::uuid, ${t.bodyId}::uuid, ${t.seatId}::uuid, 'single', ${t.personId}::uuid, ${t.startsOn}::date, ${t.plannedEndOn ?? null}::date, ${t.endedOn ?? null}::date,
      ${t.endedOn ? 'term_end' : null}, 'appointment', 'system', 'system')`
  return id
}

/** A customer-defined role (an office bundle when `owner` is set), as the app's role writer will insert it. */
export async function insertCustomRole(admin: Sql, customerId: string, key: string, o: { capabilityKeys?: string[]; owner?: string | null; scopeLevel?: 'body' | 'customer'; state?: 'active' | 'retired'; privileged?: boolean } = {}): Promise<void> {
  await admin`
    INSERT INTO idt.role (role_key, customer_id, label_de, label_en, scope_level, privileged, capability_keys, origin, state, created_by_kind, updated_by_kind)
    VALUES (${key}, ${customerId}::uuid, ${key}, ${key}, ${o.scopeLevel ?? 'body'}, ${o.privileged ?? false}, ${admin.array(o.capabilityKeys ?? [])}::text[], 'customer_defined', 'active', 'system', 'system')`
  if (o.owner) await admin`UPDATE idt.role SET owner_org_unit_id = ${o.owner}::uuid WHERE role_key = ${key}`
  if (o.state === 'retired') await admin`UPDATE idt.role SET state = 'retired' WHERE role_key = ${key}`
}

/** All grants of one origin (a membership or a tenure), any state, oldest first. */
export async function originGrants(admin: Sql, origin: { membershipId?: string; tenureId?: string }) {
  return admin<{ grant_id: string; role_key: string; state: string; source: string; resource_kind: string | null; resource_id: string | null; valid_from: Date; valid_until: Date | null; revoke_reason: string | null; revoked_by_kind: string | null }[]>`
    SELECT grant_id::text, role_key, state, source, resource_kind, resource_id::text, valid_from, valid_until, revoke_reason, revoked_by_kind
      FROM idt.authz_grant
     WHERE origin_membership_id IS NOT DISTINCT FROM ${origin.membershipId ?? null}::uuid AND origin_tenure_id IS NOT DISTINCT FROM ${origin.tenureId ?? null}::uuid
     ORDER BY created_at, grant_id`
}
