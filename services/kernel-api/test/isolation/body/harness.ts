// Shared seeding of the body isolation suites (TASK-115): org units as the owner (bypassing RLS), and the
// isolation matrix as a FUNCTION over a scope implementation that returns a list of problems, so the same
// matrix runs against the real implementation (no problems) and against a seeded leak (problems).
import type { Sql } from '@gremion/db'
import { uuidv7 } from '../../authz/db.ts'

/** A top-level org unit of `kindKey` in `bodyId`, inserted as the owner. Returns its id. */
export async function insertOrgUnit(admin: Sql, customerId: string, bodyId: string, name: string, kindKey = 'council'): Promise<string> {
  const id = uuidv7()
  await admin`
    INSERT INTO idt.org_unit (org_unit_id, customer_id, body_id, kind_key, name, created_by_kind, updated_by_kind)
    VALUES (${id}::uuid, ${customerId}::uuid, ${bodyId}::uuid, ${kindKey}, ${name}, 'system', 'system')`
  return id
}

export interface Reach {
  /** body ids the person's switcher lists */
  listed: string[]
  /**
   * body id -> the PDP's decision for idt.body.read in that body. This is the policy answer, NOT an enforced read:
   * no read path in src asks it (bodiesReads takes no subject; the tree, seats and memberships of every body are
   * served to any signed-in user of the customer by design), so the column proves the decision, not a read scope.
   */
  read: Record<string, boolean>
  /** body id -> may the person write that body's records (a real domain write through the PDP-backed authorizer) */
  write: Record<string, boolean>
}

export interface ScopeImpl {
  reach(personId: string): Promise<Reach>
}

export interface Expected {
  listed: string[]
  read: string[]
  write: string[]
}

/** Runs one scope implementation against the expected matrix; every deviation is one line. Empty = isolated. */
export async function matrixProblems(impl: ScopeImpl, people: Record<string, string>, bodyIds: Record<string, string>, expected: Record<string, Expected>): Promise<string[]> {
  const problems: string[] = []
  const nameOf = (id: string) => Object.entries(bodyIds).find(([, v]) => v === id)?.[0] ?? id
  const names = (ids: string[]) => ids.map(nameOf).sort().join(',')
  for (const [who, want] of Object.entries(expected)) {
    const got = await impl.reach(people[who]!)
    if (names(got.listed) !== names(want.listed.map((n) => bodyIds[n]!))) problems.push(`${who}: switcher lists [${names(got.listed)}], expected [${want.listed.sort().join(',')}]`)
    for (const [name, id] of Object.entries(bodyIds)) {
      if ((got.read[id] ?? false) !== want.read.includes(name)) problems.push(`${who}: read of ${name} is ${got.read[id]}, expected ${want.read.includes(name)}`)
      if ((got.write[id] ?? false) !== want.write.includes(name)) problems.push(`${who}: write of ${name} is ${got.write[id]}, expected ${want.write.includes(name)}`)
    }
  }
  return problems
}
