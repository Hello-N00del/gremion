// How many quick polls of the calling tenant are running right now, for the shell's "N Abstimmungen laufen"
// sentence, the overview tile and the sidebar badge (data provider 'votes:running-polls-count').
//
// The shell asks on every navigation and the polls live in Nextcloud, so this never costs a round trip per
// page: an answer is kept for TTL_MS per tenant, a second reader during a read joins it, and a read that is
// slower than CAP_MS is not waited for (the shell gets the last known number, or 0, while the read still
// finishes in the background and fills the cache). A failed read keeps the last known number; it never
// throws into the shell.
import { getVotesBackend } from '$lib/server/elections/backend'
import { getTenantOrNull } from '$lib/server/tenant/context'

export const RUNNING_POLLS_TTL_MS = 30_000
export const RUNNING_POLLS_CAP_MS = 2_000
const FAILED_RETRY_MS = 5_000

interface Entry {
  n: number
  at: number
}

const known = new Map<string, Entry>()
const reading = new Map<string, Promise<number>>()

export function _resetRunningPollsForTests(): void {
  known.clear()
  reading.clear()
}

/** Read the number from the votes backend (the same list /votes shows): polls that are open. Throws when the
 *  poll list could not be read, so a Nextcloud outage is never cached as "no polls". */
async function readRunningPolls(tenantId: string): Promise<number> {
  try {
    const { votes, pollError } = await getVotesBackend().listVotes([])
    if (pollError) throw new Error(pollError)
    const n = votes.filter((v) => v.kind === 'poll' && v.lifecycle === 'open').length
    known.set(tenantId, { n, at: Date.now() })
    return n
  } catch (e) {
    // Keep the last known number, and do not ask a failing Nextcloud again on every navigation: the stale
    // entry is good for FAILED_RETRY_MS only.
    const last = known.get(tenantId)?.n ?? 0
    known.set(tenantId, { n: last, at: Date.now() - RUNNING_POLLS_TTL_MS + FAILED_RETRY_MS })
    throw e
  }
}

export async function countRunningPolls(): Promise<number> {
  const tenantId = getTenantOrNull()?.id
  if (!tenantId) return 0
  const hit = known.get(tenantId)
  if (hit && Date.now() - hit.at < RUNNING_POLLS_TTL_MS) return hit.n

  let read = reading.get(tenantId)
  if (!read) {
    read = readRunningPolls(tenantId).finally(() => reading.delete(tenantId))
    reading.set(tenantId, read)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const gaveUp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('running polls read timed out')), RUNNING_POLLS_CAP_MS)
  })
  try {
    return await Promise.race([read, gaveUp])
  } catch (e) {
    console.warn('[votes] running polls count unavailable:', e instanceof Error ? e.message : 'unknown error')
    return known.get(tenantId)?.n ?? 0
  } finally {
    clearTimeout(timer)
  }
}
