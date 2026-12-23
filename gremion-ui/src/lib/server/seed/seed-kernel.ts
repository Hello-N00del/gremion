// The blueprint seed in KERNEL mode (user management, U14). A setup request carries no signed-in person and no Bearer token, so the roster port
// writers (createCommittee, addMember, createRole, createAssignment) answer `no_request_context`: the seed writes through the system writer instead
// (roster/system-structure.ts), the anchor and the kernel unit of a committee in ONE transaction. App mode (`roster.source = app`) never reaches this
// file: seed.ts asks the source, fresh, and keeps today's code for it.
//
// IDEMPOTENT like the app seed: a unit, an office, a person and a membership that exist are found and left as they are (placeMemberIfAbsent never
// changes a row), a tenure is found by (office, person, start day). The route refuses a database that already holds committees; this makes a half-run
// seed completable, not a seed over data.
//
// The READINESS of the kernel model is asked BEFORE the first Keycloak account is made (assertKernelSeedReady): a refusal must not leave accounts behind.
import { getDb } from '../db'
import { writeAuditEntry } from '../audit-db'
import { getRolloutFresh, type RosterSource } from '../rollout'
import type { PgTransaction } from '../db/tx'
import { provisionOrgUnit } from '../governance/provisioning/orchestrator'
import type { Adapters, ProvisioningReport } from '../governance/provisioning/types'
import { ADMIN_REALM_ROLES } from '../roster/mapping'
import { assertCatalogueReady, kernelWrite, systemWriter } from '../roster/system-writer'
import { createUnit, ensureOfficeIn, placeMemberIn, withStructureTx } from '../roster/system-structure'
import type { GremionBlueprint } from './org-blueprint'

/** The audit principal of a seed: a service, never a person (audit_log accepts `<token>-service`). */
const SEED_ACTOR = 'seed-service'

/** Grace days of an office a seed makes (the same as the app seed). */
const SEED_GRACE_PERIOD_DAYS = 14

/** The roster source, read fresh (the 5 s cache is for readers). */
export async function rosterSourceNow(): Promise<RosterSource> {
  return getRolloutFresh('roster.source', getDb() as unknown as PgTransaction)
}

/** Refuses (RosterPreconditionError) before anything is written when the kernel model is not ready for a roster (catalogue not synced, kinds missing). */
export async function assertKernelSeedReady(): Promise<void> {
  await kernelWrite((tx) => assertCatalogueReady(tx))
}

const userOf = (bp: GremionBlueprint, key: string) => {
  const u = bp.users.find((x) => x.username === key)
  if (!u) throw new Error(`seed: unknown userKey "${key}"`)
  return u
}

/** Every blueprint unit, parents first (the caller orders them), as an anchor AND a kernel unit; then the provisioning of each across the subsystems. */
export async function seedOrgUnitsKernel(
  ordered: GremionBlueprint['orgUnits'],
  adapters: Adapters,
): Promise<{ idMap: Map<string, string>; reports: Array<{ orgUnitKey: string; report: ProvisioningReport }> }> {
  const idMap = new Map<string, string>()
  const reports: Array<{ orgUnitKey: string; report: ProvisioningReport }> = []
  for (const ou of ordered) {
    let parentId: string | null = null
    if (ou.parentKey) {
      const resolved = idMap.get(ou.parentKey)
      if (resolved === undefined) throw new Error(`seedOrgUnits: parent org unit "${ou.parentKey}" not created before child "${ou.key}"`)
      parentId = resolved
    }
    const created = await createUnit({
      name: ou.name,
      description: ou.description,
      parentId,
      kind: ou.kind,
      visibility: ou.visibility,
      wantsMatrixRoom: ou.wantsMatrixRoom,
      wantsNextcloudFolder: ou.wantsNextcloudFolder,
      childTerm: ou.childTerm ?? null,
      kindLabel: ou.kindLabel ?? null,
      authority: ou.authority ?? 'deciding',
    })
    idMap.set(ou.key, created.id)
    reports.push({ orgUnitKey: ou.key, report: await provisionOrgUnit(created.id, adapters) })
  }
  return { idMap, reports }
}

/**
 * The persons of the blueprint's users, and the customer-scoped grants of the ones that hold an admin realm role (council-admin, it-admin: the roles the
 * seed gives; the same mapping the cutover uses, mapping.ts ADMIN_REALM_ROLES). Without a grant the seeded admin could do nothing in kernel mode.
 */
