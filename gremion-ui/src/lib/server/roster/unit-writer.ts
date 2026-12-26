// The committee-structure writer of the roster port (user management, U10a): the one place that makes and removes a committee in BOTH models.
//
// The anchor row (`org_units`) stays the profile and the id every dependent hangs on; the kernel model (`idt.*`) owns structure and people. A new
// committee is minted as a UUIDv7 that is `org_units.id`, `idt.org_unit.org_unit_id` and `idt.org_unit.app_unit_id` at once. In `app` mode this is
// today's single insert. In `kernel` mode:
//
//   A. the ANCHOR is committed FIRST, in a transaction that holds the shared roster lock and names itself the `structure` writer (the freeze
//      trigger lets exactly that through), together with the org-unit outbox event and whatever `inAnchorTx` pairs with it (the provisioning
//      ledger rows). The anchor and its event are therefore never missing for a kernel unit that exists.
//   B. the kernel is asked as the signed-in person: `createBody` first for a root committee, then `createOrgUnit` with the same id. This runs under
//      the shared lock again; a cutover that rolled back in between made the kernel step unnecessary and it is skipped.
//   C. a DEFINITE refusal of the kernel (an answer that says nothing was written, or a connection that was never made) removes the anchor, but
//      only when THIS call inserted it and only after the kernel was asked which unit it holds: a unit it holds is never left without its anchor.
//      The pending event goes with the anchor, an event the relay already took is followed by a `deleted` event (the history is never silently
//      removed). A failure of which the outcome is UNKNOWN (a timeout, a lost answer, an ambiguous 5xx) proves nothing: the kernel is asked again
//      which unit it holds. It holds one: the write was done and the run is complete (no orphan, no anchor without its unit). It holds none: the
//      anchor STAYS and the call answers `outcome_unknown` with the committee id; calling again with that `id` finds what is there and completes
//      it. Deleting the anchor of a write that may still land would leave an `idt.org_unit` with no anchor. An unexpected error (a read of the model
//      that fails) is answered the same way: `outcome_unknown` with the committee id, the anchor kept, unless the kernel holds the unit already.
//
// Everything phase B READS (the unit the kernel holds, the parent, the body to use) is read in `prepare`, before the lock: the transaction that holds
// the roster lock holds one pool connection and asks for no second one, so a pool full of such transactions can never wait for itself.
//
// Delete is the reverse: the kernel archives the unit (its memberships and tenures end now), then the anchor goes under the `structure` writer.
// An unarchived-then-failed delete is repeatable: an already archived unit is not archived twice.
import { getDb } from '$lib/server/db'
import { getRollout } from '$lib/server/rollout'
import type { PgTransaction } from '$lib/server/db/tx'
import { deleteBoardsAfterCommit, deleteOrgUnitAnchor, insertOrgUnitAnchor, type CreateOrgUnitInput, type OrgUnit } from '../governance/org-units-db'
import { enqueueOrgUnitEvent } from '../governance/org-unit-event-outbox'
import { setRosterWriter, withRosterWriteLock } from './cutover-lock'
import { errorToken } from './error-token'
import { rosterRead, unitIdFor } from './ids'
import { KernelWriteError, kernelWrites } from './kernel-writes'
import { bodyKindOf, clampName, unitKindOf } from './mapping'
import { actorSubject, rosterWrite, RosterPortError } from './write-fence'
import { portDeps } from './kernel-port'

export interface CreateCommitteeOptions {
  /** Runs on the transaction that inserts the anchor (the provisioning ledger rows pair with it). */
  inAnchorTx?: (tx: PgTransaction, unit: OrgUnit) => Promise<void>
  /**
   * `data.id` names a committee an earlier call left in `outcome_unknown` and the caller (a route, from the client's request) wants it COMPLETED:
   * in `kernel` mode the anchor must exist (409 `committee_id_unknown`: an id never makes a new anchor), the kernel must hold no unit for it yet
   * (409 `committee_exists`) and its kind, name, parent and visibility must equal the request (409 `committee_mismatch`). In `app` mode there is no
   * unknown outcome: the id is ignored, as the base ignored the field.
   */
  completes?: boolean
}

