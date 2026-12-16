// services/kernel-api/src/authz/pdp.ts — the ONE policy decision point
// (TASK-081, TRD-429, PRD-IDN-007). decide() is the only place a request is
// turned into allow/deny; nothing else in the kernel API compares a role.
//
//  - tenant: the customer's RLS context is set first (inCustomerTx); a grant
//    issued in tenant A is invisible in tenant B (TRD-084).
//  - validity: valid_from <= now() < valid_until, read from the database clock
//    at decision time; a state='active' row whose window has passed denies
//    before the sweep runs.
//  - module: a module capability decides allow only while its module is
//    enabled FOR THIS CUSTOMER, read per request from the registry (Q9: no
//    cache; M-OFF-1/2). A positive deny with reason module_not_enabled.
//  - roles expand to the database's active role rows; a retired role counts nothing.
//
// Since 1.2.0 (usermgmt U4) there are two forms of one question, and one rule for each:
//  - BODY FORM (decide, decideInTx; the module callers' route, the grant service, the write authorizer, the unit proof of
//    src/authz/orgunit): asked in one body, optionally about one resource. Only grants of that body count (TRD-429, the
//    body isolation matrix of TASK-115); a grant restricted to a resource matches that resource only, a standing grant of the
//    body matches every resource; a customer-level role counts in the administration body only. The level of the right is not
//    consulted: this is the isolation form and it stays strict.
//  - SCOPE FORM (decideScoped, decideScopedInTx): asked for one committee or for the customer, the question of can() in the app.
//    It is the one rule of @gremion/rights' evaluate(), read from the database; test/authz/pdp-parity.int.test.ts replays the
//    shared fixtures of packages/rights through both and requires the same answer for every check, with no exception.
//      LEVEL (the right's level in the catalogue). c: only a customer-level role held in the administration body with no
//      resource. u: a grant in the committee's body that is unrestricted or restricted to that committee, or that
//      customer-wide role (it reaches every committee). a: any live grant anywhere that carries the right. A customer-level
//      role restricted to one resource is not customer-wide: it is judged like a body-level grant. A customer-level role held
//      outside the administration body counts nothing.
//  - BOTH FORMS answer the same two facts the same way. STATUTE-BOUND rights (gov.vote.cast, gov.quorum.count: a live voting
//    membership; gov.office.hold, gov.portfolio.hold: a live tenure; live = idt.is_live(...), so "end now" is dead at once) are
//    answered from those roster rows by key, never from a grant or a role bundle, and only for one committee that belongs to the
//    asked body (a body form with no committee, with a resource that is not a committee, or about the customer: false). FLOOR rights (the catalogue's public pages and
//    calendar view) are held by every known person, an inactive account included; any other right of a person whose account is
//    not active is denied (reason subject_unknown, as before).
import { capabilityDef } from './catalogue.ts'
import { inCustomerTx, assertUuid, type Sql } from './tx.ts'
import { FLOOR_RIGHTS } from '@gremion/rights'

export type Subject = { sub: string } | { personId: string }

export interface DecideInput {
  customerId: string
  subject: Subject
  bodyId: string
  capability: string
  resource?: { kind: string; id: string }
}

/** The scope form of a question: a committee (its body is read from the database) or the customer as a whole. */
export type DecideScope = { unit: string } | 'customer'

export interface DecideScopedInput {
  customerId: string
  subject: Subject
  capability: string
  scope: DecideScope
}

export type DenyReason =
  | 'capability_unknown'
  | 'module_not_enabled'
  | 'capability_unavailable'
  | 'subject_unknown'
  | 'body_unknown'
  | 'no_grant'

export interface Decision {
  allow: boolean
  reason: 'granted' | DenyReason
  grantIds: string[]
}

/** The live per-request registry read (plt.module_enablement.state = 'enabled'). */
export type EnabledModules = (customerId: string) => Promise<ReadonlySet<string>>

