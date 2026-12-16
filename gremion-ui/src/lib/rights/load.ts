// loadFacts: everything the evaluator needs to answer "does this person hold this right here", read in ONE
// transaction of the kernel model (user management, U5; design 7.2). The app reads `idt.*` directly (the asserted reader grant
// of U3) and never writes it.
//
// ONE VOCABULARY. A committee is `org_units.id` in the app (Scope.unit) and `idt.org_unit.org_unit_id` in the kernel; the
// two are tied by `idt.org_unit.app_unit_id` (the backfilled committees keep their v4 id there, committees created after the
// cutover use one id for both). Every unit id that leaves this module is therefore the APP id: `coalesce(app_unit_id,
// org_unit_id)`, for the unit map, the grants' resource, the voting units and the office units alike. A grant whose resource
// is not a committee (a meeting) keeps its own id: non-null and equal to no committee, so it never turns into a body-wide
// grant.
//
// ONE CLOCK. `Facts.now` is the database clock of the same read (the kernel decision point decides by now() too), and the
// liveness of memberships and tenures is idt.is_live, the one predicate of the roster, so "ended, therefore false on the very
// next call" does not depend on the clock of the app's host.
//
// NO CACHE beyond the request: the facts are memoised in the request store (request-store.ts) and nowhere else.
import { ADMINISTRATION_BODY_KIND, type Facts, type GrantFact, type RoleFact } from '@gremion/rights'
import { kernelRead } from '$lib/server/roster/kernel-read'
import type { PgTransaction } from '$lib/server/db/tx'
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import { catalogueIdOfManifest, moduleStateForCurrentTenant } from '$lib/server/module-gate'
import { disabledModulesOf, floorFacts } from './facts'
import { getRequestStore } from './request-store'

/** Test seams. Product code passes none. */
export interface LoadDeps {
  /** The catalogue module keys served to this customer; null = the module state could not be read. */
  servedModules?: () => Promise<ReadonlySet<string> | null>
  /** How the roster is read (default: kernelRead, one read-only transaction with the customer id set). */
  read?: <T>(fn: (tx: PgTransaction) => Promise<T>) => Promise<T>
}

/** The catalogue module keys served to the current tenant, by the same rule the route gate applies. */
async function servedCatalogueModules(): Promise<ReadonlySet<string> | null> {
  const memo: object = getRequestStore() ?? {}
  const served = new Set<string>()
  for (const m of MODULE_MANIFESTS) {
    if (!m.toggleable) continue
    const catalogueId = catalogueIdOfManifest(m.id)
    if (catalogueId === null) continue
    const state = await moduleStateForCurrentTenant(m.id, memo)
    if (state.served) served.add(catalogueId)
    else if (state.reason === 'unavailable') return null
  }
  return served
}

interface GrantRow {
  body_id: string
  grant_kind: 'role' | 'capability'
  role_key: string | null
  capability_key: string | null
  resource_kind: string | null
  resource_id: string | null
  app_unit_id: string | null
  valid_from: Date
  valid_until: Date | null
  state: string
}

function grantFact(r: GrantRow): GrantFact {
  // the resource, in the app's vocabulary; a resource that is not a committee keeps its own id (never null: null is body-wide)
  const resourceId = r.resource_id === null ? null : r.resource_kind === 'org_unit' ? (r.app_unit_id ?? r.resource_id) : r.resource_id
  const base = { bodyId: r.body_id, resourceId, validFrom: r.valid_from, validUntil: r.valid_until, state: r.state }
  return r.grant_kind === 'role' ? { ...base, kind: 'role', roleKey: r.role_key as string } : { ...base, kind: 'capability', capabilityKey: r.capability_key as string }
}

/**
 * The facts of the person whose Keycloak id is `user.id`. Memoised for the request when a request store is open and no
 * transaction is passed. Throws when the kernel model cannot be read: a failed read is never turned into "holds nothing"
 * facts here, the caller denies and reports it.
 */
export async function loadFacts(user: { id: string }, tx?: PgTransaction, deps: LoadDeps = {}): Promise<Facts> {
  const store = tx === undefined && deps.read === undefined ? getRequestStore() : undefined
  const hit = store?.memo.get(user.id)
  if (hit !== undefined) return hit
  const pending = readFacts(user, tx, deps)
  store?.memo.set(user.id, pending)
  try {
    return await pending
  } catch (err) {
    // a failed read is not an answer: the next call of this request asks again
    if (store?.memo.get(user.id) === pending) store.memo.delete(user.id)
    throw err
  }
}