/** The id the caller may hand in again to complete a committee whose creation ended in `outcome_unknown`. */
export type CreateCommitteeInput = CreateOrgUnitInput

async function anchorExists(tx: PgTransaction, id: string): Promise<OrgUnit | null> {
  const rows = await tx<OrgUnit[]>`SELECT * FROM org_units WHERE id = ${id}::uuid`
  return rows[0] ?? null
}

/** Does the kernel model hold a unit for this committee id? A made one has the id as both ids; a backfilled one only as `app_unit_id`. */
async function kernelHasUnit(id: string): Promise<boolean> {
  return rosterRead({}, async (tx) => {
    const rows = (await tx`SELECT 1 FROM idt.org_unit WHERE org_unit_id = ${id}::uuid OR app_unit_id = ${id}::uuid LIMIT 1`) as unknown as unknown[]
    return rows.length > 0
  })
}

/** The name a root body takes when the plain one is taken: the first 8 characters of the committee id behind it. */
const taggedBodyName = (name: string, tag: string): string => `${name.slice(0, 188)} (${tag.replace(/-/g, '').slice(0, 8)})`

/** The body a new root committee is made in: one that an earlier, interrupted run left empty under this name, else a new one the kernel makes under `name`. */
type RootBodyPlan = { bodyId: string } | { name: string }

async function rootBodyPlan(input: { kindKey: string; name: string; tag: string }): Promise<RootBodyPlan> {
  const tagged = taggedBodyName(input.name, input.tag)
  const left = await rosterRead({}, async (tx) => {
    const rows = (await tx`
      SELECT b.body_id FROM idt.body b
       WHERE b.name IN (${input.name}, ${tagged}) AND b.kind_key = ${input.kindKey} AND b.state = 'active'
         AND NOT EXISTS (SELECT 1 FROM idt.org_unit u WHERE u.body_id = b.body_id)
       LIMIT 1`) as unknown as { body_id: string }[]
    return rows[0]?.body_id ?? null
  })
  if (left !== null) return { bodyId: left }
  // a body name is unique among the active bodies: a taken one takes the first 8 characters of the committee id behind it
  const taken = await rosterRead({}, async (tx) => ((await tx`SELECT 1 FROM idt.body WHERE lower(name) = lower(${input.name}) AND state = 'active' LIMIT 1`) as unknown as unknown[]).length > 0)
  return { name: taken ? tagged : input.name }
}

/** Phase C: the anchor of a committee the kernel refused, and its event. Own transaction, `structure` writer. */
async function removeAnchor(id: string): Promise<void> {
  await getDb().begin(async (tx) => {
    await withRosterWriteLock(tx, async (source) => {
      if (source === 'kernel') await setRosterWriter(tx, 'structure')
      // FOR UPDATE: a row the relay holds is waited for, so what is read afterwards is what the relay left (taken or not)
      const events = await tx<{ id: string; status: string }[]>`
        SELECT id, status FROM org_unit_event_outbox WHERE aggregate_id = ${id}::uuid AND event_type = 'upserted' FOR UPDATE`
      const pending = events.filter((e) => e.status === 'pending').map((e) => e.id)
      if (pending.length > 0) await tx`DELETE FROM org_unit_event_outbox WHERE id = ANY(${pending}::bigint[])`
      await tx`DELETE FROM org_units WHERE id = ${id}::uuid`
      // an event the relay already took (published, or failed with attempts behind it) was SEEN downstream: the removal is told as well
      if (events.some((e) => e.status !== 'pending')) await enqueueOrgUnitEvent(tx, { eventType: 'deleted', aggregateId: id, payload: { id } })
    })
  })
}

/** What the kernel step of createCommittee needs, read before the lock. */
interface CommitteePrep {
  /** the kernel already holds this committee: nothing to write */
  held: boolean
  bodyId: string | null
  parentOrgUnitId: string | null
  root: RootBodyPlan | null
}
const NOTHING_TO_WRITE: CommitteePrep = { held: true, bodyId: null, parentOrgUnitId: null, root: null }

