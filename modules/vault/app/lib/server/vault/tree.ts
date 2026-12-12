// The vault tree: which kernel org units form the council tree, and the chain from a unit up to the council
// root. Pure functions over the units the kernel already holds; no database, no names (a tree unit carries an
// id, its parent and its kind, nothing a person typed).
//
// Kernel org units are a forest. The vault covers the root of kind `council` and every descendant of it
// (design A9); a free-standing root group has no vault. Units do not move in v1, so the chain read here is
// only ever a statement about the kernel's tree at request time: the leaf stores the key-tree parent of a keyed
// unit once, when its first key is created, and judges reach from that stored copy afterwards (A16).
import type { OrgUnit } from '$lib/server/governance/org-units-db'

/** The kernel kind that roots the vault tree. */
export const COUNCIL_KIND = 'council'

/** A chain names the unit and its ancestors up to the council root: at most this many ids (A16, S3). */
export const MAX_CHAIN_IDS = 32

/** A kernel org unit as the vault sees it: no name, no description, no member. App side only. */
export interface TreeUnit {
  readonly id: string
  readonly parentId: string | null
  readonly kind: string
}

/** Why a customer has no council tree: no root of kind `council`, or several (the oldest one is taken). */
export type CouncilTreeReason = 'no_council' | 'multiple_councils'

export interface CouncilTree {
  readonly councilRootId: string | null
  readonly units: TreeUnit[]
  /** `null` when there is exactly one council root. */
  readonly reason: CouncilTreeReason | null
}

/** The tree is deeper than the v1 limit: the unit and its ancestors need more than `MAX_CHAIN_IDS` ids. */
export class ChainTooDeepError extends Error {
  readonly code = 'chain_too_deep'
  constructor(readonly depth: number) {
    super(`the unit chain is ${depth} units deep; the vault supports at most ${MAX_CHAIN_IDS}`)
    this.name = 'ChainTooDeepError'
  }
}

const byAge = (a: OrgUnit, b: OrgUnit): number => {
  const byTime = a.created_at.getTime() - b.created_at.getTime()
  if (byTime !== 0) return byTime
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * The root of kind `council` and every descendant of it. A free-standing root group yields `councilRootId: null`
 * with reason `no_council`. With more than one council root the oldest `created_at` wins (the lower id on a tie)
 * and the reason says `multiple_councils`. Input order never decides; units that cannot be reached from the root
 * by their parent links (a cycle, a dangling parent) are not part of the tree.
 */
export function buildCouncilTree(units: readonly OrgUnit[]): CouncilTree {
  const roots = units.filter((u) => u.kind === COUNCIL_KIND && u.parent_id === null).toSorted(byAge)
  const root = roots[0]
  if (root === undefined) return { councilRootId: null, units: [], reason: 'no_council' }

  const childrenOf = new Map<string, OrgUnit[]>()
  for (const u of units) {
    if (u.parent_id === null) continue
    const siblings = childrenOf.get(u.parent_id)
    if (siblings) siblings.push(u)
    else childrenOf.set(u.parent_id, [u])
  }

  const out: TreeUnit[] = []
  const seen = new Set<string>()
  const queue: OrgUnit[] = [root]
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (seen.has(next.id)) continue
    seen.add(next.id)
    out.push({ id: next.id, parentId: next.parent_id, kind: next.kind })
    queue.push(...(childrenOf.get(next.id) ?? []).toSorted(byAge))
  }
  return { councilRootId: root.id, units: out, reason: roots.length > 1 ? 'multiple_councils' : null }
}

/**
 * The unit's id, then its ancestors' ids up to the council root (S4). `null` for a unit outside the council
 * tree: not in the list, a dangling parent, a parent cycle, or a chain that does not end on a root of kind
 * `council`. Throws `ChainTooDeepError` for a unit of the tree whose chain is longer than `MAX_CHAIN_IDS`.
 * Ignores input order and everything but id, parent and kind.
 */
export function chainOf(tree: readonly TreeUnit[], unitId: string): string[] | null {
  const byId = new Map<string, TreeUnit>(tree.map((u) => [u.id, u]))
  const chain: string[] = []
  const seen = new Set<string>()
  let current = byId.get(unitId)
  while (current !== undefined) {
    if (seen.has(current.id)) return null // a cycle never reaches a root
    seen.add(current.id)
    chain.push(current.id)
    if (current.parentId === null) {
      if (current.kind !== COUNCIL_KIND) return null
      if (chain.length > MAX_CHAIN_IDS) throw new ChainTooDeepError(chain.length)
      return chain
    }
    current = byId.get(current.parentId)
  }
  return null
}
