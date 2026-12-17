// WHERE an id of a request lives, and who may act there (user management, U17).
//
// A path or body id that names a role, an office, a grant, a membership or a tenure is resolved to its committee ON THE SERVER, and the right
// is asked for THAT committee (the caller's claim about it is never trusted). An id that names a committee of another unit, an id that does not
// exist and an id that is malformed after the caller was allowed to ask all end the same way: `resolve*` answers `scope: null`, `authorise`
// denies it, and the answer is `unit_scope` when the caller holds the right in SOME unit and `forbidden` when they hold it nowhere. A caller
// therefore cannot tell "not yours" from "not there".
//
// Unit ids in and out are APP ids (`org_units.id`, kernel `app_unit_id`; a committee made after the cutover has one id for both), the vocabulary of the
// rights facts. The kernel's own ids appear only in `kernel` fields that go to the kernel client.
import type { Facts, GrantFact, Scope } from '@gremion/rights'
import { evaluate } from '@gremion/rights'
import type { RightKey } from '@gremion/rights'
import { checkRight, type RightCheckUser, type RightEvent } from '$lib/rights/check'
import { can } from '$lib/rights/can'
import { loadFacts } from '$lib/rights/load'
import { rosterRead, unitIdFor } from '$lib/server/roster/ids'
import { UUID } from '$lib/server/roster/kernel-writes'
import { customerScopeId } from './audit'

export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
export const ROLE_KEY = /^[a-z][a-z0-9_]{1,39}$/

export interface UnitRef {
  /** the app id of the committee */
  appUnitId: string
  /** the kernel org_unit id and its body */
  orgUnitId: string
  bodyId: string
  kindKey: string
  state: string
}

/** The committee behind an app id (or a kernel id), or null. */
export async function unitRef(id: string): Promise<UnitRef | null> {
  if (!isUuid(id)) return null
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT coalesce(app_unit_id, org_unit_id)::text AS app_unit_id, org_unit_id::text AS org_unit_id, body_id::text AS body_id, kind_key, state
        FROM idt.org_unit WHERE app_unit_id = ${id}::uuid OR org_unit_id = ${id}::uuid LIMIT 1`) as unknown as { app_unit_id: string; org_unit_id: string; body_id: string; kind_key: string; state: string }[]
    const r = rows[0]
    return r ? { appUnitId: r.app_unit_id, orgUnitId: r.org_unit_id, bodyId: r.body_id, kindKey: r.kind_key, state: r.state } : null
  })
}

export interface Located<T> {
  /** where the right is asked; null = the id is unknown (or malformed): denied like a foreign one */
  scope: Scope | null
  row: T | null
}

const NOT_FOUND = { scope: null, row: null } as const
const unitOrCustomer = (appUnit: string | null): Scope => (appUnit === null ? 'customer' : { unit: appUnit })

export interface RoleRow {
  roleKey: string
  scopeLevel: 'body' | 'customer'
  origin: 'vendor_default' | 'customer_defined'
  state: string
  ownerAppUnitId: string | null
  ownerOrgUnitId: string | null
}

export async function locateRole(key: unknown): Promise<Located<RoleRow>> {
  if (typeof key !== 'string' || !ROLE_KEY.test(key)) return NOT_FOUND
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT r.role_key, r.scope_level, r.origin, r.state, r.owner_org_unit_id::text AS owner_org_unit_id, coalesce(ou.app_unit_id, ou.org_unit_id)::text AS owner_app
        FROM idt.role r LEFT JOIN idt.org_unit ou ON ou.org_unit_id = r.owner_org_unit_id
       WHERE r.role_key = ${key}`) as unknown as { role_key: string; scope_level: 'body' | 'customer'; origin: 'vendor_default' | 'customer_defined'; state: string; owner_org_unit_id: string | null; owner_app: string | null }[]
    const r = rows[0]
    if (!r) return NOT_FOUND
    return { scope: unitOrCustomer(r.owner_app), row: { roleKey: r.role_key, scopeLevel: r.scope_level, origin: r.origin, state: r.state, ownerAppUnitId: r.owner_app, ownerOrgUnitId: r.owner_org_unit_id } }
  })
}

export interface SeatRow {
  seatId: string
  appSeatId: string | null
  appUnitId: string
  orgUnitId: string
  bodyId: string
  title: string
  state: string
  graceDays: number
  conferredRoleKey: string | null
}