const deny = (reason: DenyReason): Decision => ({ allow: false, reason, grantIds: [] })
const FLOOR: ReadonlySet<string> = new Set(FLOOR_RIGHTS)
// the roster fact each statute-bound right is answered from
const VOTING_FACT: ReadonlySet<string> = new Set(['gov.vote.cast', 'gov.quorum.count'])
const OFFICE_FACT: ReadonlySet<string> = new Set(['gov.office.hold', 'gov.portfolio.hold'])

/** Where a question is asked: matchBody = the body a level-u grant must sit in (null = none), res = the resource such a grant may be restricted to. */
interface Place {
  kind: 'unit' | 'body' | 'customer'
  matchBody: string | null
  res: { kind: string; id: string } | null
  /** the unit of a unit scope, for the roster facts */
  unitId: string | null
}

export async function decide(sql: Sql, enabledModules: EnabledModules, input: DecideInput): Promise<Decision> {
  assertUuid(input.bodyId, 'bodyId')
  return decideChecked(enabledModules, input, (fn) => inCustomerTx(sql, input.customerId, fn), { kind: 'body', bodyId: input.bodyId, res: input.resource ?? null })
}

/** The same decision inside a transaction the caller already opened with the customer context set. */
export async function decideInTx(tx: Sql, enabledModules: EnabledModules, input: DecideInput): Promise<Decision> {
  assertUuid(input.bodyId, 'bodyId')
  return decideChecked(enabledModules, input, (fn) => fn(tx), { kind: 'body', bodyId: input.bodyId, res: input.resource ?? null })
}

/** The scope form: may this person exercise the right in one committee, or customer-wide? */
export async function decideScoped(sql: Sql, enabledModules: EnabledModules, input: DecideScopedInput): Promise<Decision> {
  const asked = scopedAsk(input)
  return decideChecked(enabledModules, asked.input, (fn) => inCustomerTx(sql, input.customerId, fn), asked.where)
}

export async function decideScopedInTx(tx: Sql, enabledModules: EnabledModules, input: DecideScopedInput): Promise<Decision> {
  const asked = scopedAsk(input)
  return decideChecked(enabledModules, asked.input, (fn) => fn(tx), asked.where)
}

type Where = { kind: 'body'; bodyId: string; res: { kind: string; id: string } | null } | { kind: 'unit'; unitId: string } | { kind: 'customer' }

function scopedAsk(input: DecideScopedInput): { input: DecideInput; where: Where } {
  assertUuid(input.customerId, 'customerId')
  if (input.scope !== 'customer') assertUuid(input.scope.unit, 'unit')
  // the body is filled in from the database once the unit is read; the placeholder is never used
  const where: Where = input.scope === 'customer' ? { kind: 'customer' } : { kind: 'unit', unitId: input.scope.unit }
  return { input: { customerId: input.customerId, subject: input.subject, bodyId: '', capability: input.capability }, where }
}

