// Customer-level standing of a person (user management, U15a): which customer-scoped roles a person holds NOW, read from the facts
// the evaluator decides from. The rule "who may change whose account" is built on it (members/account-status.ts, the status route).
//
// WHAT COUNTS. A role of scope level `customer`, active, held in the administration body, by a grant that is live (state active or
// scheduled, inside its window). A grant restricted to one resource is a customer-level role of the TARGET (it still makes the
// person someone only an admin may change) but never the standing of an ACTOR (it is not customer-wide authority, the evaluator
// answers the same way). A person whose account is not active has floor facts and therefore holds nothing.
//
// THE RULE (decide mode of the kernel module; shadow mode only logs it). The caller already holds `idt.person.manage`
// (checkRight). On top:
//   - a target with any live customer-scoped role needs an actor with a live customer-wide `council_admin` or `it_admin` grant;
//   - a target with `it_admin` needs an actor with `it_admin`.
// The second line is the old role hierarchy kept: an it-admin may change a council admin, a council admin may not change an it-admin.
// The first line alone would let a council admin disable an it-admin; the plan's wording is therefore tightened (named residual).
import type { Facts } from '@gremion/rights'

export type TargetRefusal = 'customer_admin_required' | 'it_admin_required'

/** The keys of the customer-scoped roles the person holds now; `customerWideOnly` leaves out grants restricted to one resource. */
export function customerRoleKeys(facts: Facts, customerWideOnly: boolean): Set<string> {
  const held = new Set<string>()
  if (!facts.accountActive || facts.verwaltungBodyId === null) return held
  const at = facts.now.getTime()
  for (const g of facts.grants) {
    if (g.kind !== 'role') continue
    if (g.state !== 'active' && g.state !== 'scheduled') continue
    // an Invalid Date compares false with everything: such a window never counts
    if (!(g.validFrom.getTime() <= at)) continue
    if (g.validUntil !== null && !(g.validUntil.getTime() > at)) continue
    if (g.bodyId !== facts.verwaltungBodyId) continue
    if (customerWideOnly && g.resourceId !== null) continue
    const role = facts.roles.get(g.roleKey)
    if (!role || role.state !== 'active' || role.scopeLevel !== 'customer') continue
    held.add(g.roleKey)
  }
  return held
}

/** null = the actor may change the target; otherwise why not. */
export function targetRefusal(actor: Facts, target: Facts): TargetRefusal | null {
  const targetRoles = customerRoleKeys(target, false)
  if (targetRoles.size === 0) return null
  const actorRoles = customerRoleKeys(actor, true)
  if (!actorRoles.has('council_admin') && !actorRoles.has('it_admin')) return 'customer_admin_required'
  if (targetRoles.has('it_admin') && !actorRoles.has('it_admin')) return 'it_admin_required'
  return null
}
