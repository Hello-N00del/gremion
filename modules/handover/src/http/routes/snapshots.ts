// modules/handover/src/http/routes/snapshots.ts
//
// STUB: the routes for freeze, finalize, snapshot reads and redactions. Unit U6 of the handover build replaces this
// file whole; until then it contributes no route. buildApiRoutes (./index.ts) already calls it.
import type { Route } from '../router.js'
import type { StoreFn } from './support.js'

export function snapshotRoutes(_store: StoreFn): Route[] {
  return []
}
