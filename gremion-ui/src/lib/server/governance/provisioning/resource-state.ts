// What a ledger row says about its resource, asked by the orchestrator (who can be added to it) and by the committee page (is anything left to do).

/** Starts the failure text of a row whose resource is usable but whose adapter left one step unfinished (types.ts `unfinished`). Such a row is
 *  retried like a failed one, but a single-member add still reaches its resource. */
export const UNFINISHED_MARK = 'unfinished: '

/** The resource is there and usable: finished, or short of one such step only (a refused folder rename). */
export function isUsable(row: { readonly status: string; readonly last_error?: string | null }): boolean {
  return row.status === 'ok' || (row.status === 'failed' && (row.last_error ?? '').startsWith(UNFINISHED_MARK))
}