async function readFacts(user: { id: string }, tx: PgTransaction | undefined, deps: LoadDeps): Promise<Facts> {
  if (typeof user.id !== 'string' || user.id === '') throw new RangeError('loadFacts needs a user id')
  const [served, roster] = await Promise.all([
    (deps.servedModules ?? servedCatalogueModules)(),
    tx !== undefined ? readRoster(user.id, tx) : (deps.read ?? kernelRead)((t) => readRoster(user.id, t)),
  ])
  const disabled = disabledModulesOf(served)
  if (roster.kind === 'floor') return floorFacts(roster.now, disabled)
  return { ...roster.facts, disabledModules: disabled }
}

/**
 * The customer's administration body (the oldest active one), or null before the roster has one. The customer-wide roles are held
 * in it; the evaluator and the rights-mode audit entry name it.
 */
export async function readAdministrationBodyId(tx: PgTransaction): Promise<string | null> {
  const rows = (await tx`
    SELECT body_id::text AS body_id FROM idt.body
     WHERE kind_key = ${ADMINISTRATION_BODY_KIND} AND state = 'active'
     ORDER BY created_at, body_id LIMIT 1`) as unknown as { body_id: string }[]
  return rows[0]?.body_id ?? null
}

type Roster = { kind: 'floor'; now: Date } | { kind: 'person'; facts: Facts }

async function readRoster(sub: string, tx: PgTransaction): Promise<Roster> {
  const [{ now }] = (await tx`SELECT now() AS now`) as unknown as { now: Date }[]
  const people = (await tx`SELECT person_id::text AS person_id, account_state FROM idt.person WHERE idp_subject = ${sub}`) as unknown as { person_id: string; account_state: string }[]
  const person = people[0]
  // no row (the roster is not moved yet, or the person is unknown) or an account that is not active: the floor only
  if (person === undefined || person.account_state !== 'active') return { kind: 'floor', now }
  const pid = person.person_id

  const grants = (await tx`
    SELECT g.body_id::text AS body_id, g.grant_kind, g.role_key, g.capability_key, g.resource_kind, g.resource_id::text AS resource_id,
           ou.app_unit_id::text AS app_unit_id, g.valid_from, g.valid_until, g.state
      FROM idt.authz_grant g
      LEFT JOIN idt.org_unit ou ON g.resource_kind = 'org_unit' AND ou.org_unit_id = g.resource_id
     WHERE g.subject_person_id = ${pid}::uuid AND g.state IN ('active', 'scheduled')`) as unknown as GrantRow[]
  const roleRows = (await tx`SELECT role_key, capability_keys, scope_level, state FROM idt.role`) as unknown as { role_key: string; capability_keys: string[]; scope_level: string; state: string }[]
  const units = (await tx`SELECT coalesce(app_unit_id, org_unit_id)::text AS unit_id, body_id::text AS body_id FROM idt.org_unit`) as unknown as { unit_id: string; body_id: string }[]
  const administrationBodyId = await readAdministrationBodyId(tx)
  const voting = (await tx`
    SELECT DISTINCT coalesce(ou.app_unit_id, m.org_unit_id)::text AS unit_id
      FROM idt.membership m JOIN idt.org_unit ou ON ou.org_unit_id = m.org_unit_id
     WHERE m.person_id = ${pid}::uuid AND m.voting AND idt.is_live(m.valid_from, m.valid_until, m.ended_at)`) as unknown as { unit_id: string }[]
  const offices = (await tx`
    SELECT DISTINCT coalesce(ou.app_unit_id, s.org_unit_id)::text AS unit_id
      FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id JOIN idt.org_unit ou ON ou.org_unit_id = s.org_unit_id
     WHERE t.person_id = ${pid}::uuid AND idt.is_live(t.starts_on, t.ended_on, t.ended_at)`) as unknown as { unit_id: string }[]

  const roles = new Map<string, RoleFact>(
    roleRows.map((r) => [r.role_key, { capabilityKeys: r.capability_keys, scopeLevel: r.scope_level === 'customer' ? 'customer' : 'body', state: r.state === 'active' ? 'active' : 'retired' }]),
  )
  return {
    kind: 'person',
    facts: {
      grants: grants.map(grantFact),
      unitBody: new Map(units.map((u) => [u.unit_id, u.body_id])),
      verwaltungBodyId: administrationBodyId,
      roles,
      now,
      disabledModules: new Set(),
      votingUnits: new Set(voting.map((v) => v.unit_id)),
      officeUnits: new Set(offices.map((o) => o.unit_id)),
      accountActive: true,
    },
  }
}
