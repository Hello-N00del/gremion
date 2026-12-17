// The structure writes of the jobs that have no signed-in person (user management, U14): the seed of a blueprint, the seed of a vertical and
// the member import. In `app` mode they keep writing today's tables; in `kernel` mode the app tables and the kernel model (`idt.*`) are ONE database,
// so one transaction writes both halves:
//
//   * a committee is the ANCHOR row (`org_units`, with its outbox event and whatever the caller pairs with it: the provisioning ledger rows) AND the
//     `idt.org_unit` (and, for a root, its `idt.body`) with the SAME id, in one transaction. Nothing can see the anchor without its unit, and there is no
//     "refused afterwards, remove the anchor" step as in createCommittee (which has to ask a service).
//   * an office is an `idt.seat` (with its own bundle role `ofc_<12 hex>`, a random key: a UUIDv7 prefix is a clock and two offices made in one
//     millisecond would share it),
//   * a member is a person plus a membership, written if absent (placeMemberIfAbsent: never changes a row that exists, never reactivates).
//
// EVERY transaction here (withStructureTx) names the customer (RLS and the derived-grant triggers need it), takes the SHARED roster lock, reads the
// source FRESH behind it and, in kernel mode, names itself the `structure` writer, which is the only thing the freeze trigger lets through for an
// anchor insert. Everything a caller has to look up (Keycloak, the idt rows it must know first) is looked up BEFORE withStructureTx: the transaction
// holds one pool connection and opens no second one.
import { randomBytes } from 'node:crypto'
import { insertOrgUnitAnchor, type CreateOrgUnitInput, type OrgUnit } from '$lib/server/governance/org-units-db'
import type { RosterSource } from '$lib/server/rollout'
import { setRosterWriter, withRosterWriteLock } from './cutover-lock'
import { bodyKindOf, clampName, fillModeOf, graceDaysOf, planMembership, unitKindOf, type ParticipationKind } from './mapping'
import { kernelWrite, systemWriter, type KernelTx, type KernelWriteOptions, type PlaceOutcome } from './system-writer'

/** The roster of this customer is in the kernel model, but the committee the call names has no unit there (it was never backfilled). */
export class StructureError extends Error {
  override name = 'StructureError'
  constructor(
    readonly code: 'unit_not_in_kernel' | 'person_name_missing',
    message: string,
  ) {
    super(message)
  }
}

/**
 * One transaction under the shared roster lock. `fn` gets the source as it is NOW (read behind the lock). In kernel mode the session is the
 * `structure` writer. A running cutover refuses it in `app` mode (503 semantics: RosterLockError), as every roster write is.
 */
export async function withStructureTx<T>(fn: (tx: KernelTx, source: RosterSource) => Promise<T>, opts: KernelWriteOptions = {}): Promise<T> {
  return kernelWrite(
    (tx) =>
      withRosterWriteLock(tx, async (source) => {
        if (source === 'kernel') await setRosterWriter(tx, 'structure')
        return fn(tx, source)
      }),
    opts,
  )
}

export interface UnitRef {
  bodyId: string
  orgUnitId: string
}

/** The kernel unit (and its body) of a committee anchor id, or null. */
export async function unitRefIn(tx: KernelTx, appUnitId: string): Promise<UnitRef | null> {
  const rows = (await tx`SELECT body_id::text AS body_id, org_unit_id::text AS org_unit_id FROM idt.org_unit WHERE app_unit_id = ${appUnitId}::uuid AND state = 'active'`) as unknown as { body_id: string; org_unit_id: string }[]
  return rows[0] ? { bodyId: rows[0].body_id, orgUnitId: rows[0].org_unit_id } : null
}

/**
 * Kernel mode: the anchor and the kernel unit of one new committee, with the id the anchor takes (a UUIDv7) as `org_units.id`, `idt.org_unit.org_unit_id`
 * and `app_unit_id`. A root committee makes its body. The caller holds the roster lock and is the `structure` writer (withStructureTx).
 */
export async function createUnitIn(tx: KernelTx, data: CreateOrgUnitInput): Promise<OrgUnit> {
  let parent: UnitRef | null = null
  if (data.parentId !== null) {
    parent = await unitRefIn(tx, data.parentId)
    if (parent === null) throw new StructureError('unit_not_in_kernel', 'the parent committee has no unit in the kernel model')
  }
  const id = data.id ?? ((await tx`SELECT uuidv7()::text AS id`) as unknown as { id: string }[])[0]!.id
  const unit = await insertOrgUnitAnchor(tx, { ...data, id })
  const w = systemWriter(tx)
  const name = clampName(data.name)
  const bodyId = parent?.bodyId ?? (await w.ensureBody({ appRootId: id, kindKey: bodyKindOf(data.kind), name }))
  await w.ensureOrgUnit({ appUnitId: id, orgUnitId: id, bodyId, parentOrgUnitId: parent?.orgUnitId ?? null, kindKey: unitKindOf(data.kind), name })
  return unit
}