/**
 * Makes a committee. `app`: the anchor insert (and `inAnchorTx`) in one transaction under the roster lock. `kernel`: phases A to C above.
 * Pass `data.id` to complete a committee an earlier call left in `outcome_unknown`.
 */
export async function createCommittee(data: CreateCommitteeInput, opts: CreateCommitteeOptions = {}): Promise<OrgUnit> {
  // A: the anchor, committed before the kernel is asked. The id is minted here (a v7) unless the caller hands one in again.
  let mode: 'app' | 'kernel' = 'app'
  let unit!: OrgUnit
  let inserted = false
  // a completion asks the kernel BEFORE the lock (the transaction that holds the roster lock asks the pool for no second connection); the cached
  // flag decides whether to ask, the lock below confirms the mode
  const kernelHolds = opts.completes && data.id !== undefined && (await getRollout('roster.source')) === 'kernel' ? await kernelHasUnit(data.id) : false
  await getDb().begin(async (tx) => {
    await withRosterWriteLock(tx, async (source) => {
      mode = source
      if (source === 'kernel') await setRosterWriter(tx, 'structure')
      if (opts.completes && source === 'app') data = { ...data, id: undefined as never }
      if (opts.completes && source === 'kernel') {
        const found = data.id === undefined ? null : await anchorExists(tx, data.id)
        if (!found) throw new RosterPortError('committee_id_unknown')
        if (kernelHolds) throw new RosterPortError('committee_exists')
        // the row is kept as it is, so a repeat that asks for another visibility is refused like one that asks for another name
        const differs = found.kind !== data.kind || found.name !== data.name || found.parent_id !== data.parentId || found.visibility !== data.visibility
        if (differs) throw new RosterPortError('committee_mismatch')
        unit = found
        return
      }
      const existing = data.id === undefined ? null : await anchorExists(tx, data.id)
      if (existing) {
        unit = existing
        return
      }
      // a kernel committee is minted as a v7 (the kernel's own ids are); in app mode the table's default id is what it always was
      const id = data.id ?? (source === 'kernel' ? ((await tx<{ id: string }[]>`SELECT uuidv7()::text AS id`)[0]!.id) : undefined)
      unit = await insertOrgUnitAnchor(tx, id === undefined ? data : { ...data, id })
      inserted = true
      await opts.inAnchorTx?.(tx, unit)
    })
  })
  if (mode === 'app') return unit
  const id = unit.id

  // B: the kernel. The shared lock is taken again; a customer rolled back to `app` meanwhile needs no kernel unit.
  try {
    await rosterWrite<void, CommitteePrep>(undefined, {
      app: async () => undefined,
      prepare: async () => {
        if (await kernelHasUnit(id)) return NOTHING_TO_WRITE // an earlier call of this run was answered late, or lost
        if (data.parentId === null) return { held: false, bodyId: null, parentOrgUnitId: null, root: await rootBodyPlan({ kindKey: bodyKindOf(data.kind), name: clampName(data.name), tag: id }) }
        const parent = await unitIdFor(data.parentId)
        if (parent === null) throw new RosterPortError('unit_not_in_kernel')
        return { held: false, bodyId: parent.bodyId, parentOrgUnitId: parent.orgUnitId, root: null }
      },
      kernel: async (kw, prep) => {
        if (prep.held) return
        const root = prep.root
        const bodyId = prep.bodyId ?? (root !== null && 'bodyId' in root ? root.bodyId : (await kw.createBody({ kindKey: bodyKindOf(data.kind), name: root !== null && 'name' in root ? root.name : clampName(data.name) })).id)
        await kw.createOrgUnit(bodyId, {
          kindKey: unitKindOf(data.kind),
          name: clampName(data.name),
          appUnitId: id,
          orgUnitId: id,
          ...(prep.parentOrgUnitId ? { parentOrgUnitId: prep.parentOrgUnitId } : {}),
        })
      },
    })
    return unit
  } catch (err) {
    if (err instanceof KernelWriteError && err.outcomeUnknown) {
      // the answer proves nothing: ask the kernel what it holds
      let held: boolean | null = null
      try {
        held = await kernelHasUnit(id)
      } catch {
        held = null
      }
      if (held === true) return unit
      throw new RosterPortError('outcome_unknown', { committeeId: id })
    }
    if (err instanceof KernelWriteError || err instanceof RosterPortError) {
      // a definite refusal of THIS call. It proves nothing about an earlier attempt of the same run (a repeat is how a lost answer is completed): ask what the kernel holds
      let held: boolean | null
      try {
        held = await kernelHasUnit(id)
      } catch {
        held = null
      }
      if (held === true) {
        // the kernel holds the unit (an earlier attempt landed, or the refusal came before the lookup could say so): the anchor stays whatever this call met.
        // Two answers can FOLLOW a write that was done: a 409 on a repeat is the first attempt's own write arriving late, and a 503 `unavailable` is
        // what the kernel says when its connection broke at the commit. For these the unit is the proof: the run is complete and the caller is not
        // told it failed (it would repeat without the id and make a second committee)
        if (err instanceof KernelWriteError && (err.code === 'conflict' || err.status === 503)) return unit
        throw err
      }
      if (held === null) {
        console.error('[unit-writer] the kernel could not be asked which unit it holds after a refusal; the anchor stays (code held_check_failed)')
        throw new RosterPortError('outcome_unknown', { committeeId: id })
      }
      // the kernel holds nothing. The anchor goes only when this call made it: an anchor of an earlier attempt may still be completed by it
      if (inserted) {
        try {
          await removeAnchor(id)
        } catch (cleanup) {
          console.error('[unit-writer] the anchor of a committee the kernel refused could not be removed (code anchor_cleanup_failed)', cleanup instanceof Error ? cleanup.name : '')
        }
      }
    }
    if (err instanceof KernelWriteError || err instanceof RosterPortError) throw err
    // anything else (a failed read of the model, say): the anchor is committed, so the caller is told which committee to complete
    console.error(`[unit-writer] the kernel step of a committee failed (code committee_incomplete, ${errorToken(err)}); the anchor stays`)
    if (await kernelHasUnit(id).catch(() => false)) return unit
    throw new RosterPortError('outcome_unknown', { committeeId: id })
  }
}

