// Deleting a committee in KERNEL mode (user management, U10b item 8).
//
// App mode is the transaction of the route as it always was (lock the row, count the dependents, DELETE, tear the external resources down, a failed
// teardown rolls the delete back). In kernel mode the kernel's archive is one more step, and it can neither be rolled back nor be asked twice with
// the same meaning, so the ORDER is chosen so that every step that can still REFUSE comes before the first destruction outside the database:
//
//   0. (before anything is held) the lookups: the kernel unit and its state, the people an archive ends or withdraws (every membership or tenure
//      that is not over). The installed modules are asked about their rows (the route did, outside any lock). Members and offices, those booked for a
//      later day included, block the delete (2b): what the archive still ends is a row nobody counts, such as an office whose term and grace ran out
//      without being closed, or a placement made since.
//   1. DORMANT removal rows for those people in the durable outbox (own transaction; `next_attempt_at` a few minutes ahead, so the worker does not
//      act yet). Their purpose: whatever happens after the archive, the access of an ended placement to Keycloak, Matrix and Nextcloud follows
//      within the worker's next pass, without a migration and without trusting this process to stay alive.
//   2. ONE transaction under the shared roster lock, as the `structure` writer:
//        a. the unit row is locked (FOR UPDATE: records that point at it wait);
//        b. the dependents are counted (members and offices, live or booked for later, block, as in app mode: nobody loses a seat by this delete; the
//           rest as before);
//        c. the anchor DELETE is tried in a savepoint and taken back: the foreign key nobody anticipated fails HERE, before anything irreversible;
//        d. the KERNEL ARCHIVE: its own authorizer, the fresh login and the last-council-admin guard decide. A refusal rolls everything back;
//        --- the point of no return: the unit is archived in the kernel ---
//        e. the dormant rows are owed their activation. It has to commit on its own (a rollback must not take it back) and this transaction holds
//           its connection, so it is made the moment the transaction has ended (step 3);
//        f. the ledger and the open removal rows are read, the anchor is DELETEd for real (uncommitted) and the external resources are torn down
//           (children first, Keycloak last); a failure rolls the delete back and answers 207. A resource another unit holds too is not torn down:
//           the people, those of the open removal rows included, are taken out of it (keepSharedResource).
//   3. the transaction ends. Committed: the anchor is gone (the ledger and the pending ops with it). Rolled back after the archive: the dormant rows
//      are made due now (2e). The boards of the unit are cleaned up after a commit.
//
// Everything the transaction reads or writes, it does on its own connection, with one exception: for a resource another unit holds too,
// keepSharedResource reads the member lists through the pool, so it asks for a second connection while it holds one.
//
// CRASH POINTS (each one is a test; `repeat` = the same DELETE again, which skips the archive when the unit is archived already):
//   before 2d            nothing happened outside the database: the dormant rows are dropped (a PROVEN refusal: the kernel's own 4xx answer, or the
//                        port's before the call; member-remove-guard.ts isProvenRefusal) or stay (anything else, a 503 included) and wake up
//                        by themselves, the worker finds the people still placed and marks them superseded. Repeat: runs from the start.
//   2d outcome unknown   the archive may have been made (an unknown outcome, or a 503: a connection lost AT the kernel's commit answers 503 too).
//                        The transaction rolls back, the dormant rows stay: if it was made, they wake and the worker removes the people from the
//                        resources; if not, they are superseded. The answer says `outcomeUnknown` where the client knows it. Repeat: completes.
//   after 2d, before 2e  the unit is archived, the anchor stays (the process died with the transaction open), the rows are dormant: the worker's pass
//                        after `DORMANT_MINUTES` removes the people (and reconcileRemovals repairs the Keycloak group at once). Repeat: no archive,
//                        completes. An activation that fails leaves the same state.
//   2f teardown failed   207, the anchor stays, the rows are due once the transaction is rolled back: the worker removes the people, the failed
//                        resource is retried by the repeat.
//   after 2f, before 3   the resources are gone, the anchor stays (the ledger rows still name them): the repeat's teardown is 404-tolerant, completes.
//                        The rows are due after an error; after a process death they are dormant and wake by themselves.
import { getDb } from '$lib/server/db'
import type { PgTransaction } from '$lib/server/db/tx'
import { json } from '@sveltejs/kit'
import { m } from '$lib/i18n/paraglide/messages.js'
import { deleteOrgUnitAnchor } from './org-units-db'
import { describeOrgUnitDependents, getOrgUnitDependents, isForeignKeyViolation, orgUnitStillReferenced, type ModuleRefCounts } from './org-unit-dependents'
import { deprovisionOrgUnit } from './provisioning/orchestrator'
import type { Subsystem } from './provisioning/types'
import { getResources } from './provisioning/ledger'
import { activateRemoveOps, dropRemoveOps, enqueueDormantRemoveOps, isProvenRefusal, openRemovalSubjects } from './provisioning/member-remove-guard'
import { setRosterWriter, withRosterWriteLock } from '../roster/cutover-lock'
import { archiveCommitteeInKernel, prepareKernelDelete } from '../roster/unit-writer'
import { RosterPortError } from '../roster/write-fence'
import { errorToken } from '../roster/error-token'

