// can(): does this person hold this right in this scope, right now (user management, U5)? The one answer the product
// gives; the evaluator is the pure function of @gremion/rights over the facts of load.ts.
//
// FAIL CLOSED. A read that fails denies and is reported (once per minute per message, never silently). `canStrict` is the same
// question that throws instead, for the shadow wrapper that must tell "denied" from "could not ask".
import { FLOOR_RIGHTS, evaluate, evaluateAnywhere, rightDef, type RightKey, type Scope } from '@gremion/rights'
import { kernelRead } from '$lib/server/roster/kernel-read'
import { loadFacts } from './load'
import { reportOnce } from './shadow'

/**
 * What a right is asked in: a committee, the whole customer, or `'any-unit'` = held in the customer or in at least one
 * committee. A page or a nav entry that is not about one committee asks 'any-unit': a committee admin holds the unit-level admin
 * rights of their own committee and never at scope 'customer'.
 */
export type CheckScope = Scope | 'any-unit'

/** The strict form: throws when the facts cannot be read. */
export async function canStrict(user: { id: string }, right: RightKey, scope: CheckScope): Promise<boolean> {
  // a floor right of no module (the public pages) is true for everybody, a disabled account and a missing row included: the
  // evaluator answers it without a fact, so the roster is not read for it
  if (rightDef(right)?.moduleKey === null && FLOOR_RIGHTS.includes(right)) return true
  const facts = await loadFacts(user)
  return scope === 'any-unit' ? evaluateAnywhere(facts, right) : evaluate(facts, right, scope)
}

/** Does the person hold `right` in `scope`? false when it cannot be asked (reported). */
export async function can(user: { id: string }, right: RightKey, scope: CheckScope): Promise<boolean> {
  try {
    return await canStrict(user, right, scope)
  } catch (err) {
    reportOnce(`can:${right}`, `rights read failed, denying ${right}`, err)
    return false
  }
}

/** Is the person a voting member of the committee now? Read from the roster, never from a grant. */
export async function isVoting(user: { id: string }, unitId: string): Promise<boolean> {
  try {
    const facts = await loadFacts(user)
    return facts.accountActive && facts.votingUnits.has(unitId)
  } catch (err) {
    reportOnce('isVoting', 'rights read failed, denying isVoting', err)
    return false
  }
}

/**
 * Does the person hold an office in the committee now (any seat, or the named one)? Read from the roster, never from a grant.
 * `seatId` is the app seat id (`committee_roles.id`), or the kernel seat id for a seat created after the cutover.
 */
export async function holdsOffice(user: { id: string }, unitId: string, seatId?: string): Promise<boolean> {
  try {
    const facts = await loadFacts(user)
    if (!facts.accountActive || !facts.officeUnits.has(unitId)) return false
    if (seatId === undefined) return true
    const rows = await kernelRead(
      (tx) => tx`
        SELECT 1
          FROM idt.tenure t
          JOIN idt.seat s ON s.seat_id = t.seat_id
          JOIN idt.org_unit ou ON ou.org_unit_id = s.org_unit_id
          JOIN idt.person p ON p.person_id = t.person_id
         WHERE p.idp_subject = ${user.id} AND p.account_state = 'active'
           AND coalesce(ou.app_unit_id, ou.org_unit_id) = ${unitId}::uuid
           AND (s.app_seat_id = ${seatId}::uuid OR s.seat_id = ${seatId}::uuid)
           AND idt.is_live(t.starts_on, t.ended_on, t.ended_at)
         LIMIT 1`,
    )
    return rows.length > 0
  } catch (err) {
    reportOnce('holdsOffice', 'rights read failed, denying holdsOffice', err)
    return false
  }
}