/**
 * Deletes a committee. `kernel`: the kernel archives the unit first (its live memberships and tenures end now), then the anchor is deleted
 * under the `structure` writer. The boards are cleaned up after the commit, as `deleteOrgUnit(id)` does.
 */
export async function deleteCommittee(id: string): Promise<void> {
  // app or kernel is decided once, behind the lock: in `app` mode the anchor goes in that same transaction
  let decided = 'kernel' as 'app' | 'kernel'
  await rosterWrite<void, { orgUnitId: string | null }>(undefined, {
    app: async (tx) => {
      decided = 'app'
      await deleteOrgUnitAnchor(tx, id)
    },
    prepare: async () => {
      const unit = await unitIdFor(id)
      if (unit === null) return { orgUnitId: null }
      const archived = await rosterRead({}, async (tx) => ((await tx`SELECT 1 FROM idt.org_unit WHERE org_unit_id = ${unit.orgUnitId}::uuid AND state <> 'active'`) as unknown as unknown[]).length > 0)
      return { orgUnitId: archived ? null : unit.orgUnitId }
    },
    kernel: async (kw, prep) => {
      if (prep.orgUnitId !== null) await kw.updateOrgUnit(prep.orgUnitId, { state: 'archived' })
    },
  })
  if (decided === 'kernel') {
    await getDb().begin(async (tx) => {
      await withRosterWriteLock(tx, async (source) => {
        // the flag moved back to `app` after the archive: the anchor is not deleted on a decision that no longer holds
        if (source !== 'kernel') throw new RosterPortError('roster_frozen')
        await setRosterWriter(tx, 'structure')
        await deleteOrgUnitAnchor(tx, id)
      })
    })
  }
  await deleteBoardsAfterCommit(id)
}