export async function seedPeopleKernel(bp: GremionBlueprint, userMap: ReadonlyMap<string, string>): Promise<void> {
  const grants: { personId: string; roleKey: string; bodyId: string }[] = []
  await withStructureTx(async (tx) => {
    const w = systemWriter(tx)
    let bodyId: string | null = null
    for (const u of bp.users) {
      const sub = userMap.get(u.username)
      if (sub === undefined) throw new Error(`seed: no account for "${u.username}"`)
      const personId = await w.ensurePerson(sub, { name: `${u.firstName} ${u.lastName}`.trim() || u.username, email: u.email })
      const admin = ADMIN_REALM_ROLES.find((r) => r.realmRole === u.realmRole)
      if (!admin) continue
      bodyId ??= await w.ensureAdministrationBody()
      const g = await w.grantCustomerRole(personId, admin.roleKey, bodyId)
      if (g.created) grants.push({ personId, roleKey: admin.roleKey, bodyId })
    }
    // the audit entry is part of the transaction that made the grant (scope first, ids only, never an address)
    for (const g of grants) await writeAuditEntry({ userId: SEED_ACTOR, field: 'admin.grant', oldValue: null, newValue: `${g.bodyId}:${g.personId}:migration` }, tx)
  })
}

/** Every blueprint membership, if absent; the touched units are re-armed so the worker adds the members to the external systems. */
export async function seedMembershipsKernel(bp: GremionBlueprint, userMap: Map<string, string>, orgUnitMap: Map<string, string>): Promise<ProvisioningReport[]> {
  const touched = new Set<string>()
  // every membership that was not added, by outcome, with the units it concerns (blueprint keys, never a person)
  const notAdded = new Map<string, string[]>()
  for (const m of bp.memberships) {
    const orgUnitId = orgUnitMap.get(m.orgUnitKey)
    const userId = userMap.get(m.userKey)
    if (orgUnitId === undefined) throw new Error(`seedMemberships: unknown orgUnitKey "${m.orgUnitKey}"`)
    if (userId === undefined) throw new Error(`seedMemberships: unknown userKey "${m.userKey}"`)
    const u = userOf(bp, m.userKey)
    const r = await withStructureTx((tx) =>
      placeMemberIn(tx, {
        appUnitId: orgUnitId,
        person: { sub: userId, name: `${u.firstName} ${u.lastName}`.trim() || u.username, email: u.email, enabled: true },
        membershipType: m.membershipType,
        voting: m.voting ?? true,
        termStart: m.termStart,
      }),
    )
    if (r.outcome === 'added') touched.add(orgUnitId)
    else notAdded.set(r.outcome, [...(notAdded.get(r.outcome) ?? []), m.orgUnitKey])
  }
  if (notAdded.size > 0) {
    console.warn(`[seed] memberships not added: ${[...notAdded].map(([outcome, units]) => `${outcome} x${units.length} (${[...new Set(units)].join(', ')})`).join('; ')}`)
  }
  if (touched.size > 0) {
    await getDb()`
      UPDATE provisioning_resources SET status = 'pending', next_attempt_at = NULL, updated_at = now()
       WHERE status = 'ok' AND org_unit_id = ANY(${[...touched]}::uuid[])`
  }
  // the fan-out to the external systems is the worker's (the units are re-armed); there is no per-member report to give
  return []
}

/** Every blueprint office as a seat of its committee, if absent. Returns the blueprint role key -> seat id. */
export async function seedRolesKernel(bp: GremionBlueprint, orgUnitMap: Map<string, string>): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  for (const r of bp.roles) {
    const orgUnitId = orgUnitMap.get(r.orgUnitKey)
    if (orgUnitId === undefined) throw new Error(`seedRoles: unknown orgUnitKey "${r.orgUnitKey}"`)
    const seat = await withStructureTx((tx) => ensureOfficeIn(tx, { appUnitId: orgUnitId, title: r.name, electionMethod: r.electionMethod, gracePeriodDays: SEED_GRACE_PERIOD_DAYS }))
    map.set(r.key, seat.seatId)
  }
  return map
}

/** Every blueprint assignment as a tenure of the office, found by (office, person, start day) when it exists. */
export async function seedAssignmentsKernel(bp: GremionBlueprint, roleMap: Map<string, string>, userMap: Map<string, string>): Promise<void> {
  for (const a of bp.assignments) {
    const seatId = roleMap.get(a.roleKey)
    const sub = userMap.get(a.userKey)
    if (seatId === undefined) throw new Error(`seedAssignments: unknown roleKey "${a.roleKey}"`)
    if (sub === undefined) throw new Error(`seedAssignments: unknown userKey "${a.userKey}"`)
    const u = userOf(bp, a.userKey)
    await withStructureTx(async (tx) => {
      const w = systemWriter(tx)
      const seat = (await tx`SELECT body_id::text AS body_id, org_unit_id::text AS org_unit_id FROM idt.seat WHERE seat_id = ${seatId}::uuid`) as unknown as { body_id: string; org_unit_id: string }[]
      if (!seat[0]) throw new Error(`seedAssignments: seat of role "${a.roleKey}" is not in the kernel model`)
      const personId = await w.ensurePerson(sub, { name: `${u.firstName} ${u.lastName}`.trim() || u.username, email: u.email })
      await w.startTenure({ bodyId: seat[0].body_id, seatId, personId, startsOn: a.startDate.slice(0, 10), plannedEndOn: a.endDate.slice(0, 10), source: 'appointment' })
    })
  }
}
