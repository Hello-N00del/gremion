// The short per-tenant memory behind the running-polls count (see running-count.ts), kept apart so the routes
// that change polls can drop it without importing the votes backend.
import { getTenantOrNull } from '$lib/server/tenant/context'

export interface KnownCount {
  n: number
  /** When the number was read (a failed read stores an entry back-dated so it expires sooner). */
  at: number
}
export interface ReadInFlight {
  promise: Promise<number>
  startedAt: number
}

const known = new Map<string, KnownCount>()
const reading = new Map<string, ReadInFlight>()
const generation = new Map<string, number>()

export const knownCounts = known
export const readsInFlight = reading
export const generationOf = (tenantId: string): number => generation.get(tenantId) ?? 0

/** Drop what is remembered for the calling tenant (or the named one), so the next shell load counts again.
 *  Called after this module itself created, closed or deleted a poll: a person who creates a poll and opens
 *  the overview must not read the number from before. A read that was already running when this is called
 *  still finishes, but its answer is not kept (it may predate the change). */
export function forgetRunningPolls(tenantId: string | undefined = getTenantOrNull()?.id): void {
  if (!tenantId) return
  known.delete(tenantId)
  reading.delete(tenantId)
  generation.set(tenantId, generationOf(tenantId) + 1)
}

export function _resetRunningPollsForTests(): void {
  known.clear()
  reading.clear()
  generation.clear()
}