async function decideChecked(enabledModules: EnabledModules, input: DecideInput, run: <T>(fn: (tx: Sql) => Promise<T>) => Promise<T>, where: Where): Promise<Decision> {
  const def = capabilityDef(input.capability)
  if (!def) return deny('capability_unknown')
  if (def.moduleKey !== null) {
    const enabled = await enabledModules(input.customerId)
    if (!enabled.has(def.moduleKey)) return deny('module_not_enabled')
  }
  return run(async (tx) => {
    const subjectRows =
      'sub' in input.subject
        ? await tx<{ person_id: string; account_state: string }[]>`SELECT person_id::text, account_state FROM idt.person WHERE idp_subject = ${input.subject.sub}`
        : await tx<{ person_id: string; account_state: string }[]>`SELECT person_id::text, account_state FROM idt.person WHERE person_id = ${input.subject.personId}::uuid`
    const person = subjectRows[0]
    if (!person) return deny('subject_unknown')
    // where the question is asked
    let place: Place
    if (where.kind === 'customer') place = { kind: 'customer', matchBody: null, res: null, unitId: null }
    else if (where.kind === 'unit') {
      const u = await tx<{ body_id: string }[]>`SELECT body_id::text FROM idt.org_unit WHERE org_unit_id = ${where.unitId}::uuid`
      if (!u[0]) return deny('body_unknown')
      place = { kind: 'unit', matchBody: u[0].body_id, res: { kind: 'org_unit', id: where.unitId }, unitId: where.unitId }
    } else {
      const bodyRows = await tx<{ kind_key: string }[]>`SELECT kind_key FROM idt.body WHERE body_id = ${where.bodyId}::uuid`
      if (!bodyRows[0]) return deny('body_unknown')
      // a question about a unit of that body is a unit scope (the grant that names the unit matches, a standing grant of the body matches)
      place = where.res?.kind === 'org_unit'
        ? { kind: 'unit', matchBody: where.bodyId, res: where.res, unitId: where.res.id }
        : { kind: 'body', matchBody: where.bodyId, res: where.res, unitId: null }
    }
    const cap = await tx<{ state: string }[]>`SELECT state FROM idt.capability WHERE capability_key = ${input.capability}`
    // a capability the catalogue never wrote (module absent from the build, M-OFF-3) is unavailable. The row's own
    // 'module_disabled' marker is the sweep's bookkeeping, not a gate: the live registry read above is the only module gate
    // (C6, no cache), so a re-enabled module decides on its very next request instead of waiting for the next sweep.
    if (!cap[0]) return deny('capability_unavailable')
    if (FLOOR.has(input.capability)) return { allow: true, reason: 'granted', grantIds: [] }
    if (person.account_state !== 'active') return deny('subject_unknown')
    if (def.statuteBound) return (await rosterFact(tx, person.person_id, input.capability, place)) ? { allow: true, reason: 'granted', grantIds: [] } : deny('no_grant')
    const grants = where.kind === 'body' ? await bodyFormGrants(tx, person.person_id, input.capability, place) : await scopeFormGrants(tx, person.person_id, input.capability, def.level, place)
    if (grants.length === 0) return deny('no_grant')
    return { allow: true, reason: 'granted', grantIds: grants.map((g) => g.grant_id) }
  })
}

interface GrantId {
  grant_id: string
}

/** The body form: the grants of the asked body (TRD-429); a customer-level role counts in the administration body only. */
async function bodyFormGrants(tx: Sql, personId: string, capability: string, place: Place): Promise<GrantId[]> {
  return tx<GrantId[]>`
    SELECT g.grant_id::text
      FROM idt.authz_grant g
      LEFT JOIN idt.role r ON r.role_key = g.role_key AND r.state = 'active'
      JOIN idt.body b ON b.body_id = ${place.matchBody}::uuid
     WHERE g.subject_person_id = ${personId}::uuid
       AND g.body_id = ${place.matchBody}::uuid
       AND g.state IN ('active', 'scheduled')
       AND g.valid_from <= now()
       AND (g.valid_until IS NULL OR g.valid_until > now())
       AND (g.resource_id IS NULL OR (g.resource_kind = ${place.res?.kind ?? null}::text AND g.resource_id = ${place.res?.id ?? null}::uuid))
       AND (
             (g.grant_kind = 'capability' AND g.capability_key = ${capability})
          OR (g.grant_kind = 'role' AND r.role_key IS NOT NULL AND ${capability}::text = ANY (r.capability_keys)
              AND (r.scope_level = 'body' OR b.kind_key = 'verwaltung'))
       )
     ORDER BY g.grant_id`
}