/**
 * Renames and/or moves a committee in the kernel model (user management, U10b): the FIRST half of the committee PATCH; the second half is the
 * mirror (`updateOrgUnitProvisioned`: the anchor row and the provisioning event). `app`: nothing to do for a rename (the mirror is the whole
 * write), a move is refused (`roster_not_cut_over`: the parent change is an ability of kernel mode).
 *
 * Refused before the kernel is asked, with a stable code each: `org_unit_cycle` (the new parent is the unit or one of its descendants),
 * `parent_other_body` (the kernel's parent key is (parent, body): a unit moves inside its body only), `unit_not_in_kernel`. A root (`parentId: null`)
 * is refused for a unit that has a parent: it would need a body of its own (`parent_root_not_supported`). The kernel keeps what it already holds: a
 * repeat of a PATCH whose mirror write failed finds the kernel done (name and parent equal) and asks it nothing, so the repeat completes the mirror.
 * Resolves the source the fence decided on (read fresh inside the lock): `kernel` means the kernel model holds the new name and parent now.
 */
export async function renameOrMoveCommittee(unitId: string, patch: { name?: string; parentId?: string | null }): Promise<'app' | 'kernel'> {
  let decided: 'app' | 'kernel' = 'kernel'
  type Prep = { orgUnitId: string; name?: string; parentOrgUnitId?: string | null } | null
  await rosterWrite<void, Prep>(undefined, {
    app: async () => {
      if (patch.parentId !== undefined) throw new RosterPortError('roster_not_cut_over')
      decided = 'app'
    },
    prepare: async () => {
      const unit = await unitIdFor(unitId)
      if (unit === null) throw new RosterPortError('unit_not_in_kernel')
      let parentOrgUnitId: string | null | undefined
      if (patch.parentId !== undefined && patch.parentId !== null) {
        const parent = await unitIdFor(patch.parentId)
        if (parent === null) throw new RosterPortError('unit_not_in_kernel')
        if (parent.bodyId !== unit.bodyId) throw new RosterPortError('parent_other_body')
        const cycle = await rosterRead({}, async (tx) => ((await tx`
          WITH RECURSIVE up (org_unit_id, parent_org_unit_id) AS (
            SELECT org_unit_id, parent_org_unit_id FROM idt.org_unit WHERE org_unit_id = ${parent.orgUnitId}::uuid
            UNION
            SELECT u.org_unit_id, u.parent_org_unit_id FROM idt.org_unit u JOIN up ON u.org_unit_id = up.parent_org_unit_id)
          SELECT 1 FROM up WHERE org_unit_id = ${unit.orgUnitId}::uuid LIMIT 1`) as unknown as unknown[]).length > 0)
        if (cycle) throw new RosterPortError('org_unit_cycle')
        parentOrgUnitId = parent.orgUnitId
      }
      const held = await rosterRead({}, async (tx) => ((await tx`SELECT name, parent_org_unit_id::text AS parent FROM idt.org_unit WHERE org_unit_id = ${unit.orgUnitId}::uuid`) as unknown as { name: string; parent: string | null }[])[0]!)
      if (patch.parentId === null && held.parent !== null) throw new RosterPortError('parent_root_not_supported')
      const name = patch.name === undefined ? undefined : clampName(patch.name)
      const nameChanges = name !== undefined && name !== held.name
      const parentChanges = parentOrgUnitId !== undefined && parentOrgUnitId !== held.parent
      if (!nameChanges && !parentChanges) return null
      return { orgUnitId: unit.orgUnitId, ...(nameChanges ? { name } : {}), ...(parentChanges ? { parentOrgUnitId } : {}) }
    },
    kernel: async (kw, prep) => {
      if (prep === null) return
      await kw.updateOrgUnit(prep.orgUnitId, { ...(prep.name !== undefined ? { name: prep.name } : {}), ...(prep.parentOrgUnitId !== undefined ? { parentOrgUnitId: prep.parentOrgUnitId } : {}) })
    },
  })
  return decided
}