/** An office by its id: the kernel seat id or the legacy `committee_roles.id`. */
export async function locateSeat(id: unknown): Promise<Located<SeatRow>> {
  if (!isUuid(id)) return NOT_FOUND
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT s.seat_id::text, s.app_seat_id::text, s.title, s.state, s.grace_days, s.conferred_role_key, s.body_id::text AS body_id, s.org_unit_id::text AS org_unit_id,
             coalesce(ou.app_unit_id, ou.org_unit_id)::text AS app_unit_id
        FROM idt.seat s JOIN idt.org_unit ou ON ou.org_unit_id = s.org_unit_id
       WHERE (s.seat_id = ${id}::uuid OR s.app_seat_id = ${id}::uuid) AND s.seat_kind = 'office' LIMIT 1`) as unknown as { seat_id: string; app_seat_id: string | null; title: string; state: string; grace_days: number; conferred_role_key: string | null; body_id: string; org_unit_id: string; app_unit_id: string }[]
    const r = rows[0]
    if (!r) return NOT_FOUND
    return { scope: { unit: r.app_unit_id }, row: { seatId: r.seat_id, appSeatId: r.app_seat_id, appUnitId: r.app_unit_id, orgUnitId: r.org_unit_id, bodyId: r.body_id, title: r.title, state: r.state, graceDays: Number(r.grace_days), conferredRoleKey: r.conferred_role_key } }
  })
}

export interface GrantRow {
  grantId: string
  bodyId: string
  personId: string
  kind: 'role' | 'capability'
  key: string
  appUnitId: string | null
  state: string
  source: string
}

/** A grant by id: a grant restricted to a committee belongs to it, any other grant is customer-level (only a customer-wide manager reaches it). */
export async function locateGrant(id: unknown): Promise<Located<GrantRow>> {
  if (!isUuid(id)) return NOT_FOUND
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT g.grant_id::text, g.body_id::text AS body_id, g.subject_person_id::text AS person_id, g.grant_kind, coalesce(g.role_key, g.capability_key) AS key, g.state, g.source,
             g.resource_kind, g.resource_id::text AS resource_id, coalesce(ou.app_unit_id, ou.org_unit_id)::text AS app_unit_id
        FROM idt.authz_grant g LEFT JOIN idt.org_unit ou ON g.resource_kind = 'org_unit' AND ou.org_unit_id = g.resource_id
       WHERE g.grant_id = ${id}::uuid`) as unknown as { grant_id: string; body_id: string; person_id: string; grant_kind: 'role' | 'capability'; key: string; state: string; source: string; resource_kind: string | null; resource_id: string | null; app_unit_id: string | null }[]
    const r = rows[0]
    if (!r) return NOT_FOUND
    // a grant that names a resource that is no committee (a meeting) is not one a committee admin reaches: it is judged as a customer-level grant
    const unit = r.resource_kind === 'org_unit' ? r.app_unit_id : null
    return { scope: unitOrCustomer(unit), row: { grantId: r.grant_id, bodyId: r.body_id, personId: r.person_id, kind: r.grant_kind, key: r.key, appUnitId: unit, state: r.state, source: r.source } }
  })
}

export interface MembershipRow {
  membershipId: string
  appUnitId: string | null
  personId: string
  voting: boolean
  participationKind: string
}

export async function locateMembership(id: unknown): Promise<Located<MembershipRow>> {
  if (!isUuid(id)) return NOT_FOUND
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT m.membership_id::text, m.person_id::text AS person_id, m.voting, m.participation_kind, coalesce(ou.app_unit_id, ou.org_unit_id)::text AS app_unit_id
        FROM idt.membership m LEFT JOIN idt.org_unit ou ON ou.org_unit_id = m.org_unit_id WHERE m.membership_id = ${id}::uuid`) as unknown as { membership_id: string; person_id: string; voting: boolean; participation_kind: string; app_unit_id: string | null }[]
    const r = rows[0]
    if (!r) return NOT_FOUND
    return { scope: unitOrCustomer(r.app_unit_id), row: { membershipId: r.membership_id, appUnitId: r.app_unit_id, personId: r.person_id, voting: r.voting, participationKind: r.participation_kind } }
  })
}

export interface TenureRow {
  tenureId: string
  appUnitId: string
  personId: string
}

export async function locateTenure(id: unknown): Promise<Located<TenureRow>> {
  if (!isUuid(id)) return NOT_FOUND
  return rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT t.tenure_id::text, t.person_id::text AS person_id, coalesce(ou.app_unit_id, ou.org_unit_id)::text AS app_unit_id
        FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id JOIN idt.org_unit ou ON ou.org_unit_id = s.org_unit_id WHERE t.tenure_id = ${id}::uuid`) as unknown as { tenure_id: string; person_id: string; app_unit_id: string }[]
    const r = rows[0]
    if (!r) return NOT_FOUND
    return { scope: { unit: r.app_unit_id }, row: { tenureId: r.tenure_id, appUnitId: r.app_unit_id, personId: r.person_id } }
  })
}

