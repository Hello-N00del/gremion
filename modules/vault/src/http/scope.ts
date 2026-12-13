// modules/vault/src/http/scope.ts
//
// The scope the app half sends with every scoped call (after the guard has checked the shared secret
// and the tenant headers):
//   x-vault-actor   the Keycloak user id acting, ^[A-Za-z0-9_.:@-]{1,128}$, required
//   x-vault-units   comma list of the units the actor is a DIRECT member of inside the council tree,
//                   at most 100 canonical lowercase uuids; absent or empty means none (never "all")
//   x-vault-chain   only on POST /units/:id: the unit's id, then its kernel ancestors up to the
//                   council root, at most 32 distinct uuids; required there, ignored everywhere else
// Routes that need no scope ("guard only") simply never call parseScope.
import type { Scope } from '../store/index.js'

export const ACTOR_PATTERN = /^[A-Za-z0-9_.:@-]{1,128}$/
export const MAX_UNITS = 100
export const MAX_CHAIN = 32

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export type ScopeResult = { ok: true; scope: Scope } | { ok: false; status: 400; error: string }

export interface ParseScopeOptions {
  /** Read x-vault-chain and require it (POST /units/:id). Otherwise the header is not read. */
  chain?: boolean
}

function ids(raw: string, max: number, header: string): { ok: true; ids: string[] } | { ok: false; error: string } {
  const parts = raw.split(',')
  if (parts.length > max) return { ok: false, error: `${header} names more than ${max} units` }
  if (!parts.every((p) => UUID.test(p))) return { ok: false, error: `${header} must be a comma list of canonical lowercase uuids` }
  return { ok: true, ids: parts }
}

export function parseScope(headers: Record<string, string | undefined>, opts: ParseScopeOptions = {}): ScopeResult {
  const actor = headers['x-vault-actor']
  if (!actor) return { ok: false, status: 400, error: 'missing x-vault-actor header' }
  if (!ACTOR_PATTERN.test(actor)) return { ok: false, status: 400, error: 'x-vault-actor must match ^[A-Za-z0-9_.:@-]{1,128}$' }

  let units: string[] = []
  const rawUnits = headers['x-vault-units']
  if (rawUnits) {
    const r = ids(rawUnits, MAX_UNITS, 'x-vault-units')
    if (!r.ok) return { ok: false, status: 400, error: r.error }
    units = [...new Set(r.ids)]
  }

  let chain: string[] | null = null
  if (opts.chain) {
    const rawChain = headers['x-vault-chain']
    if (!rawChain) return { ok: false, status: 400, error: 'missing x-vault-chain header' }
    const r = ids(rawChain, MAX_CHAIN, 'x-vault-chain')
    if (!r.ok) return { ok: false, status: 400, error: r.error }
    if (new Set(r.ids).size !== r.ids.length) return { ok: false, status: 400, error: 'x-vault-chain names a unit twice' }
    chain = r.ids
  }

  return { ok: true, scope: { actor, units, chain } }
}
