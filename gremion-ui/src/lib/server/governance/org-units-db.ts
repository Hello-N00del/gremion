// src/lib/server/governance/org-units-db.ts
//
// WP-Write Task 21: createOrgUnit / updateOrgUnit / deleteOrgUnit / getOrgUnit
// now accept an optional first-arg PgTransaction so a sub-org write
// service can pair org_unit + finance_unit changes atomically. Reads keep
// the old single-arg signature for the 38 existing callers; the three
// writes carry a second overload with `tx` as the leading parameter,
// matching the finance reference repo (finance-unit-db.ts).
//
// P0.3a: the atomic provisioning enqueue (org_unit INSERT + provisioning_resources
// 'pending' rows in one BEGIN/COMMIT) lives at the three creator ROUTES, not
// here. The ONE side effect these writes carry is the org-unit EVENT outbox row
// (org_unit_event_outbox, see ./org-unit-event-outbox): createOrgUnit /
// updateOrgUnit / deleteOrgUnit enqueue it on the SAME runner as the org_units
// DML, so the two always commit or roll back together. With a caller-supplied tx
// that is the caller's transaction; the pool overloads open their own (see
// withWriteTx), so a failed enqueue never leaves a committed write with no event.
// It is a no-op when NATS_URL is unset. The relay (./register.server) publishes it
// so the finance org_unit_mirror stays in sync.
import { getDb } from '../db'
import { getRollout } from '../rollout'
import {
  kernelIsMemberOf,
  kernelListOrgUnitMembers,
  kernelListOrgUnitMembersMany,
  kernelMemberCounts,
  kernelOrgUnitIdsForUser,
  kernelOrgUnitIdsForUsers,
  kernelOrgUnitIdsWithOfficesForUser,
} from '../roster/read'
import { getDataProvider } from '$lib/server/modules/runtime-registry'
import { getRunner as genericGetRunner, unpackTxArgs, type PgTransaction, type SqlRunner } from '$lib/server/db/tx'
import { loadOrgSchema, type OrgSchema } from './org-schema'
import { enqueueOrgUnitEvent, type OrgUnitEventInput } from './org-unit-event-outbox'
import { portAddMember, portAddMemberIfAbsent, portAnchorWrite, portRemoveMember } from '../roster/kernel-port'

/** Governance-pool-defaulting runner (was reverse-imported from finance, P0.1).
 *  getDb is passed as a factory to preserve the lazy `tx ?? pool()` short-circuit. */
const getRunner = (tx: PgTransaction | undefined) => genericGetRunner(tx, getDb)

/** Run an org_units write together with its event outbox row. With a caller tx the
 *  body runs on it (co-commits with the caller's other work). Without one the pool
 *  overloads must not run the DML and the enqueue as two autocommit statements - a
 *  failed enqueue would leave a committed change and no outbox row for anything
 *  downstream to detect - so the body runs on a transaction of its own. */
async function withWriteTx<T>(
  tx: PgTransaction | undefined,
  body: (sql: SqlRunner) => Promise<T>
): Promise<T> {
  if (tx) return body(tx)
  return (await getDb().begin((own) => body(own))) as T
}

/** Tenant kind key — per-tenant catalog, no longer a closed union (P2.2). */
export type OrgUnitKind = string
export type MembershipType = 'elected' | 'unelected' | 'employee'

export interface OrgUnit {
  readonly id: string
  readonly parent_id: string | null
  readonly kind: OrgUnitKind
  readonly name: string
  readonly description: string | null
  readonly child_term: string | null
  /** P2.2 (#202, D-KL): per-unit display-label override; NULL → catalog label. */
  readonly kind_label: string | null
  /** P2.2 (#202, §3.5(d)): beratend vs beschließend. */
  readonly authority: 'advisory' | 'deciding'
  readonly visibility: 'all_members' | 'committee_only'
  readonly wants_matrix_room: boolean
  readonly wants_nextcloud_folder: boolean
  readonly created_at: Date
}