/** Thrown inside the savepoint of the probe: take the probe delete back. */
class DryRun extends Error {}

/** Thrown inside the delete transaction: roll it back and answer with `response`. */
class RollbackWith extends Error {
  constructor(readonly response: Response) {
    super('rollback')
  }
}

/** What a run of the delete did: a Response to answer with, or null when the unit is gone. `kept` is filled with the
 *  subsystems whose resource was not deleted (another unit holds it too, or it is a group of the platform). */
export async function deleteCommitteeInKernel(unitId: string, modules: ModuleRefCounts, kept: Subsystem[] = []): Promise<Response | null> {
  const prep = await prepareKernelDelete(unitId)
  // 1. dormant rows for everybody the archive ends or withdraws (one per subsystem the ledger holds an external resource for)
  const subsystems = (await getResources(unitId)).filter((r) => r.external_id != null).map((r) => r.subsystem)
  let rows: string[] = []
  for (const subject of prep.subjects) rows = rows.concat(await enqueueDormantRemoveOps(unitId, subject, subsystems))
  // whether the archive may have been made: `no` (not asked, or definitely refused), `maybe` (asked, the outcome is unknown), `yes`
  let archived = 'no' as 'no' | 'maybe' | 'yes'
  try {
    await getDb().begin(async (tx) => {
      await withRosterWriteLock(tx, async (source) => {
        // the flag moved back to `app` while this ran (a rollback of the cutover): the app delete is the route's other branch, start again
        if (source !== 'kernel') throw new RosterPortError('roster_frozen')
        await setRosterWriter(tx, 'structure')
        const locked = await tx`SELECT id FROM org_units WHERE id = ${unitId} FOR UPDATE`
        if (locked.length === 0) throw new RollbackWith(json({ success: false, error: 'Not found' }, { status: 404 }))
        const stillThere = describeOrgUnitDependents(await getOrgUnitDependents(tx, unitId, modules))
        if (stillThere) throw new RollbackWith(json({ success: false, error: stillThere }, { status: 409 }))
        // the real DELETE is tried inside a savepoint and taken back: a foreign key nobody anticipated fails HERE, before anything irreversible. It cannot
        // stay done while the kernel is asked: the CASCADE would hold the dormant removal rows, and making them due (another connection) would wait for it.
        // The unit row stays locked (FOR UPDATE above), so no record that points at it can appear between this probe and the real DELETE below.
        try {
          await tx.savepoint(async (sp) => {
            await deleteOrgUnitAnchor(sp as unknown as PgTransaction, unitId)
            throw new DryRun()
          })
        } catch (err) {
          if (!(err instanceof DryRun)) {
            if (!isForeignKeyViolation(err)) throw err
            throw new RollbackWith(json({ success: false, error: orgUnitStillReferenced() }, { status: 409 }))
          }
        }
        try {
          archived = 'maybe'
          await archiveCommitteeInKernel(prep)
          archived = 'yes'
        } catch (err) {
          // only a PROVEN refusal ended nothing; a 503, an unknown outcome and any error nobody recognises may have followed a committed archive
          if (isProvenRefusal(err)) archived = 'no'
          throw err
        }
        // the point of no return. The ledger is read here: the DELETE below takes its rows with it
        const held = await getResources(unitId, tx)
        // the archive has ended the seats, so the people are handed on for a resource that stays. After an earlier
        // attempt only the open removal rows still name them; the DELETE below takes those too
        const ended = [...prep.subjects, ...(await openRemovalSubjects(unitId, tx))]
        // the real DELETE (CASCADE clears the unit's own rows, org-unit-dependents.ts); nothing is committed yet
        await deleteOrgUnitAnchor(tx, unitId)
        const report = await deprovisionOrgUnit(unitId, undefined, held, { tx, ended })
        if (report.subsystems.some((s) => s.status === 'failed')) {
          // Keep the unit so the teardown can be retried: the rollback puts the row back. The roster is archived; a repeat completes.
          throw new RollbackWith(json({ success: false, error: m['api.tearingDownIndividualServices'](), data: { report } }, { status: 207 }))
        }
        kept.push(...report.subsystems.filter((s) => s.kept).map((s) => s.subsystem))
      })
    })
  } catch (err) {
    // nothing was ended (a refusal, a missing row, a foreign key, the dependents, any error before the archive): the dormant rows go.
    // After an archive that may have been made they stay: the worker decides by the roster.
    if (archived === 'no') await dropRemoveOps(rows)
    // 2e: the archive was made and the delete was rolled back: the rows are due now (a failure to say so leaves them dormant, the worker wakes them)
    if (archived === 'yes') {
      try {
        await activateRemoveOps(rows)
      } catch (failed) {
        console.error(`[committee-delete] the removal rows could not be made due after the archive (code activate_failed, ${errorToken(failed)}); they wake up on their own`)
      }
    }
    if (err instanceof RollbackWith) return err.response
    throw err
  }
  return null
}
