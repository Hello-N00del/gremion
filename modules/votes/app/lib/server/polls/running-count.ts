// How many quick polls of the calling tenant are running right now, for the shell's "N Abstimmungen laufen"
// sentence, the overview tile and the sidebar badge (data provider 'votes:running-polls-count').
//
// The shell asks on every navigation and the polls live in Nextcloud, so this never costs a round trip per
// page: an answer is kept for TTL_MS per tenant (and dropped when this module changes a poll, see
// forgetRunningPolls), a second reader during a read joins it, and nobody waits more than CAP_MS for a read:
// past that the last known number (or 0) is returned at once while the read still finishes in the background
// and fills the cache. A failed read keeps the last known number; it never throws into the shell.
import { getVotesBackend } from '$lib/server/elections/backend'
import { getTenantOrNull } from '$lib/server/tenant/context'
import { generationOf, knownCounts, readsInFlight } from './running-polls-cache'

export { forgetRunningPolls, _resetRunningPollsForTests } from './running-polls-cache'

export const RUNNING_POLLS_TTL_MS = 30_000
export const RUNNING_POLLS_CAP_MS = 2_000
const FAILED_RETRY_MS = 5_000

/** Read the number from the votes backend (the same list /votes shows): polls that are open. Throws when the
 *  poll list could not be read, so a Nextcloud outage is never cached as "no polls". */
async function readRunningPolls(tenantId: string): Promise<number> {
  const generation = generationOf(tenantId)
  try {
    const { votes, pollError } = await getVotesBackend().listVotes([])
    if (pollError) throw new Error(pollError)
    const n = votes.filter((v) => v.kind === 'poll' && v.lifecycle === 'open').length
    // A poll was created, closed or deleted while this read ran: its answer may predate that, keep nothing.
    if (generationOf(tenantId) === generation) knownCounts.set(tenantId, { n, at: Date.now() })
    return n
  } catch (e) {
    // Keep the last known number, and do not ask a failing Nextcloud again on every navigation: the stale
    // entry is good for FAILED_RETRY_MS only.
    if (generationOf(tenantId) === generation) {
      const last = knownCounts.get(tenantId)?.n ?? 0
      knownCounts.set(tenantId, { n: last, at: Date.now() - RUNNING_POLLS_TTL_MS + FAILED_RETRY_MS })
    }
    throw e
  }
}

export async function countRunningPolls(): Promise<number> {
  const tenantId = getTenantOrNull()?.id
  if (!tenantId) return 0
  const hit = knownCounts.get(tenantId)
  if (hit && Date.now() - hit.at < RUNNING_POLLS_TTL_MS) return hit.n

  let inFlight = readsInFlight.get(tenantId)
  // A read still not back after a whole window is given up on, so one hung request cannot freeze the number.
  if (inFlight && Date.now() - inFlight.startedAt >= RUNNING_POLLS_TTL_MS) {
    readsInFlight.delete(tenantId)
    inFlight = undefined
  }
  if (!inFlight) {
    const promise = readRunningPolls(tenantId).finally(() => {
      if (readsInFlight.get(tenantId) === inFlight) readsInFlight.delete(tenantId)
    })
    inFlight = { promise, startedAt: Date.now() }
    readsInFlight.set(tenantId, inFlight)
  }
  // A read that has already outlived the cap is hung: nobody else waits on it, the shell takes the last number.
  const left = RUNNING_POLLS_CAP_MS - (Date.now() - inFlight.startedAt)
  if (left <= 0) return hit?.n ?? 0

  let timer: ReturnType<typeof setTimeout> | undefined
  const gaveUp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('running polls read timed out')), left)
  })
  try {
    return await Promise.race([inFlight.promise, gaveUp])
  } catch (e) {
    console.warn('[votes] running polls count unavailable:', e instanceof Error ? e.message : 'unknown error')
    return knownCounts.get(tenantId)?.n ?? hit?.n ?? 0
  } finally {
    clearTimeout(timer)
  }
}