/** The scope form: the rule of evaluate() in @gremion/rights (see the header). place.matchBody is the committee's body, null for the customer. */
async function scopeFormGrants(tx: Sql, personId: string, capability: string, level: 'c' | 'u' | 'a', place: Place): Promise<GrantId[]> {
  return tx<GrantId[]>`
    SELECT g.grant_id::text
      FROM idt.authz_grant g
      JOIN idt.body gb ON gb.body_id = g.body_id
      LEFT JOIN idt.role r ON r.role_key = g.role_key AND r.state = 'active'
     WHERE g.subject_person_id = ${personId}::uuid
       AND g.state IN ('active', 'scheduled')
       AND g.valid_from <= now()
       AND (g.valid_until IS NULL OR g.valid_until > now())
       AND (
             (g.grant_kind = 'capability' AND g.capability_key = ${capability})
          OR (g.grant_kind = 'role' AND r.role_key IS NOT NULL AND ${capability}::text = ANY (r.capability_keys))
       )
       AND (
             (r.scope_level = 'customer' AND gb.kind_key = 'verwaltung' AND g.resource_id IS NULL)
          OR (
               (r.role_key IS NULL OR r.scope_level = 'body' OR gb.kind_key = 'verwaltung')
               AND CASE ${level}::text
                     WHEN 'a' THEN true
                     WHEN 'c' THEN false
                     ELSE ${place.matchBody}::uuid IS NOT NULL AND g.body_id = ${place.matchBody}::uuid
                          AND (g.resource_id IS NULL OR g.resource_id = ${place.res?.id ?? null}::uuid)
                   END
             )
       )
     ORDER BY g.grant_id`
}

/**
 * A statute-bound right is a fact of the roster: a live voting membership (vote, quorum) or a live tenure (office, portfolio), in ONE
 * committee. A committee is named by a unit scope or by a body-form question with an org_unit resource; the committee must belong to the
 * body the question asks about (place.matchBody). With no committee named (a body question without a resource or about another kind of
 * resource, or the customer as a whole) nothing answers: a body holds a root committee and its sub-committees, so "a voting member of
 * some committee of the body" is no statement about the body, a meeting or another committee.
 */
async function rosterFact(tx: Sql, personId: string, capability: string, place: Place): Promise<boolean> {
  if (place.kind !== 'unit' || place.unitId === null || place.matchBody === null) return false
  if (VOTING_FACT.has(capability)) {
    const r = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM idt.membership m
       WHERE m.person_id = ${personId}::uuid AND m.voting AND idt.is_live(m.valid_from, m.valid_until, m.ended_at)
         AND m.org_unit_id = ${place.unitId}::uuid AND m.body_id = ${place.matchBody}::uuid`
    return (r[0]?.n ?? 0) > 0
  }
  if (OFFICE_FACT.has(capability)) {
    const r = await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id
       WHERE t.person_id = ${personId}::uuid AND idt.is_live(t.starts_on, t.ended_on, t.ended_at)
         AND s.org_unit_id = ${place.unitId}::uuid AND t.body_id = ${place.matchBody}::uuid`
    return (r[0]?.n ?? 0) > 0
  }
  return false
}

/**
 * Operator decision 2026-10-22: a CUSTOMER-level role (scope_level 'customer': council_admin, it_admin) held
 * live in one of this customer's verwaltung bodies is authority to administer grants (idt.grant.manage) in
 * ANY body of the same customer. The customer boundary is the RLS context of `tx`; a body-level role never
 * counts here (not even one held in the verwaltung), and a customer-level role held in a non-verwaltung body
 * does not count either. A grant that names a resource (a role held for one unit or meeting) is not customer-wide
 * authority either: it reaches that resource and nothing else. Returns the role keys the person holds that carry
 * the authority (empty = none).
 */
export async function customerWideGrantRoles(tx: Sql, personId: string): Promise<string[]> {
  assertUuid(personId, 'personId')
  const rows = await tx<{ role_key: string }[]>`
    SELECT DISTINCT g.role_key
      FROM idt.authz_grant g
      JOIN idt.role r ON r.role_key = g.role_key AND r.state = 'active'
      JOIN idt.body b ON b.body_id = g.body_id
     WHERE g.subject_person_id = ${personId}::uuid
       AND g.grant_kind = 'role'
       AND g.resource_id IS NULL
       AND r.scope_level = 'customer'
       AND b.kind_key = 'verwaltung'
       AND 'idt.grant.manage' = ANY (r.capability_keys)
       AND g.state IN ('active', 'scheduled')
       AND g.valid_from <= now()
       AND (g.valid_until IS NULL OR g.valid_until > now())
     ORDER BY g.role_key`
  return rows.map((r) => r.role_key)
}