/**
 * One new committee. `app`: the anchor insert, as createOrgUnit does it. `kernel`: createUnitIn. Either way `inAnchorTx` (the provisioning ledger
 * rows) runs on the same transaction.
 */
export async function createUnit(data: CreateOrgUnitInput, inAnchorTx?: (tx: KernelTx, unit: OrgUnit) => Promise<void>, opts: KernelWriteOptions = {}): Promise<OrgUnit> {
  return withStructureTx(async (tx, source) => {
    const unit = source === 'kernel' ? await createUnitIn(tx, data) : await insertOrgUnitAnchor(tx, data)
    await inAnchorTx?.(tx, unit)
    return unit
  }, opts)
}

// ---- offices ------------------------------------------------------------------------------------------------------

/** The key of the bundle role of an office made without a legacy seat: `ofc_` and 12 random hex characters. */
export const newOfficeRoleKey = (): string => `ofc_${randomBytes(6).toString('hex')}`

export interface OfficeInput {
  /** the committee anchor id */
  appUnitId: string
  title: string
  electionMethod: 'helios' | 'poll' | 'manual'
  gracePeriodDays: number
}

/** The office of the committee with this title (an active one), made when absent. Idempotent: a repeat finds it. */
export async function ensureOfficeIn(tx: KernelTx, i: OfficeInput): Promise<{ seatId: string; created: boolean }> {
  const unit = await unitRefIn(tx, i.appUnitId)
  if (unit === null) throw new StructureError('unit_not_in_kernel', 'the committee has no unit in the kernel model')
  const title = clampName(i.title)
  const found = (await tx`
    SELECT seat_id::text AS seat_id FROM idt.seat
     WHERE org_unit_id = ${unit.orgUnitId}::uuid AND seat_kind = 'office' AND state = 'active' AND title = ${title} ORDER BY created_at, seat_id LIMIT 1`) as unknown as { seat_id: string }[]
  if (found[0]) return { seatId: found[0].seat_id, created: false }
  const made = await systemWriter(tx).upsertSeat({
    appSeatId: null,
    bodyId: unit.bodyId,
    unitId: unit.orgUnitId,
    title,
    fillMode: fillModeOf(i.electionMethod),
    graceDays: graceDaysOf(i.gracePeriodDays).value,
    roleKey: newOfficeRoleKey(),
  })
  return { seatId: made.seatId, created: made.created }
}

// ---- people -------------------------------------------------------------------------------------------------------

export interface PersonInput {
  /** the Keycloak subject */
  sub: string
  name: string
  email: string
  /** false = the account is switched off */
  enabled: boolean
}

/** The database's current day, as YYYY-MM-DD. */
export async function todayIn(tx: KernelTx): Promise<string> {
  return ((await tx`SELECT current_date::text AS today`) as unknown as { today: string }[])[0]!.today
}

export interface PlaceInput {
  /** the committee anchor id */
  appUnitId: string
  person: PersonInput
  membershipType: string
  voting: boolean
  /** YYYY-MM-DD; absent = today */
  termStart?: string | null
}

export type PlaceResult = { outcome: PlaceOutcome | 'account_disabled'; personId: string | null; membershipId: string | null }

/**
 * Places one person in one committee, if absent. The person is made when there is none (never for a switched-off account: an account that is off
 * is not placed by a job). Kind and voting follow the backfill's rule (mapping.ts planMembership, the one table). The term end is not applied: no
 * legacy read ever applied one (plan, backfill rules).
 */
export async function placeMemberIn(tx: KernelTx, i: PlaceInput): Promise<PlaceResult> {
  const unit = await unitRefIn(tx, i.appUnitId)
  if (unit === null) throw new StructureError('unit_not_in_kernel', 'the committee has no unit in the kernel model')
  const w = systemWriter(tx)
  const existing = (await tx`SELECT person_id::text AS person_id FROM idt.person WHERE idp_subject = ${i.person.sub}`) as unknown as { person_id: string }[]
  if (existing[0] === undefined && !i.person.enabled) return { outcome: 'account_disabled', personId: null, membershipId: null }
  const personId = existing[0]?.person_id ?? (await w.ensurePerson(i.person.sub, { name: i.person.name, email: i.person.email }))
  const today = await todayIn(tx)
  const plan = planMembership(
    { org_unit_id: i.appUnitId, user_keycloak_id: i.person.sub, membership_type: i.membershipType, voting: i.voting, term_start: i.termStart ?? null, term_end: null, joined_on: today },
    today,
  )
  const r = await w.placeMemberIfAbsent({ bodyId: unit.bodyId, unitId: unit.orgUnitId, personId, kind: plan.kind as ParticipationKind, voting: plan.voting, validFrom: plan.validFrom })
  return { outcome: r.outcome, personId, membershipId: r.membershipId }
}
