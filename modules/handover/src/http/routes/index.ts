// modules/handover/src/http/routes/index.ts
//
// All /api/v1/* routes of the handover leaf. Every route runs under the guard (shared secret +
// UUIDv7 tenant id + slug) and on the calling tenant's OWN database (the store accessor resolves
// t_<hex32>__handover, or a tenant-level refusal). One file per area, each owned by one unit:
//   tracks.ts         tracks, bindings, contribution selection, playbook sections
//   events.ts         events, state machine, signatories, gaps, steps, questions, people records
//   snapshots.ts      freeze, finalize, snapshot reads, redactions
//   contributions.ts  a provider's answer stored for an event
// Responses use the envelope { success: true, data } / { success: false, error } (see ./support.ts).
import type { Route } from '../router.js'
import { contributionRoutes } from './contributions.js'
import { eventRoutes } from './events.js'
import { snapshotRoutes } from './snapshots.js'
import type { StoreFn } from './support.js'
import { trackRoutes } from './tracks.js'

export type { StoreFn } from './support.js'

export function buildApiRoutes(store: StoreFn): Route[] {
  return [...trackRoutes(store), ...eventRoutes(store), ...snapshotRoutes(store), ...contributionRoutes(store)]
}
