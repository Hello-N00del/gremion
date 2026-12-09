// services/kernel-api/src/bodies/scope/person-scope.ts -- the scope API's library layer (TASK-115):
// which bodies, and which organisational units, a person holds a live grant in. It is the data behind
// a body switcher; it decides nothing (decide() in src/authz/pdp.ts stays the only place a request is
// allowed) and it compares no role.
//
//  - tenant: the customer's RLS context is the first statement of the transaction (the PDP's own
//    inCustomerTx), and every statement also carries the customer id as a predicate, so another
//    customer's rows are invisible twice over.
//  - live grant: the PDP's own predicate, verbatim: state active or scheduled, valid_from <= now(),
//    valid_until open or in the future, the clock being the database's. A role grant whose role is no
//    longer active confers nothing, and a customer-level role confers authority in the verwaltung only, both as
//    in the PDP. The subject must be an active person.
//  - archived bodies and archived units are listed like any other: the PDP does not look at their state either,
//    and archiving is the owning service's lifecycle, not a scope rule.
//  - exactly the bodies named by a live grant of the person: the body of the GRANT, never a body the
//    person merely shares a customer with.
//  - order: name, then id, so the list is stable.
import { assertUuid, inCustomerTx, type Sql } from '../../authz/tx.ts'
import type { Subject } from '../../authz/pdp.ts'

export interface ScopeBody {
  bodyId: string
  kindKey: string
  name: string
}

export interface ScopeOrgUnit {
  orgUnitId: string
  bodyId: string
  kindKey: string
  name: string
}

async function activePersonId(tx: Sql, customerId: string, subject: Subject): Promise<string | null> {
  const rows =
    'sub' in subject
      ? await tx<{ person_id: string }[]>`SELECT person_id::text FROM idt.person WHERE customer_id = ${customerId}::uuid AND idp_subject = ${subject.sub} AND account_state = 'active'`
      : await tx<{ person_id: string }[]>`SELECT person_id::text FROM idt.person WHERE customer_id = ${customerId}::uuid AND person_id = ${subject.personId}::uuid AND account_state = 'active'`
  return rows[0]?.person_id ?? null
}

function checkSubject(subject: Subject): void {
  if (!('sub' in subject)) assertUuid(subject.personId, 'personId')
}

/** The bodies in which the person holds at least one live grant, with kind and name, sorted by name then id. */
export async function bodiesOfPerson(sql: Sql, customerId: string, subject: Subject): Promise<ScopeBody[]> {
  assertUuid(customerId, 'customerId')
  checkSubject(subject)
  return inCustomerTx(sql, customerId, async (tx) => {
    const personId = await activePersonId(tx, customerId, subject)
    if (personId === null) return []
    const rows = await tx<{ body_id: string; kind_key: string; name: string }[]>`
      SELECT DISTINCT b.body_id, b.kind_key, b.name
        FROM idt.authz_grant g
        JOIN idt.body b ON b.body_id = g.body_id AND b.customer_id = ${customerId}::uuid
        LEFT JOIN idt.role r USING (role_key)
       WHERE g.customer_id = ${customerId}::uuid
         AND g.subject_person_id = ${personId}::uuid
         AND g.state IN ('active', 'scheduled')
         AND g.valid_from <= now()
         AND (g.valid_until IS NULL OR g.valid_until > now())
         AND (g.capability_key IS NOT NULL OR (r.state = 'active' AND (r.scope_level = 'body' OR b.kind_key = 'verwaltung')))
       ORDER BY b.name, b.body_id`
    return rows.map((r) => ({ bodyId: r.body_id, kindKey: r.kind_key, name: r.name }))
  })
}

/**
 * The organisational units the person's live grants name as resource kind org_unit (a unit-scoped grant),
 * sorted by name then id, optionally only those of one body. A unit counts only when it belongs to the
 * body of the grant that names it.
 */
export async function orgUnitsOfPerson(sql: Sql, customerId: string, subject: Subject, bodyId?: string): Promise<ScopeOrgUnit[]> {
  assertUuid(customerId, 'customerId')
  checkSubject(subject)
  if (bodyId !== undefined) assertUuid(bodyId, 'bodyId')
  return inCustomerTx(sql, customerId, async (tx) => {
    const personId = await activePersonId(tx, customerId, subject)
    if (personId === null) return []
    const rows = await tx<{ org_unit_id: string; body_id: string; kind_key: string; name: string }[]>`
      SELECT DISTINCT u.org_unit_id, u.body_id, u.kind_key, u.name
        FROM idt.authz_grant g
        JOIN idt.org_unit u ON u.org_unit_id = g.resource_id AND u.body_id = g.body_id AND u.customer_id = ${customerId}::uuid
        JOIN idt.body b ON b.body_id = g.body_id AND b.customer_id = ${customerId}::uuid
        LEFT JOIN idt.role r USING (role_key)
       WHERE g.customer_id = ${customerId}::uuid
         AND g.subject_person_id = ${personId}::uuid
         AND g.resource_kind = 'org_unit'
         AND (${bodyId ?? null}::uuid IS NULL OR g.body_id = ${bodyId ?? null}::uuid)
         AND g.state IN ('active', 'scheduled')
         AND g.valid_from <= now()
         AND (g.valid_until IS NULL OR g.valid_until > now())
         AND (g.capability_key IS NOT NULL OR (r.state = 'active' AND (r.scope_level = 'body' OR b.kind_key = 'verwaltung')))
       ORDER BY u.name, u.org_unit_id`
    return rows.map((r) => ({ orgUnitId: r.org_unit_id, bodyId: r.body_id, kindKey: r.kind_key, name: r.name }))
  })
}
