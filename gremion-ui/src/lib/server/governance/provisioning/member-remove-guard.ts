// The removal outbox rows of a user-initiated removal in kernel mode, written BEFORE the kernel is asked (user management, U10b item 6).
//
// A removal in kernel mode is two steps in two places: the roster (the kernel ends the membership) and the durable removal outbox of the app
// (Keycloak group, Matrix room, Nextcloud folder). Writing the outbox rows only AFTER the kernel answered leaves a crash window in which the
// roster says "removed" and Matrix and Nextcloud still hold the person, with nothing left to say so (reconcileRemovals finds them only while the
// unit's sign-in group or its folder's group still holds them, and writes its rows through this file too). So the rows are written
// first, DORMANT: `next_attempt_at` lies a few minutes ahead, and the worker acts on due rows only (listDueMemberOps). Then
//   * the kernel ended the membership: the rows are made due at once (`activate`) and the fan-out runs;
//   * the kernel REFUSED, proven (`isProvenRefusal`: an answer of the kernel's own with a 4xx status, or a refusal of the port raised before any
//     kernel call): the rows are deleted (`drop`); had they stayed, the worker would find the person still placed and mark them superseded
//     (drainDueMemberOps asks placementOf, placed.ts), so even a failed delete does harm to nobody;
//   * anything else: an unknown outcome, a 5xx (a 503 `kernel_unavailable` is also what a connection lost AT the commit looks like, and the end may
//     be made), an error nobody recognises (the fence's own transaction failing to commit after the kernel answered), or the process dying: the rows
//     STAY, wake up when their time comes and the worker decides by the roster: a person who is no longer placed is taken out of the resources, one who
//     still is, stays (the supersession check). Keeping a row is harmless, dropping one that was needed loses the person's removal for good.
//     No migration is needed.
import { getDb } from '$lib/server/db'
import { KernelWriteError } from '../../roster/kernel-writes'
import { RosterPortError } from '../../roster/write-fence'
import type { PgTransaction } from '$lib/server/db/tx'
import type { Subsystem } from './types'

/**
 * Is `err` the PROOF that a roster write ended nothing, so that the dormant rows written for it may go? Only two things are: the kernel's own answer
 * with a 4xx status that is not an unknown outcome (its transaction refused), and a refusal of the port raised before the kernel was asked. Whatever
 * else comes, a 5xx included, may have been preceded by a committed end: the caller keeps the rows.
 */
export function isProvenRefusal(err: unknown): boolean {
  if (err instanceof KernelWriteError) return !err.outcomeUnknown && err.status >= 400 && err.status < 500
  // `outcome_unknown` (a create whose answer is lost) and `mirror_write_failed` come AFTER a kernel write; every other code is raised before the call
  if (err instanceof RosterPortError) return err.code !== 'outcome_unknown' && err.code !== 'mirror_write_failed'
  return false
}

/** How long a dormant row sleeps: longer than any removal takes, shorter than anybody should keep access after a crash. */
const DORMANT_MINUTES = 5

/** Writes one dormant `remove` op per subsystem (own transaction) and returns their ids. */
export async function enqueueDormantRemoveOps(orgUnitId: string, userKeycloakId: string, subsystems: readonly Subsystem[]): Promise<string[]> {
  if (subsystems.length === 0) return []
  return getDb().begin(async (tx) => {
    const ids: string[] = []
    for (const subsystem of subsystems) {
      const rows = await tx<{ id: string }[]>`
        INSERT INTO provisioning_member_ops (org_unit_id, user_keycloak_id, subsystem, op, next_attempt_at)
        VALUES (${orgUnitId}, ${userKeycloakId}, ${subsystem}, 'remove', now() + make_interval(mins => ${DORMANT_MINUTES}))
        RETURNING id::text AS id`
      ids.push(rows[0]!.id)
    }
    return ids
  })
}

/** The people whose removal from the unit's resources is still open, each once. Read on the caller's transaction, and
 *  before a delete of the unit row: the rows go with it. */
export async function openRemovalSubjects(orgUnitId: string, tx: PgTransaction): Promise<string[]> {
  const rows = await tx<{ user_keycloak_id: string }[]>`
    SELECT DISTINCT user_keycloak_id FROM provisioning_member_ops
    WHERE org_unit_id = ${orgUnitId} AND op = 'remove' AND status <> 'ok'
    ORDER BY user_keycloak_id`
  return rows.map((r) => r.user_keycloak_id)
}

/** Makes the rows due now: the roster change is done. */
export async function activateRemoveOps(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return
  await getDb()`UPDATE provisioning_member_ops SET next_attempt_at = NULL, updated_at = now() WHERE id = ANY(${[...ids]}::uuid[]) AND status <> 'ok'`
}

/** Deletes the rows: nothing was ended. Never throws (a row left behind is superseded by the worker's own roster check). */
export async function dropRemoveOps(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return
  try {
    await getDb()`DELETE FROM provisioning_member_ops WHERE id = ANY(${[...ids]}::uuid[]) AND status <> 'ok'`
  } catch {
    console.error('[provisioning] dormant removal rows could not be deleted after a refused removal (code dormant_drop_failed); the worker supersedes them')
  }
}