/** What a committee delete in kernel mode needs from the kernel model, read BEFORE the transaction that holds the unit row. */
export interface KernelDeletePrep {
  /** the kernel unit to archive, or null when there is nothing to archive (the model has no such unit, or it is archived already) */
  orgUnitId: string | null
  /** the people the archive ends or withdraws (an open or future membership or tenure): the subjects whose external access has to follow */
  subjects: string[]
}

export async function prepareKernelDelete(appUnitId: string): Promise<KernelDeletePrep> {
  const unit = await unitIdFor(appUnitId)
  if (unit === null) return { orgUnitId: null, subjects: [] }
  return rosterRead({}, async (tx) => {
    const state = ((await tx`SELECT state FROM idt.org_unit WHERE org_unit_id = ${unit.orgUnitId}::uuid`) as unknown as { state: string }[])[0]?.state
    const rows = (await tx`
      SELECT DISTINCT p.idp_subject AS subject FROM idt.person p
       WHERE p.idp_subject IS NOT NULL AND (
         EXISTS (SELECT 1 FROM idt.membership m WHERE m.person_id = p.person_id AND m.org_unit_id = ${unit.orgUnitId}::uuid
                   AND (m.ended_at IS NULL OR m.ended_at > now()) AND (m.valid_until IS NULL OR m.valid_until >= current_date))
         OR EXISTS (SELECT 1 FROM idt.tenure t JOIN idt.seat s ON s.seat_id = t.seat_id WHERE t.person_id = p.person_id AND s.org_unit_id = ${unit.orgUnitId}::uuid
                   AND (t.ended_at IS NULL OR t.ended_at > now()) AND (t.ended_on IS NULL OR t.ended_on >= current_date)))`) as unknown as { subject: string }[]
    return { orgUnitId: state === 'active' ? unit.orgUnitId : null, subjects: rows.map((r) => r.subject) }
  })
}

/**
 * The kernel archive of the delete (user management, U10b), run INSIDE the delete transaction that holds the unit row and the shared roster lock.
 * The kernel is asked as the signed-in person: its own authorizer, the fresh login and the last-council-admin guard decide, and a refusal
 * propagates (KernelWriteError) so the transaction rolls back and nothing outside the database has happened. Nothing is read through a pool here.
 */
export async function archiveCommitteeInKernel(prep: KernelDeletePrep): Promise<void> {
  if (prep.orgUnitId === null) return
  await kernelWrites().updateOrgUnit(prep.orgUnitId, { state: 'archived' })
}

/**
 * What an ordinary member of a GROUP may do (amendment A14): the kernel writes and re-derives it in one transaction. The kernel writes no audit
 * entries, so the change is recorded here once it answered. `null` is the default (the member bundle). Kernel mode only.
 * Resolves false when the change was made and its audit entry could not be written (the caller says so in its answer), else true.
 */
export async function setGroupMemberRole(unitId: string, memberRoleKey: string | null): Promise<boolean> {
  let audit = false
  await rosterWrite<void, { orgUnitId: string }>(undefined, {
    app: async () => {
      throw new RosterPortError('roster_not_cut_over')
    },
    prepare: async () => {
      const unit = await unitIdFor(unitId)
      if (unit === null) throw new RosterPortError('unit_not_in_kernel')
      return { orgUnitId: unit.orgUnitId }
    },
    kernel: async (kw, prep) => {
      await kw.updateOrgUnit(prep.orgUnitId, { memberRoleKey })
      audit = true
    },
  })
  if (!audit) return true
  const actor = actorSubject()
  if (actor === null) {
    console.error('[unit-writer] no actor for the audit entry org_unit.member_role (code audit_no_actor)')
    return false
  }
  try {
    await portDeps.audit({ userId: actor, field: 'org_unit.member_role', oldValue: null, newValue: `${unitId}:${memberRoleKey ?? 'none'}:ok` })
  } catch (err) {
    console.error(`[unit-writer] the audit entry org_unit.member_role could not be written (code audit_failed, ${errorToken(err)}); the change stands`)
    return false
  }
  return true
}
