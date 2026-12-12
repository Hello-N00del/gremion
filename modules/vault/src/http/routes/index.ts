// modules/vault/src/http/routes/index.ts
//
// The leaf's route table, assembled from one builder per route file. Every route lives under
// /api/v1 and runs behind the guard (shared secret, tenant headers) on the calling customer's own
// database; the scope headers are read by the route itself (kit.scope), because a few routes need
// none. A method and path claimed by two builders is refused here, when the table is built, so two
// files that each add routes cannot shadow one another.
import { createRouteKit, type RouteBuilder, type StoreFn } from '../api.js'
import type { Route } from '../router.js'
import { entriesRoutes } from './entries.js'
import { eraseRoutes } from './erase.js'
import { keysRoutes } from './keys.js'
import { logRoutes } from './log.js'
import { reconcileRoutes } from './reconcile.js'
import { recoveryRoutes } from './recovery.js'
import { rotationRoutes } from './rotation.js'
import { unitsRoutes } from './units.js'

/** One builder per route file, in a fixed order. */
export const ROUTE_PARTS: readonly RouteBuilder[] = Object.freeze([
  keysRoutes,
  unitsRoutes,
  recoveryRoutes,
  entriesRoutes,
  logRoutes,
  rotationRoutes,
  reconcileRoutes,
  eraseRoutes,
])

export function buildApiRoutes(store: StoreFn, parts: readonly RouteBuilder[] = ROUTE_PARTS): Route[] {
  const kit = createRouteKit(store)
  const routes = parts.flatMap((build) => build(kit))
  const seen = new Set<string>()
  for (const r of routes) {
    // the shape decides, not the parameter's name: /units/:id and /units/:unit match the same paths
    const shape = `${r.method} ${r.path.replace(/:[A-Za-z0-9_]+/g, ':')}`
    if (seen.has(shape)) throw new Error(`route table: ${r.method} ${r.path} is claimed twice`)
    seen.add(shape)
  }
  return routes
}