export interface OrgUnitMember {
  readonly id: string
  readonly org_unit_id: string
  readonly user_keycloak_id: string
  readonly membership_type: MembershipType
  readonly term_start: Date | null
  readonly term_end: Date | null
  /** P2.2 (#202, §3.5(d)): sachkundige Bürger sit without a vote. */
  readonly voting: boolean
  readonly joined_at: Date
}

export async function listOrgUnits(): Promise<readonly OrgUnit[]> {
  return getDb()<OrgUnit[]>`SELECT * FROM org_units ORDER BY name`
}

export async function getOrgUnit(id: string): Promise<OrgUnit | null>
export async function getOrgUnit(tx: PgTransaction, id: string): Promise<OrgUnit | null>
export async function getOrgUnit(
  txOrId: PgTransaction | string, maybeId?: string
): Promise<OrgUnit | null> {
  const tx = typeof txOrId === 'function' ? (txOrId as PgTransaction) : undefined
  const id = typeof txOrId === 'function' ? (maybeId as string) : (txOrId as string)
  const sql = getRunner(tx)
  const rows = await sql<OrgUnit[]>`SELECT * FROM org_units WHERE id = ${id}`
  return rows[0] ?? null
}

export async function getChildOrgUnits(parentId: string): Promise<readonly OrgUnit[]> {
  return getDb()<OrgUnit[]>`SELECT * FROM org_units WHERE parent_id = ${parentId} ORDER BY name`
}

/** The 'upserted' event for an org_units row: the snapshot the finance mirror needs. */
function upsertedEvent(u: Pick<OrgUnit, 'id' | 'name' | 'kind' | 'parent_id'>): OrgUnitEventInput {
  return {
    eventType: 'upserted',
    aggregateId: u.id,
    payload: { id: u.id, name: u.name, kind: u.kind, parent_id: u.parent_id },
  }
}

export interface CreateOrgUnitInput {
  /** The id of the anchor row, when the caller minted it (a new committee: org_units.id equals the kernel's org_unit_id and app_unit_id). Default: the table's own. */
  id?: string
  name: string
  description: string | null
  parentId: string | null
  kind: OrgUnitKind
  visibility: 'all_members' | 'committee_only'
  wantsMatrixRoom: boolean
  wantsNextcloudFolder: boolean
  // WI-3: optional so the 40+ existing callers compile unchanged; only the
  // seeder and the tree-admin endpoint set a real value. Defaults to NULL.
  childTerm?: string | null
  // P2.2 (#202, D-KL): per-unit display-label override; NULL → catalog label.
  kindLabel?: string | null
  // P2.2 (#202, §3.5(d)): beratend vs beschließend; defaults to 'deciding'.
  authority?: 'advisory' | 'deciding'
}

/**
 * The anchor insert, WITHOUT the write fence: INSERT (+ the co-committed event outbox row) on `tx`. Only the committee writer
 * (roster/unit-writer.ts createCommittee) calls it directly, inside its own transaction that holds the roster lock and names itself the
 * `structure` writer. Everyone else goes through createOrgUnit.
 */
export async function insertOrgUnitAnchor(tx: PgTransaction | undefined, data: CreateOrgUnitInput): Promise<OrgUnit> {
  // Atomicity of INSERT + enqueueResources in one BEGIN/COMMIT is the responsibility of each
  // creator route, not this DB helper.
  return withWriteTx(tx, async (sql) => {
    const rows = await sql<OrgUnit[]>`
      INSERT INTO org_units
        (${data.id === undefined ? sql`` : sql`id, `}name, description, parent_id, kind, visibility, wants_matrix_room, wants_nextcloud_folder, child_term, kind_label, authority)
      VALUES
        (${data.id === undefined ? sql`` : sql`${data.id}::uuid, `}${data.name}, ${data.description}, ${data.parentId}, ${data.kind},
         ${data.visibility}, ${data.wantsMatrixRoom}, ${data.wantsNextcloudFolder}, ${data.childTerm ?? null},
         ${data.kindLabel ?? null}, ${data.authority ?? 'deciding'})
      RETURNING *`
    const created = rows[0]!
    // Same runner as the INSERT: the mirror-resync event co-commits (no-op without NATS_URL).
    await enqueueOrgUnitEvent(sql, upsertedEvent(created))
    return created
  })
}

