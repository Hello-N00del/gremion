// modules/vault/src/store/reach.ts
//
// Who may reach which unit, and who holds which key, computed in the leaf at request time from two
// inputs only: the key tree the leaf itself stores (vault_unit.parent_unit_id, written once when a
// unit's key is created) and the scope the app half sends with the call (the actor and the units the
// actor is a direct member of). The leaf keeps no copy of the kernel's org tree.
//
//   reachOf          'member' when the unit is in scope.units, 'ancestor' when a stored ancestor of it
//                    is, null otherwise. Null is a 404 in every route, the same answer a random id gets.
//   isHolder         { own, above } from ACTIVE member wraps only, and only for units in scope.units:
//                    a person who left a unit holds nothing there although the wrap row stays (the
//                    wraps of a leaver are deleted by a separate, logged reconcile step, never by a read).
//   openedAsCouncil  an ancestor_open row of this actor for this unit from the last 60 minutes.
//   holderProofOk    SHA-256 of a holder proof equals the proof_hash stored for that unit version.
//   checkChain       a chain from the app agrees with the stored parents of its keyed units.
//
// Every function treats an id that is not a canonical lowercase uuid as "no such unit" (null, false,
// nothing held), never as a database error.
import { createHash, timingSafeEqual } from 'node:crypto'
import { PROOF_LEN } from '../formats.js'
import type { Db, Holding, Reach, Scope } from './index.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** True for a canonical lowercase uuid, the only shape a unit id may take. */
export function isUnitId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

/** How long an ancestor_open row lets an ancestor holder act on a unit below. */
export const OPEN_AS_COUNCIL_MINUTES = 60

/** The deepest key tree the walk follows; the app refuses a tree deeper than 32 levels long before this. */
const MAX_WALK = 64

/**
 * The stored ancestors of a keyed unit, nearest first, or null when the unit has no row. Walks
 * vault_unit.parent_unit_id; the walk is bounded, so a corrupt cycle ends instead of looping.
 */
async function storedAncestors(sql: Db, unitId: string): Promise<string[] | null> {
  const rows = await sql<{ parent_unit_id: string | null }[]>`
    WITH RECURSIVE walk(unit_id, parent_unit_id, depth) AS (
      SELECT unit_id, parent_unit_id, 1 FROM vault_unit WHERE unit_id = ${unitId}::uuid
      UNION ALL
      SELECT u.unit_id, u.parent_unit_id, w.depth + 1
        FROM vault_unit u JOIN walk w ON u.unit_id = w.parent_unit_id
       WHERE w.depth < ${MAX_WALK}
    )
    SELECT parent_unit_id FROM walk ORDER BY depth`
  if (rows.length === 0) return null
  return rows.flatMap((r) => (r.parent_unit_id === null ? [] : [r.parent_unit_id]))
}

/**
 * The ancestors the decision rests on: the stored ones for a keyed unit, and for a unit without a key
 * yet whatever scope.chain names after the unit itself (the app sends the chain on creation only). A
 * chain that does not start with this unit is ignored.
 */
async function ancestorsOf(sql: Db, scope: Scope, unitId: string): Promise<readonly string[]> {
  const stored = await storedAncestors(sql, unitId)
  if (stored !== null) return stored
  return scope.chain !== null && scope.chain[0] === unitId ? scope.chain.slice(1) : []
}

/**
 * How the actor reaches the unit: 'member' when it is one of scope.units, 'ancestor' when a stored
 * ancestor of it is (a member of the council reaches every unit below), null when neither holds. The
 * chain is consulted only for a unit that has no key row yet; for a keyed unit the stored parents
 * decide, so a later change of the kernel parent changes nothing the leaf grants.
 */
export async function reachOf(sql: Db, scope: Scope, unitId: string): Promise<Reach | null> {
  if (!isUnitId(unitId) || scope.units.length === 0) return null
  if (scope.units.includes(unitId)) return 'member'
  const ancestors = await ancestorsOf(sql, scope, unitId)
  return ancestors.some((a) => scope.units.includes(a)) ? 'ancestor' : null
}

