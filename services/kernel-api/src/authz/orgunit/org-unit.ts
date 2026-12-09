// services/kernel-api/src/authz/orgunit/org-unit.ts -- the shared organisational-unit check (TASK-115,
// TRD-068, TRD-088) that modules import instead of comparing a role themselves.
//
// It is built ON decide(): the only addition is a proof, taken first and in the same transaction, that
// the unit belongs to the stated body and customer. Without that proof a standing grant of body A
// (which names no resource) would match ANY resource, including a unit of body B; with it, a unit of
// another body or another customer, an unknown unit and a malformed id are all the same refusal
// ('org_unit_not_in_body'), so a caller cannot probe which ids exist elsewhere. After the proof the
// decision is decide()'s own, with resource {kind: 'org_unit', id}: a grant that names a unit matches
// that unit only, a standing grant of the body matches every unit of the body. A person whose only
// grant names one unit therefore reaches that unit and nothing else: no sibling unit, and (a decision
// without a resource never matches a unit-named grant) no body-level read or write.
//
// An archived unit still belongs to its body and is decided like any other: decide() does not look at the state of
// a body either, and archiving is the owning service's lifecycle, not a scope rule.
//
// Malformed customer / body ids throw AuthzInputError exactly as decide() does.
import { decideInTx, type DecideInput, type DenyReason, type EnabledModules, type Subject } from '../pdp.ts'
import { assertUuid, inCustomerTx, UUID, type Sql } from '../tx.ts'

export type OrgUnitDenyReason = DenyReason | 'org_unit_not_in_body'

export interface OrgUnitDecision {
  allow: boolean
  reason: 'granted' | OrgUnitDenyReason
  grantIds: string[]
}

export interface OrgUnitInput {
  customerId: string
  subject: Subject
  bodyId: string
  orgUnitId: string
  capability: string
}

/** assertSameUnit's refusal; `reason` is the decision's. */
export class OrgUnitAccessError extends Error {
  override name = 'OrgUnitAccessError'
  constructor(readonly reason: OrgUnitDenyReason) {
    super(`org unit access refused: ${reason}`)
  }
}

const notInBody = (): OrgUnitDecision => ({ allow: false, reason: 'org_unit_not_in_body', grantIds: [] })
const wellFormed = (orgUnitId: unknown): orgUnitId is string => typeof orgUnitId === 'string' && UUID.test(orgUnitId)

function checkIds(input: OrgUnitInput): void {
  assertUuid(input.customerId, 'customerId')
  assertUuid(input.bodyId, 'bodyId')
}

/** The decision inside a transaction the caller opened with the customer context set. */
export async function decideInOrgUnitTx(tx: Sql, enabledModules: EnabledModules, input: OrgUnitInput): Promise<OrgUnitDecision> {
  checkIds(input)
  if (!wellFormed(input.orgUnitId)) return notInBody()
  const belongs = await tx<{ org_unit_id: string }[]>`
    SELECT org_unit_id::text FROM idt.org_unit
     WHERE org_unit_id = ${input.orgUnitId}::uuid AND body_id = ${input.bodyId}::uuid AND customer_id = ${input.customerId}::uuid`
  if (belongs.length === 0) return notInBody()
  const asked: DecideInput = { customerId: input.customerId, subject: input.subject, bodyId: input.bodyId, capability: input.capability, resource: { kind: 'org_unit', id: input.orgUnitId } }
  return decideInTx(tx, enabledModules, asked)
}

/** Proof and decision in one transaction, under the customer's RLS context. */
export async function decideInOrgUnit(sql: Sql, enabledModules: EnabledModules, input: OrgUnitInput): Promise<OrgUnitDecision> {
  checkIds(input)
  if (!wellFormed(input.orgUnitId)) return notInBody()
  return inCustomerTx(sql, input.customerId, (tx) => decideInOrgUnitTx(tx, enabledModules, input))
}

/** May this person exercise `capability` in this unit? */
export async function mayActInOrgUnit(sql: Sql, enabledModules: EnabledModules, input: OrgUnitInput): Promise<boolean> {
  return (await decideInOrgUnit(sql, enabledModules, input)).allow
}

/** Throws OrgUnitAccessError unless mayActInOrgUnit would say yes. */
export async function assertSameUnit(sql: Sql, enabledModules: EnabledModules, input: OrgUnitInput): Promise<void> {
  const d = await decideInOrgUnit(sql, enabledModules, input)
  if (!d.allow) throw new OrgUnitAccessError(d.reason as OrgUnitDenyReason)
}