/**
 * Makes an anchor row on its own, behind the write fence: `app` mode takes the shared roster lock (a running cutover refuses it, 503) and inserts.
 * In `kernel` mode an anchor alone is wrong - the unit would have no `idt.org_unit` and the port would skip it silently - so it is refused with
 * `use_create_committee`: a new committee is made by createCommittee (roster/unit-writer.ts), which makes both.
 */
export async function createOrgUnit(data: CreateOrgUnitInput): Promise<OrgUnit>
export async function createOrgUnit(tx: PgTransaction, data: CreateOrgUnitInput): Promise<OrgUnit>
export async function createOrgUnit(
  txOrData: PgTransaction | CreateOrgUnitInput, maybeData?: CreateOrgUnitInput
): Promise<OrgUnit> {
  const { tx, data } = unpackTxArgs<CreateOrgUnitInput>(txOrData, maybeData)
  return portAnchorWrite(tx, 'use_create_committee', (t) => insertOrgUnitAnchor(t, data))
}

export interface UpdateOrgUnitPatch {
  name?: string
  description?: string | null
  visibility?: 'all_members' | 'committee_only'
  childTerm?: string | null
  /**
   * The parent of the unit: undefined leaves it, a unit id moves the unit under it, null makes it a root. Written ONLY by the
   * mirror writer (updateOrgUnitProvisioned) after the kernel model already holds the move. A move that would put a unit
   * under itself or under one of its own descendants is refused (OrgUnitCycleError) and nothing is written.
   */
  parentId?: string | null
}

/** The parent of a unit would be the unit itself or one of its descendants: the tree would no longer be a tree. */
export class OrgUnitCycleError extends Error {
  readonly code = 'org_unit_cycle'
  constructor(readonly unitId: string, readonly parentId: string) {
    super(`org unit ${unitId} cannot be placed under ${parentId}: that is itself or one of its own descendants`)
    this.name = 'OrgUnitCycleError'
  }
}

/** hashtextextended of this literal is the advisory key that orders every move of a unit in the tree (one customer per database). */
const ORG_UNIT_TREE_LOCK = 'gremion:org-unit-tree'

/**
 * Refuses a move that closes a cycle. The database refuses none (parent_id is a plain foreign key), so the walk is here:
 * from the new parent up to the root, the unit must not be met. The transaction first takes an advisory lock that every
 * move takes, so two moves that are each fine alone (A under B, B under A) are ordered and the second one sees the first.
 * The walk is a UNION (distinct rows), so it ends even over a cycle that is already in the data.
 */
