// services/kernel-api/src/authz/write-authorizer.ts -- the PDP-backed WriteAuthorizer
// (TASK-081 G3; the seam is TASK-080-a's src/bodies/authz.ts, Q4).
//
// A person's write through the identity domain service is allowed only when
// decide() says so: the capability the operation needs, held by that person through a live grant of THIS
// customer, asked the way the app's can() asks (the SCOPE form of the decision point, src/authz/pdp.ts, which
// is the evaluator of @gremion/rights read from the database):
//   * a write about a committee (`orgUnitId`) asks of THAT committee: a grant of the committee's body that is
//     unrestricted or restricted to it, or a customer-wide administrator role, counts; nothing else does;
//   * a customer-level write (person.*, a top-level body) asks of the customer: only a customer-level role held
//     in the administration body counts, a bare capability grant there does not;
//   * a write about a body with no committee (a wahlperiode, a seat of the body, the body itself) is the strict body
//     form (TRD-429, held by the body isolation matrix): grants of exactly that body count, a customer-wide role counts in
//     the administration body only. The one exception is the first committee of a body (orgunit.create with no parent),
//     which a customer-wide administrator may also create.
// Default deny stays in force everywhere decide() does not say yes:
//   * an operation without a row in WRITE_CAPABILITY is refused (a new domain operation is closed until it is named here);
//   * an actor that is not a person is refused (the operator surfaces use operatorAuthorizer; the PDP never speaks for them);
//   * a committee that does not belong to the named body, an unknown committee and a malformed id are a refusal, not a crash.
// The decision reads the module registry live per request (decide's own rule), the grant table through the customer's
// RLS context, on the write's own transaction (WriteRequest.sql).
import type { WriteAuthorizer, WriteRequest } from '../bodies/authz.ts'
import { decideInTx, decideScopedInTx, type EnabledModules } from './pdp.ts'
import { holdsCapabilityAnywhere } from './shared.ts'
import { assertUuid, AuthzInputError, type Sql } from './tx.ts'

/** Domain operation (the strings core.allow() is called with) -> the kernel capability it needs. */
const WRITE_CAPABILITY: ReadonlyMap<string, string> = new Map([
  ['body.create', 'idt.structure.manage'],
  ['body.update', 'idt.structure.manage'],
  ['body.archive', 'idt.structure.manage'],
  ['orgunit.create', 'idt.structure.manage'],
  ['orgunit.update', 'idt.structure.manage'],
  ['orgunit.archive', 'idt.structure.manage'],
  ['seat.create', 'idt.structure.manage'],
  ['seat.update', 'idt.structure.manage'],
  ['seat.bundle', 'idt.role.manage'],
  ['seat.retire', 'idt.structure.manage'],
  ['orgunit.member_role', 'idt.role.manage'],
  ['wahlperiode.create', 'idt.structure.manage'],
  ['wahlperiode.close', 'idt.structure.manage'],
  ['membership.start', 'idt.membership.manage'],
  ['membership.correct', 'idt.membership.manage'],
  ['membership.end', 'idt.membership.manage'],
  ['tenure.start', 'idt.membership.manage'],
  ['tenure.correct', 'idt.membership.manage'],
  ['tenure.end', 'idt.membership.manage'],
  ['person.invite', 'idt.person.manage'],
  ['person.activate', 'idt.person.manage'],
  ['person.disable', 'idt.person.manage'],
  ['person.enable', 'idt.person.manage'],
  ['person.ensure', 'idt.person.manage'],
  ['person.ensure_in_unit', 'idt.invite.send'],
])

/** The operations the PDP can authorize (for the test that keeps this table and the domain service in step). */
export const AUTHORIZED_WRITE_OPERATIONS: readonly string[] = Object.freeze([...WRITE_CAPABILITY.keys()])

/** The body a committee belongs to (null: no such committee in this customer). */
async function bodyOfUnit(tx: Sql, orgUnitId: string): Promise<string | null> {
  const rows = await tx<{ body_id: string }[]>`SELECT body_id::text FROM idt.org_unit WHERE org_unit_id = ${orgUnitId}::uuid`
  return rows[0]?.body_id ?? null
}

export function pdpWriteAuthorizer(enabledModules: EnabledModules): WriteAuthorizer {
  // runs on the write's own transaction (the customer's RLS context is already set), so the decision is taken in the
  // same snapshot as the write it guards and holds no second connection of the pool
  const decided = async (req: WriteRequest, capability: string): Promise<boolean> => {
    const subject = { personId: (req.actor as { id: string }).id }
    // every identifier is checked before the first read
    if (req.bodyId !== null) assertUuid(req.bodyId, 'bodyId')
    if (req.orgUnitId) {
      assertUuid(req.orgUnitId, 'orgUnitId')
      const body = await bodyOfUnit(req.sql, req.orgUnitId)
      if (body === null || (req.bodyId !== null && body !== req.bodyId)) return false
      return (await decideScopedInTx(req.sql, enabledModules, { customerId: req.customerId, subject, capability, scope: { unit: req.orgUnitId } })).allow
    }
    if (req.bodyId === null) return (await decideScopedInTx(req.sql, enabledModules, { customerId: req.customerId, subject, capability, scope: 'customer' })).allow
    // the first committee of a body is created right after the body, by the customer-wide administrator who created it (who holds no grant of
    // that new body): the one body question a customer-wide administrator may also answer
    if (req.operation === 'orgunit.create' && (await decideScopedInTx(req.sql, enabledModules, { customerId: req.customerId, subject, capability, scope: 'customer' })).allow) return true
    // any other question about a body with no committee stays the strict body form (TRD-429, the body isolation matrix): a customer-wide
    // role counts in the administration body only
    return (await decideInTx(req.sql, enabledModules, { customerId: req.customerId, subject, bodyId: req.bodyId, capability })).allow
  }
  return {
    async authorize(req: WriteRequest): Promise<boolean> {
      if (req.actor.kind !== 'person') return false
      const capability = WRITE_CAPABILITY.get(req.operation)
      if (capability === undefined) return false
      try {
        return await decided(req, capability)
      } catch (err) {
        // assertUuid's refusal of a malformed id is a deny; any other error (a driver fault, a TypeError from a bug) is not ours to swallow
        if (err instanceof AuthzInputError) return false
        throw err
      }
    },
    async refusal(req: WriteRequest): Promise<'unit_scope' | null> {
      if (req.actor.kind !== 'person') return null
      const capability = WRITE_CAPABILITY.get(req.operation)
      // only a committee question has a reach to name: the committee exists in the named body and the person holds the right somewhere else
      if (capability === undefined || !req.orgUnitId) return null
      try {
        assertUuid(req.orgUnitId, 'orgUnitId')
        const body = await bodyOfUnit(req.sql, req.orgUnitId)
        if (body === null || (req.bodyId !== null && body !== req.bodyId)) return null
      } catch (err) {
        if (err instanceof AuthzInputError) return null
        throw err
      }
      return (await holdsCapabilityAnywhere(req.sql, req.actor.id, capability)) ? 'unit_scope' : null
    },
  }
}
