// The shadow log (user management, U5): one row per disagreement between the old check and can(), written best effort.
//
// BEST EFFORT, AND NEVER A DECISION. A log write that fails is reported (once per minute) and forgotten: it must not change
// what the check returned, and it must not make a request fail. The table is `rights_shadow_log` (app migration 0068); a row holds
// ids and keys only: the site, the module, the right, the scope kind, the person's id (the session's user id, a uuid; never a name
// or an address) and the two answers. `tag` names the comparison that produced the row, so the rows that are counted apart
// (`legacy_or_can` admissions, `with_roster` comparisons, `target_rule` rows of a rule that judges the target beside a site's own gate) are not mixed
// into the plain shadow counts, and the dedupe below never drops one kind for another.
import { getDb } from '$lib/server/db'

export type ShadowTag = 'shadow' | 'legacy_or_can' | 'with_roster' | 'target_rule'

export interface ShadowEntry {
  site: string
  module: string
  right: string
  scopeKind: 'unit' | 'customer'
  /** The person: the session user id. Written only when it is a uuid, else NULL. */
  userId: string
  oldAllow: boolean
  newAllow: boolean
  tag?: ShadowTag
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A report at most once per `windowMs` per key: a failing check must be visible, not a flood. */
const REPORT_WINDOW_MS = 60_000
const lastReport = new Map<string, number>()

export function reportOnce(key: string, message: string, err?: unknown): void {
  const now = Date.now()
  const last = lastReport.get(key)
  if (last !== undefined && now - last < REPORT_WINDOW_MS) return
  lastReport.set(key, now)
  // a bounded detail: the error's name and the first 200 characters of its message (no row data travels in either)
  const e = err as { name?: string; message?: string } | undefined
  console.error(`[rights] ${message}${e ? ` (${e.name ?? 'Error'}: ${String(e.message ?? '').slice(0, 200)})` : ''}`)
}

// NAMED MITIGATION (write amplification): the same disagreement of the same person at the same site is written once per
// minute per process, not once per request. Before a customer's roster moved, every member disagrees at every page, and a row
// per navigation would fill the table with one fact. What the log answers (which site, right and answers disagree, for how many
// people) is unchanged; the count per row is "distinct person-minutes", not "requests".
const DEDUPE_WINDOW_MS = 60_000
const DEDUPE_MAX_KEYS = 5_000
const recent = new Map<string, number>()

function seenRecently(entry: ShadowEntry): boolean {
  const now = Date.now()
  const key = `${entry.site}\u0000${entry.userId}\u0000${entry.oldAllow}\u0000${entry.newAllow}\u0000${entry.tag ?? 'shadow'}`
  const last = recent.get(key)
  if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return true
  if (recent.size >= DEDUPE_MAX_KEYS) recent.clear()
  recent.set(key, now)
  return false
}

/** Test-only: forgets what was written and reported. */
export function resetShadowStateForTest(): void {
  recent.clear()
  lastReport.clear()
}

/** Writes one shadow row. Never throws. */
export async function shadowLog(entry: ShadowEntry): Promise<void> {
  if (seenRecently(entry)) return
  try {
    await getDb()`
      INSERT INTO rights_shadow_log (site, module, right_key, scope_kind, user_id, old_allow, new_allow, tag)
      VALUES (${entry.site}, ${entry.module}, ${entry.right}, ${entry.scopeKind}, ${UUID.test(entry.userId) ? entry.userId : null},
              ${entry.oldAllow}, ${entry.newAllow}, ${entry.tag ?? 'shadow'})`
  } catch (err) {
    reportOnce('shadowLog', 'shadow log write failed', err)
  }
}