async function assertNoParentCycle(sql: SqlRunner, id: string, parentId: string): Promise<void> {
  if (parentId === id) throw new OrgUnitCycleError(id, parentId)
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${ORG_UNIT_TREE_LOCK}, 0))`
  const hit = await sql`
    WITH RECURSIVE up(id, parent_id) AS (
      SELECT id, parent_id FROM org_units WHERE id = ${parentId}
      UNION
      SELECT o.id, o.parent_id FROM org_units o JOIN up ON o.id = up.parent_id
    )
    SELECT 1 FROM up WHERE id = ${id} LIMIT 1`
  if (hit.length > 0) throw new OrgUnitCycleError(id, parentId)
}

export async function updateOrgUnit(id: string, data: UpdateOrgUnitPatch): Promise<OrgUnit | null>
export async function updateOrgUnit(tx: PgTransaction, id: string, data: UpdateOrgUnitPatch): Promise<OrgUnit | null>
export async function updateOrgUnit(
  txOrId: PgTransaction | string,
  idOrData: string | UpdateOrgUnitPatch,
  maybeData?: UpdateOrgUnitPatch
): Promise<OrgUnit | null> {
  let tx: PgTransaction | undefined
  let id: string
  let data: UpdateOrgUnitPatch
  if (typeof txOrId === 'function') {
    tx = txOrId as PgTransaction
    id = idOrData as string
    data = maybeData as UpdateOrgUnitPatch
  } else {
    id = txOrId as string
    data = idOrData as UpdateOrgUnitPatch
  }
  return withWriteTx(tx, async (sql) => {
    // parent_id is named in the SET list only when the patch carries it: a patch without name and parentId (description,
    // visibility, child term) leaves the mirror columns alone and passes the freeze in both modes without any setting
    if (data.parentId) await assertNoParentCycle(sql, id, data.parentId)
    const rows = await sql<OrgUnit[]>`
      UPDATE org_units SET
        name = COALESCE(${data.name ?? null}, name),
        description = ${data.description !== undefined ? data.description : sql`description`},
        child_term = ${data.childTerm !== undefined ? data.childTerm : sql`child_term`},
        visibility = COALESCE(${data.visibility ?? null}, visibility)
        ${data.parentId !== undefined ? sql`, parent_id = ${data.parentId}` : sql``}
      WHERE id = ${id}
      RETURNING *`
    const updated = rows[0] ?? null
    // The fresh snapshot, only when a row matched (no-op without NATS_URL).
    if (updated !== null) await enqueueOrgUnitEvent(sql, upsertedEvent(updated))
    return updated
  })
}

/** FLOW-MSG-001 (TASK-009 lane B): flips one subsystem's `wants_*` flag. Always called
 *  inside the caller's tx — attachSubsystem/releaseSubsystem co-commit this with the
 *  ledger enqueue/detach so the flag and the row never drift apart. `UpdateOrgUnitPatch`
 *  intentionally does not carry `wants_*` (it is a request-shaped patch; this is an
 *  internal provisioning primitive), so this stays a standalone function. Only two
 *  literal branches — no dynamic identifier building, no injection surface. */
export async function setSubsystemWanted(
  tx: PgTransaction, id: string, subsystem: 'matrix' | 'nextcloud', wanted: boolean
): Promise<void> {
  if (subsystem === 'matrix') {
    await tx`UPDATE org_units SET wants_matrix_room = ${wanted} WHERE id = ${id}`
  } else {
    await tx`UPDATE org_units SET wants_nextcloud_folder = ${wanted} WHERE id = ${id}`
  }
}

/**
 * After the org unit's own transaction committed: remove its boards from the board module's own
 * database. While a customer's boards live in the kernel tables the database cascade
 * (board.org_unit_id ON DELETE CASCADE, migration 0034) does it and the provider answers `not-due`; in the
 * module database nothing cascades, so the board module is asked through the runtime-registry seam (the
 * kernel never imports module code). The org unit is gone either way, so a failure never fails the delete:
 *   - a thrown failure is logged as an error class;
 *   - `deferred` (the board database is blocked, for instance while the module is switched off) is logged as
 *     a warning, so the cleanup that did not happen is visible.
 * The log carries a count or an error class, never an id or a name.
 */
export async function deleteBoardsAfterCommit(orgUnitId: string): Promise<void> {
  const provider = getDataProvider('board:delete-org-unit-boards')
  if (!provider) return
  try {
    const result = await provider(orgUnitId)
    if (result.status === 'deleted' && result.boards > 0) {
      console.info(`[org-units] boards of a deleted org unit removed from the board database: ${result.boards}`)
    } else if (result.status === 'deferred') {
      console.warn(
        '[org-units] the board database is not reachable (the board module is switched off): the boards of a deleted org unit stay there until they are cleaned up',
      )
    }
  } catch (err) {
    const cls = err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(err.name) ? err.name : 'Error'
    console.error(
      `[org-units] the boards of a deleted org unit could not be removed from the board database (${cls}); they stay there until they are cleaned up`,
    )
  }
}

/** The anchor delete (+ the tombstone event), WITHOUT the write fence: on `tx`, or on a transaction of its own. See deleteCommittee. */
export async function deleteOrgUnitAnchor(tx: PgTransaction | undefined, id: string): Promise<void> {
  await withWriteTx(tx, async (sql) => {
    const deleted = await sql<{ id: string }[]>`DELETE FROM org_units WHERE id = ${id} RETURNING id`
    // The tombstone, only when a row was actually deleted (no-op without NATS_URL).
    if (deleted.length > 0) {
      await enqueueOrgUnitEvent(sql, { eventType: 'deleted', aggregateId: id, payload: { id } })
    }
  })
}

/**
 * Delete an org unit's anchor row, behind the write fence (`app` mode: the shared roster lock, a running cutover refuses it).
 *
 * `deleteOrgUnit(id)` opens its own transaction and, AFTER that commits, asks the board module to remove
 * the org unit's boards from its own database (deleteBoardsAfterCommit). `deleteOrgUnit(tx, id)` runs
 * inside the CALLER's transaction and NEVER makes that call: the caller may still roll back, and a call
 * made before the commit would delete the boards of an org unit that survives. A caller of the tx form
 * that needs the boards gone is responsible for the call after its own commit.
 *
 * In `kernel` mode the anchor alone must not go: a committee made after the cutover has no legacy rows for the freeze to stop, and its
 * `idt.org_unit` would stay live without an anchor. It is refused with `use_delete_committee` (deleteCommittee archives the kernel unit first).
 */
export async function deleteOrgUnit(id: string): Promise<void>
export async function deleteOrgUnit(tx: PgTransaction, id: string): Promise<void>
export async function deleteOrgUnit(
  txOrId: PgTransaction | string, maybeId?: string
): Promise<void> {
  const tx = typeof txOrId === 'function' ? (txOrId as PgTransaction) : undefined
  const id = typeof txOrId === 'function' ? (maybeId as string) : (txOrId as string)
  await portAnchorWrite(tx, 'use_delete_committee', (t) => deleteOrgUnitAnchor(t, id))
  // Own transaction only, and only after it committed. Asked even when no row matched: the leaf delete is
  // idempotent, and an id that the kernel no longer knows may still have boards in the module database.
  if (!tx) await deleteBoardsAfterCommit(id)
}

// The READ side of the roster is a port (user management, U6): per call `roster.source` selects the legacy
// tables (`app`) or the kernel model (`kernel`, roster/read.ts). Same names, same parameters, same legacy ids.
const rosterFromKernel = async (): Promise<boolean> => (await getRollout('roster.source')) === 'kernel'

export async function listOrgUnitMembers(orgUnitId: string): Promise<readonly OrgUnitMember[]> {
  if (await rosterFromKernel()) return kernelListOrgUnitMembers(orgUnitId)
  return getDb()<OrgUnitMember[]>`
    SELECT * FROM org_unit_members WHERE org_unit_id = ${orgUnitId} ORDER BY joined_at`
}

/**
 * The members of many units in ONE read (a page that lists committees asked 1 + N times before). Every requested unit has an entry, empty when
 * it has nobody. Same rows as listOrgUnitMembers per unit.
 */
export async function listOrgUnitMembersForUnits(orgUnitIds: readonly string[]): Promise<ReadonlyMap<string, readonly OrgUnitMember[]>> {
  if (orgUnitIds.length === 0) return new Map()
  if (await rosterFromKernel()) return kernelListOrgUnitMembersMany(orgUnitIds)
  const byUnit = new Map<string, OrgUnitMember[]>(orgUnitIds.map((id) => [id, []]))
  const rows = await getDb()<OrgUnitMember[]>`
    SELECT * FROM org_unit_members WHERE org_unit_id = ANY(${[...orgUnitIds]}::uuid[]) ORDER BY joined_at`
  for (const r of rows) byUnit.get(r.org_unit_id)?.push(r)
  return byUnit
}

export interface AddOrgUnitMemberData {
  orgUnitId: string
  userKeycloakId: string
  membershipType: MembershipType
  termStart: string | null
  termEnd: string | null
  /** P2.2 (#202, §3.5(d)): sachkundige Bürger sit without a vote; defaults to true. */
  voting?: boolean
  /** Kernel mode: what a change of the vote of a live member is based on (the kernel refuses conferring the vote without one: `basis_required`). */
  basis?: { kind: 'election' | 'decision' | 'paper'; ref?: string; note?: string }
  /** An explicit API call: in kernel mode the vote must be named (`voting_required`) and a term that ended before today is refused (`term_end_past`). */
  readonly requireExplicit?: boolean
}

export async function addOrgUnitMember(data: AddOrgUnitMemberData): Promise<OrgUnitMember>
export async function addOrgUnitMember(tx: PgTransaction, data: AddOrgUnitMemberData): Promise<OrgUnitMember>
export async function addOrgUnitMember(
  txOrData: PgTransaction | AddOrgUnitMemberData, maybeData?: AddOrgUnitMemberData
): Promise<OrgUnitMember> {
  const { tx, data } = unpackTxArgs<AddOrgUnitMemberData>(txOrData, maybeData)
  // The write fence (roster/write-fence.ts): the shared roster lock, `roster.source` read fresh inside it. `app` runs the SQL below on that
  // transaction; `kernel` places the person through the kernel API as the signed-in person (roster/kernel-port.ts) and keeps this function's
  // meaning: no live membership -> a new one; a live one with another voting flag -> the vote is corrected; an omitted flag keeps the stored one.
  return portAddMember(tx, data, async (t) => {
    // On conflict, only overwrite `voting` when the caller explicitly provided
    // it — the runtime mutation paths (orchestrator addMember, members POST,
    // groups POST) omit `voting`, and a blanket EXCLUDED.voting would silently
    // reset a seeded voting=false (sachkundiger Bürger) to true on every
    // membership update. Fresh inserts still default to true.
    const votingProvided = data.voting !== undefined
    const rows = await t<OrgUnitMember[]>`
      INSERT INTO org_unit_members
        (org_unit_id, user_keycloak_id, membership_type, term_start, term_end, voting)
      VALUES
        (${data.orgUnitId}, ${data.userKeycloakId}, ${data.membershipType},
         ${data.termStart}, ${data.termEnd}, ${data.voting ?? true})
      ON CONFLICT (org_unit_id, user_keycloak_id) DO UPDATE SET
        membership_type = EXCLUDED.membership_type,
        term_start = EXCLUDED.term_start,
        term_end = EXCLUDED.term_end,
        voting = CASE WHEN ${votingProvided} THEN EXCLUDED.voting ELSE org_unit_members.voting END
      RETURNING *`
    return rows[0]!
  })
}

/**
 * TASK-031 (the member import): insert a membership, or do NOTHING when the
 * (org unit, user) pair already exists - an existing row's membership type,
 * term and voting flag are never overwritten (addOrgUnitMember's upsert is for
 * the UI paths that mean to change them). True when a row was inserted.
 */
export async function addOrgUnitMemberIfAbsent(data: AddOrgUnitMemberData): Promise<boolean>
export async function addOrgUnitMemberIfAbsent(tx: PgTransaction, data: AddOrgUnitMemberData): Promise<boolean>
export async function addOrgUnitMemberIfAbsent(
  txOrData: PgTransaction | AddOrgUnitMemberData, maybeData?: AddOrgUnitMemberData
): Promise<boolean> {
  const { tx, data } = unpackTxArgs<AddOrgUnitMemberData>(txOrData, maybeData)
  return portAddMemberIfAbsent(tx, data, async (t) => {
    const rows = await t<Array<{ id: string }>>`
      INSERT INTO org_unit_members
        (org_unit_id, user_keycloak_id, membership_type, term_start, term_end, voting)
      VALUES
        (${data.orgUnitId}, ${data.userKeycloakId}, ${data.membershipType},
         ${data.termStart}, ${data.termEnd}, ${data.voting ?? true})
      ON CONFLICT (org_unit_id, user_keycloak_id) DO NOTHING
      RETURNING id`
    return rows.length > 0
  })
}

export async function removeOrgUnitMember(orgUnitId: string, userKeycloakId: string): Promise<void>
export async function removeOrgUnitMember(tx: PgTransaction, orgUnitId: string, userKeycloakId: string): Promise<void>
export async function removeOrgUnitMember(
  txOrOrgUnitId: PgTransaction | string, orgUnitIdOrUserKeycloakId: string, maybeUserKeycloakId?: string
): Promise<void> {
  const tx = typeof txOrOrgUnitId === 'function' ? (txOrOrgUnitId as PgTransaction) : undefined
  const orgUnitId = typeof txOrOrgUnitId === 'function' ? (orgUnitIdOrUserKeycloakId as string) : (txOrOrgUnitId as string)
  const userKeycloakId = typeof txOrOrgUnitId === 'function' ? (maybeUserKeycloakId as string) : (orgUnitIdOrUserKeycloakId as string)
  // kernel mode: every live placement of the person in the unit ends NOW
  await portRemoveMember(tx, orgUnitId, userKeycloakId, async (t) => {
    await t`
      DELETE FROM org_unit_members
      WHERE org_unit_id = ${orgUnitId} AND user_keycloak_id = ${userKeycloakId}`
  })
}

export async function isMemberOf(orgUnitId: string, userKeycloakId: string): Promise<boolean> {
  if (await rosterFromKernel()) return kernelIsMemberOf(orgUnitId, userKeycloakId)
  const rows = await getDb()`
    SELECT 1 FROM org_unit_members
    WHERE org_unit_id = ${orgUnitId} AND user_keycloak_id = ${userKeycloakId} LIMIT 1`
  return rows.length > 0
}

export async function getOrgUnitIdsForUser(userKeycloakId: string): Promise<readonly string[]> {
  if (await rosterFromKernel()) return kernelOrgUnitIdsForUser(userKeycloakId)
  const rows = await getDb()<Array<{ org_unit_id: string }>>`
    SELECT org_unit_id FROM org_unit_members WHERE user_keycloak_id = ${userKeycloakId}`
  return rows.map((r) => r.org_unit_id)
}

/** The units each of the given people belongs to, in ONE query. A person with no unit maps to an empty list. */
export async function getOrgUnitIdsForUsers(
  userKeycloakIds: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const byUser = new Map<string, string[]>(userKeycloakIds.map((id) => [id, []]))
  if (userKeycloakIds.length === 0) return byUser
  if (await rosterFromKernel()) return kernelOrgUnitIdsForUsers(userKeycloakIds)
  const rows = await getDb()<Array<{ user_keycloak_id: string; org_unit_id: string }>>`
    SELECT user_keycloak_id, org_unit_id FROM org_unit_members
    WHERE user_keycloak_id = ANY(${[...userKeycloakIds]}::text[])`
  for (const r of rows) byUser.get(r.user_keycloak_id)?.push(r.org_unit_id)
  return byUser
}

/**
 * The units a person belongs to for DISPLAY: roster rows plus the units where they hold a
 * live office (role_assignments status active|grace, via committee_roles.org_unit_id).
 * Roles and membership are independent (assigning an office does not seat the holder, and
 * removing a member does not end their office), so an office holder can hold a body without a
 * roster row (the UI assigns offices from the roster, so this arises when a holder is removed
 * from the roster later, or through the API). The dashboard count and placement check and the
 * calendar's "mine" marks use this union. The members directory (placement, per-unit listing and
 * its committee_only redaction) is deliberately NOT on it: it stays roster-based. It must NOT
 * feed authorisation: access to a unit stays with getOrgUnitIdsForUser (roster only).
 */
export async function getOrgUnitIdsWithOfficesForUser(userKeycloakId: string): Promise<readonly string[]> {
  if (await rosterFromKernel()) return kernelOrgUnitIdsWithOfficesForUser(userKeycloakId)
  const rows = await getDb()<Array<{ org_unit_id: string }>>`
    SELECT org_unit_id FROM org_unit_members WHERE user_keycloak_id = ${userKeycloakId}
    UNION
    SELECT cr.org_unit_id
    FROM role_assignments ra
    JOIN committee_roles cr ON cr.id = ra.role_id
    WHERE ra.user_keycloak_id = ${userKeycloakId}
      AND ra.status IN ('active', 'grace')`
  return rows.map((r) => r.org_unit_id)
}

export async function getMemberCounts(): Promise<ReadonlyMap<string, number>> {
  if (await rosterFromKernel()) return kernelMemberCounts()
  const rows = await getDb()<Array<{ org_unit_id: string; count: string }>>`
    SELECT org_unit_id, COUNT(*)::text AS count FROM org_unit_members GROUP BY org_unit_id`
  return new Map(rows.map((r) => [r.org_unit_id, Number(r.count)]))
}

// ── Gremien tree (WI-3, labels per-tenant since P2.2) ───────────────────
// A nested DTO over the org_units forest, built from the existing
// listOrgUnits() + getMemberCounts() reads plus the tenant kind catalog
// (loadOrgSchema). Mirrors the v6 contracts.jsx §3 orgTree() shape.
export interface OrgTreeNode {
  readonly ou: OrgUnit
  readonly kind_friendly: string
  readonly child_term: string | null
  readonly member_count: number
  readonly rollup_count: number
  readonly children: OrgTreeNode[]
}

// Pure tree assembly (P2.2, #202): labels come from the per-unit kind_label
// override or the tenant kind catalog — the retired name-sniffing helper
// pair is dead (D-KL). Rollup math is UNCHANGED (the §6-P2.2
// no-double-count guarantee). Extracted from buildOrgTree for unit-testability.
export function assembleOrgTree(
  units: readonly OrgUnit[],
  counts: ReadonlyMap<string, number>,
  schema: OrgSchema
): OrgTreeNode[] {
  const build = (parentId: string | null): OrgTreeNode[] =>
    units
      .filter((o) => o.parent_id === parentId)
      .map((o) => {
        const children = build(o.id)
        const direct = counts.get(o.id) ?? 0
        const rollup = direct + children.reduce((s, c) => s + c.rollup_count, 0)
        const catalog = schema.kinds[o.kind]
        return {
          ou: o,
          kind_friendly: o.kind_label ?? catalog?.label ?? o.kind,
          // ou.child_term wins when non-empty — '' falls through to the
          // catalog default exactly like NULL (pins the old childTermFor
          // truthiness; '' rows are reachable via the child-term PATCH).
          // Else the catalog childTerm when children exist; null for leaves.
          child_term:
            children.length === 0 ? null : (o.child_term || (catalog?.childTerm ?? null)),
          member_count: direct,
          rollup_count: rollup,
          children,
        }
      })
  return build(null)
}

export async function buildOrgTree(): Promise<OrgTreeNode[]> {
  const [units, counts, schema] = await Promise.all([
    listOrgUnits(),
    getMemberCounts(),
    loadOrgSchema(),
  ])
  return assembleOrgTree(units, counts, schema)
}

// ── namespaced surface (consumer-facing) ────────────────────────────────
// Mirrors financeUnitDb / subOrgTypesDb. New code can dispatch through this
// object; the 38 existing direct-function callers stay untouched.
export const orgUnitsDb = {
  list: listOrgUnits,
  getById: getOrgUnit,
  getChildren: getChildOrgUnits,
  insert: createOrgUnit,
  update: updateOrgUnit,
  delete: deleteOrgUnit,
  listMembers: listOrgUnitMembers,
  addMember: addOrgUnitMember,
  removeMember: removeOrgUnitMember,
  isMemberOf,
  getIdsForUser: getOrgUnitIdsForUser,
  getMemberCounts,
  buildTree: buildOrgTree
} as const