/** The unit ids, among `ids`, on which the actor has an ACTIVE member wrap (any version). */
async function unitsWithActiveWrap(sql: Db, actor: string, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await sql<{ unit_id: string }[]>`
    SELECT DISTINCT w.unit_id
      FROM vault_member_wrap w
      JOIN vault_member m ON m.unit_id = w.unit_id AND m.user_id = w.user_id
     WHERE w.user_id = ${actor} AND m.state = 'active' AND w.unit_id IN ${sql(ids as string[])}`
  return new Set(rows.map((r) => r.unit_id))
}

/**
 * What the actor's keys cover for the unit. `own` needs an active member wrap on the unit AND
 * the unit in scope.units; `above` needs one on a stored ancestor that is itself in scope.units. A
 * wrap counts only through an ACTIVE member row: a revoked person, a roster member who was never
 * granted, and a wrap row whose member row is missing hold nothing. The wraps of old versions of an
 * active member count (they stay after a rotation).
 */
export async function isHolder(sql: Db, scope: Scope, unitId: string): Promise<Holding> {
  if (!isUnitId(unitId) || scope.units.length === 0) return { own: false, above: false }
  const ancestors = await ancestorsOf(sql, scope, unitId)
  const candidates = [...(scope.units.includes(unitId) ? [unitId] : []), ...ancestors.filter((a) => scope.units.includes(a))]
  const held = await unitsWithActiveWrap(sql, scope.actor, [...new Set(candidates)])
  return { own: held.has(unitId), above: ancestors.some((a) => held.has(a) && scope.units.includes(a)) }
}

/**
 * True when this actor opened this unit as council in the last 60 minutes: an ancestor_open log row
 * of theirs for exactly this unit. The one check behind every 403 open_required.
 */
export async function openedAsCouncil(sql: Db, scope: Scope, unitId: string): Promise<boolean> {
  if (!isUnitId(unitId)) return false
  const rows = await sql<{ one: number }[]>`
    SELECT 1 AS one FROM vault_log
     WHERE kind = 'ancestor_open' AND actor = ${scope.actor} AND unit_id = ${unitId}::uuid
       AND at >= now() - (${OPEN_AS_COUNCIL_MINUTES}::int * interval '1 minute')
     LIMIT 1`
  return rows.length > 0
}

/**
 * True when SHA-256 of the proof equals the proof_hash stored for that version of the unit. A person
 * who opened the unit key can compute the proof; a wrap, a roster entry or a recovery wrap does not
 * give it.
 */
export async function holderProofOk(sql: Db, unitId: string, version: number, proof: Uint8Array): Promise<boolean> {
  if (!isUnitId(unitId) || !Number.isInteger(version) || version < 1 || proof.length !== PROOF_LEN) return false
  const rows = await sql<{ proof_hash: Buffer }[]>`
    SELECT proof_hash FROM vault_unit_version WHERE unit_id = ${unitId}::uuid AND version = ${version}`
  const stored = rows[0]?.proof_hash
  if (!stored) return false
  const given = createHash('sha256').update(proof).digest()
  return stored.length === given.length && timingSafeEqual(stored, given)
}

export type ChainCheck = { ok: true; parentId: string | null } | { ok: false; error: 'chain_mismatch' }

/**
 * A chain (the unit first, then its kernel ancestors up to the council root) disagrees with the
 * leaf when any unit on it already has a key row whose stored parent is not the next id on the chain
 * (the last id has none). Used when a unit key is created: `parentId` is then the parent the new
 * unit is written under. The chain is never consulted again after creation.
 */
export async function checkChain(sql: Db, chain: readonly string[]): Promise<ChainCheck> {
  if (chain.length === 0 || !chain.every(isUnitId)) return { ok: false, error: 'chain_mismatch' }
  const rows = await sql<{ unit_id: string; parent_unit_id: string | null }[]>`
    SELECT unit_id, parent_unit_id FROM vault_unit WHERE unit_id IN ${sql(chain as string[])}`
  const stored = new Map(rows.map((r) => [r.unit_id, r.parent_unit_id]))
  for (let i = 0; i < chain.length; i += 1) {
    const id = chain[i]!
    if (stored.has(id) && stored.get(id) !== (chain[i + 1] ?? null)) return { ok: false, error: 'chain_mismatch' }
  }
  return { ok: true, parentId: chain[1] ?? null }
}