/** A unit id named by the request itself (a body field or a query): the committee must exist, else denied like any unknown id. */
export async function locateUnit(id: unknown): Promise<Located<UnitRef>> {
  if (!isUuid(id)) return NOT_FOUND
  const u = await unitRef(id)
  return u === null ? NOT_FOUND : { scope: { unit: u.appUnitId }, row: u }
}

export { unitIdFor }

// ---- who may act there ------------------------------------------------------------------------------------------------------

export interface Denied {
  code: 'forbidden' | 'unit_scope'
  /** the scope an audit entry of this refusal names: the committee, or the administration body */
  scopeId: string
}

export async function scopeIdOf(scope: Scope | null): Promise<string> {
  return scope !== null && scope !== 'customer' ? scope.unit : customerScopeId()
}

/**
 * The right, asked WITHOUT an old gate (these routes have none: a committee admin has no realm role), for the scope the id resolved to. Null =
 * allowed. A denial is `unit_scope` when the caller holds the right in some committee or customer-wide (the reach is the problem) and `forbidden`
 * when they hold it nowhere; an unresolved id (`scope: null`) is answered the same way, so "not there" and "not yours" read alike.
 */
export async function authorise(event: RightEvent, user: RightCheckUser, right: RightKey, scope: Scope | null, site: string): Promise<Denied | null> {
  if (scope !== null && (await checkRight(event, user, { right, scope, site, module: 'kernel' }))) return null
  const code = (await can(user, right, 'any-unit')) ? 'unit_scope' : 'forbidden'
  return { code, scopeId: await scopeIdOf(scope) }
}

/** All of these rights for this scope: the first denial, or null. */
export async function authoriseAll(event: RightEvent, user: RightCheckUser, rights: readonly RightKey[], scope: Scope | null, site: string): Promise<Denied | null> {
  for (const r of rights) {
    const d = await authorise(event, user, r, scope, site)
    if (d !== null) return d
  }
  return null
}

/** Any of these rights for this scope (a read that serves several editors): null when one holds, else the denial of the first. */
export async function authoriseAny(event: RightEvent, user: RightCheckUser, rights: readonly RightKey[], scope: Scope | null, site: string): Promise<Denied | null> {
  let first: Denied | null = null
  for (const r of rights) {
    const d = await authorise(event, user, r, scope, site)
    if (d === null) return null
    first ??= d
  }
  return first
}

// ---- reach: the committees a caller may act in, from their LIVE grants --------------------------------------------------------

export interface Reach {
  customerWide: boolean
  /** app ids of the committees in which a live grant restricted to that committee carries the right */
  units: string[]
}

const live = (g: GrantFact, now: number): boolean => {
  if (g.state !== 'active' && g.state !== 'scheduled') return false
  if (!(g.validFrom.getTime() <= now)) return false
  return g.validUntil === null || g.validUntil.getTime() > now
}

/** Customer-wide: the evaluator says so at scope 'customer'. Units: only grants restricted to a committee (an office or a committee admin), never a membership or a body-wide grant. */
export function reachOf(facts: Facts, right: RightKey): Reach {
  if (!facts.accountActive) return { customerWide: false, units: [] }
  const now = facts.now.getTime()
  const units = new Set<string>()
  for (const g of facts.grants) {
    if (!live(g, now) || g.resourceId === null || !facts.unitBody.has(g.resourceId)) continue
    if (g.kind === 'capability') {
      if (g.capabilityKey === right) units.add(g.resourceId)
      continue
    }
    const role = facts.roles.get(g.roleKey)
    if (role && role.state === 'active' && role.capabilityKeys.includes(right)) units.add(g.resourceId)
  }
  return { customerWide: evaluate(facts, right, 'customer'), units: [...units] }
}

export async function reachFor(user: { id: string }, right: RightKey): Promise<Reach> {
  return reachOf(await loadFacts(user), right)
}
