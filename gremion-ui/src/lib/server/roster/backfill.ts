// The cutover backfill (user management, U7; plan "Backfill mapping rules" and Review Focus 1): the legacy roster tables
// (org_units, org_unit_members, committee_roles, role_assignments, role_assignment_history) become the kernel model (idt.*).
//
// ONE TRANSACTION, one SAVEPOINT per root committee (a root becomes one body, its tree its units, seats, memberships and
// tenures). A row the database refuses (an overlap, a constraint) is QUARANTINED: its table, id and the error code go to the report, the
// run ends `blocked`, and the root's savepoint is rolled back, so nothing is half written for that root. Nothing is skipped
// silently and the flag never flips on a blocked run. Idempotent: every row is found by its natural key (app_unit_id, app_seat_id,
// subject, (person, unit, kind, valid_from), (seat, person, starts_on)) and written only when absent, so a second run writes nothing.
//
// The legacy tables are never changed. The derived grants are written by the database triggers (U1), never by this file.
//
// A LATER RUN FOLLOWS THE LEGACY ROSTER, which moves on between runs (the run, the edits, the flip):
//   - the tenures of one office are written closed-first, so a successor is never inserted while an earlier run's open row of its predecessor
//     still overlaps it; a holder erased since takes over the earlier run's row (it ends in the same statement)
//   - a row whose legacy assignment is gone without a history row makes room before the row that follows it is written: it ends the day before, or is
//     withdrawn (parked, with a note) when it started on that day or later
//   - the notes of an end (a recall, a day shift, a cut end) are written when an earlier run's open row is ended, not only when a row is inserted
//   - a row an earlier run already CLOSED follows a successor that has since started on its end day: its end moves to the day before, with the shift note
//   - a successor recorded late ends its predecessor the day before its own start; where that leaves the predecessor no day, or where one person has two rows from
//     the same start day, a HISTORY row is superseded: it is parked (the window before 1911, which no dated read shows), its own dates kept in a note, and it
//     blocks nothing. A row of the live table that is left without a day is quarantined with a code (mapping.ts shiftSuccessions)
//   - the accounts are followed: an account that was disabled or deleted in Keycloak makes the person disabled (a deleted one loses name and address too), one
//     that is back makes it active again. This happens AFTER the admin grants of the others are written, and the last council admin is never disabled or
//     stripped: the database refuses it and the run is blocked with that code
//   - a person an earlier run made who is named in no legacy table any more follows the account too; one whom Keycloak no longer knows either has been erased
//     there: the person is blanked in the same run (name, address, subject). ONLY when nothing speaks against it: never a person Keycloak knows or was not asked about,
//     never one the backfill did not make, never the holder of an admin grant, never one with a row that is not from the backfill (counted in `erasureOwed`)
//   - the holders of an admin realm role are the direct holders plus the members of every realm group that carries the role (subgroups included); the groups are counted in the report
//   - a `migration` admin grant whose realm role is gone is revoked (audited `admin.revoke`, ids only) after the current holders are granted; the
//     last-council-admin guard of the database refuses the last one, which blocks the run with that code
//
// WHAT THE REPORT NAMES (differences a reader of the kernel mode will see, none of them silent; each number describes the DATA, so every
// run over the same data reports the same):
//   remapped.kinds           memberships whose participation kind is a mapping, not a copy (the 'unelected' rows)
//   remapped.noEmail         persons given the no-address form (none, unusable, or used by another person)
//   remapped.noKcUser        persons Keycloak no longer knows: disabled, named by the code constant, never admin-projected
//   remapped.disabledAccounts  persons whose account is switched off in Keycloak: disabled persons, without an admin grant
//   remapped.termDates       memberships whose legacy term dates were kept as a note and not applied
//   remapped.manualElected   offices that were `manual` with is_elected = true (the legacy default): they read is_elected = false in kernel mode
//   remapped.electedDiffers  every office whose is_elected the kernel reading answers differently (manualElected included)
//   remapped.graceClamped    offices whose grace days had to move into 0..90
//   remapped.successionShifts same-day successions whose predecessor now ends the day before
//   remapped.lateSuccessions successors recorded late (they start before the day the predecessor was archived): the predecessor ends the day before that start
//   remapped.recalled        recalled holders (kept as a roster_change note)
//   remapped.superseded      history rows a later record stands in for, parked; `superseded` names each with its row id and conflict code
//   remapped.endCutShort     tenures closed at the archive (or backfill) day because their planned end lay in the future
//   remapped.electionRefText election references that are not a uuid (kept as a note)
//   disabledAdmins           holders of an admin realm role whose account is disabled, per role: no grant, and they are left out of the admin_grants check on both sides
//   erasedPersons            persons this run blanked (an act of this run, not a property of the data: the next run reports 0)
//   erasureOwed              persons neither the legacy roster nor Keycloak knows that keep name and address, because they have a row that is not from the backfill
//   staffGroups              persons in a flat staff group who do not hold the matching realm role (a count; no grant is ever derived from a group)
import { KcAdminError, type KcUser, type KeycloakAdminClient } from '$lib/server/keycloak-admin'
import { writeAuditEntry } from '$lib/server/audit-db'
import {
  ADMIN_REALM_ROLES,
  NOTE_ELECTION_REF_TEXT,
  NOTE_SUCCESSION_DAY_SHIFT,
  NOTE_TERM_DATES_KEPT,
  STAFF_GROUPS,
  bodyKindOf,
  displayNameOf,
  electionNoteOf,
  fillModeOf,
  graceDaysOf,
  officeRoleKeyOf,
  planHistoryTenure,
  planLiveTenure,
  planMembership,
  shiftSuccessions,
  unitKindOf,
  type AdminRoleKey,
  type LegacyAssignment,
  type LegacyHistory,
  type LegacyMember,
  type TenurePlan,
} from './mapping'
import { kernelRead } from './kernel-read'
import { RECALLED_BASIS_NOTE } from './read'
import { NOTE_BACKFILL_PERSON, assertCatalogueReady, kernelWrite, systemWriter, type AccountState, type KernelTx, type KernelWriteOptions, type SystemWriter } from './system-writer'
import { verifyIn, type VerifyResult } from './verify'

/** The note a tenure gets when its planned end lay in the future and the close-at-archive rule cut it short. */
const NOTE_END_CUT_AT_ARCHIVE = 'end_cut_at_archive'

export type KcSource = Pick<KeycloakAdminClient, 'getUser' | 'listRealmRoleMembers'> & Partial<Pick<KeycloakAdminClient, 'listGroups' | 'getGroupMembers' | 'listRealmRoleGroups' | 'listSubGroups'>>

interface KcPerson {
  id: string
  username: string
  email: string
  firstName: string
  lastName: string
  /** false = the account is switched off: it cannot sign in */
  enabled: boolean
}

/** What Keycloak said about the people of one run, read BEFORE the transaction opens (no Keycloak call while a lock is held). */
export interface KcDirectory {
  /** subject -> the account; null = Keycloak does not know the subject */
  users: Map<string, KcPerson | null>
  /** admin role key -> the holders of the matching realm role: the direct holders and the members of every realm group that carries it (subgroups included), disabled accounts among them */
  holders: Map<AdminRoleKey, KcPerson[]>
  /** admin role key -> how many realm groups carry the matching realm role */
  adminGroups: Record<string, number>
  /** persons in a flat staff group without the matching realm role */
  staffGroups: { group: string; withoutRole: number }[]
}

export interface BackfillDeps {
  kc: KcSource
  /** the signed-in person who runs it (audit `admin.grant` entries); the entries of a run never carry a fallback literal */
  actorId: string
  log?: (line: string) => void
  /** run everything, report, and roll it ALL back (preview) */
  dryRun?: boolean
  /** the one transaction of a caller that already holds one (the flip, under its exclusive lock) */
  tx?: KernelTx
  /** the Keycloak answers of this run, when the caller read them before taking its lock; otherwise they are read before the transaction opens */
  directory?: KcDirectory
  /** the first thing done in the transaction this function opens, before anything is read or written: the caller's lock and its check (a throw refuses the run) */
  guard?: (tx: KernelTx) => Promise<void>
  kernel?: KernelWriteOptions
  /** how many Keycloak lookups at a time (default 4) */
  concurrency?: number
}

interface Remapped {
  kinds: number
  noEmail: number
  noKcUser: number
  disabledAccounts: number
  termDates: number
  manualElected: number
  electedDiffers: number
  graceClamped: number
  successionShifts: number
  lateSuccessions: number
  recalled: number
  endCutShort: number
  electionRefText: number
  superseded: number
}

export interface BackfillReport {
  state: 'verified' | 'blocked'
  counts: Record<string, { legacy: number; idt: number }>
  quarantined: { table: string; id: string; code: string }[]
  /** history rows a later record stands in for: parked, blocking nothing (the code says which conflict made it so) */
  superseded: { table: string; id: string; code: string }[]
  remapped: Remapped
  staffGroups: { group: string; withoutRole: number }[]
  /** enabled realm-role holders per admin role: the ones that get the grant (ids are never listed) */
  admins: Record<string, number>
  /** realm-role holders per admin role whose account is disabled: no grant */
  disabledAdmins: Record<string, number>
  /** persons of an earlier run blanked by this one: named in no legacy table any more and unknown to Keycloak */
  erasedPersons: number
  /** the same kind of person, kept because a row of theirs is not from the backfill: for the operator to look at */
  erasureOwed: number
  /** realm groups that carry an admin realm role, per admin role (their members are counted in `admins`) */
  adminGroups: Record<string, number>
  verify: VerifyResult
  /** the administration body the customer-scoped grants are held in */
  administrationBodyId: string
  /** the subjects holding a backfilled admin grant, for the projection after the commit (ids only) */
  adminSubjects: string[]
}

// ---- legacy rows ------------------------------------------------------------------------------------------------

interface LegacyUnit {
  id: string
  name: string
  parent_id: string | null
  kind: string
  created_at: string
}
interface LegacySeat {
  id: string
  org_unit_id: string
  name: string
  election_method: string
  is_elected: boolean
  grace_period_days: number
}
interface LegacyMemberRow extends LegacyMember {
  id: string
  joined_at: string
}
interface LegacySnapshot {
  today: string
  units: LegacyUnit[]
  members: LegacyMemberRow[]
  seats: LegacySeat[]
  assignments: LegacyAssignment[]
  history: LegacyHistory[]
}

const D = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`

/** The legacy roster as it stands, dates as ISO text and instants as the database's own text. Read on the caller's transaction. */
async function readLegacy(tx: KernelTx): Promise<LegacySnapshot> {
  const [{ today }] = (await tx`SELECT current_date::text AS today`) as unknown as { today: string }[]
  const units = (await tx`SELECT id::text AS id, name, parent_id::text AS parent_id, kind, created_at::text AS created_at FROM org_units ORDER BY created_at, id`) as unknown as LegacyUnit[]
  const members = (await tx.unsafe(
    `SELECT id::text AS id, org_unit_id::text AS org_unit_id, user_keycloak_id, membership_type, voting, ${D('term_start')} AS term_start, ${D('term_end')} AS term_end, ${D('joined_at')} AS joined_on, joined_at::text AS joined_at
       FROM org_unit_members ORDER BY joined_at, id`,
  )) as unknown as LegacyMemberRow[]
  const seats = (await tx`SELECT id::text AS id, org_unit_id::text AS org_unit_id, name, election_method, is_elected, grace_period_days FROM committee_roles ORDER BY name, id`) as unknown as LegacySeat[]
  const assignments = (await tx.unsafe(
    `SELECT id::text AS id, role_id::text AS role_id, user_keycloak_id, ${D('start_date')} AS start_date, ${D('end_date')} AS end_date, status, helios_election_id, created_at::text AS created_at, ${D('created_at')} AS created_on
       FROM role_assignments ORDER BY created_at, id`,
  )) as unknown as LegacyAssignment[]
  const history = (await tx.unsafe(
    `SELECT id::text AS id, role_id::text AS role_id, user_keycloak_id, ${D('start_date')} AS start_date, ${D('end_date')} AS end_date, ended_reason, created_at::text AS created_at, ${D('created_at')} AS created_on
       FROM role_assignment_history ORDER BY created_at, id`,
  )) as unknown as LegacyHistory[]
  return { today, units, members, seats, assignments, history }
}

/** The subjects of the three legacy tables (an erased holder has none). */
function legacySubjects(s: LegacySnapshot): Set<string> {
  const out = new Set<string>()
  for (const m of s.members) out.add(m.user_keycloak_id)
  for (const a of s.assignments) out.add(a.user_keycloak_id)
  for (const h of s.history) if (h.user_keycloak_id !== null) out.add(h.user_keycloak_id)
  return out
}

// ---- Keycloak ---------------------------------------------------------------------------------------------------

/** `getGroupMembers` reads one page of this size: a page that is full may have been cut. */
const GROUP_MEMBERS_CAP = 1000
const GROUP_DEPTH_MAX = 8

const isNotFound = (err: unknown) => err instanceof Error && err.message === 'User not found'

const lite = (u: KcUser): KcPerson => ({ id: u.id, username: u.username, email: u.email, firstName: u.firstName, lastName: u.lastName, enabled: u.enabled !== false })

async function pool<T, R>(items: readonly T[], width: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let next = 0
  const worker = async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      out[i] = await fn(items[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(width, items.length)) }, worker))
  return out
}

/**
 * A realm only has the realm roles its enabled modules bring: the base template carries `member`, `council-admin`, `it-admin` and `vorstand`, but `finance` and
 * `auditor` come with the finance module (docker/keycloak/realm-export.base.json, reconcile.ts "module roles like `finance` are additive"). Keycloak answers 404
 * for the holders and for the carrying groups of a role the realm does not have: nobody holds it, and no group carries it. Read here as exactly that, so a
 * customer without the finance module can be previewed, backfilled, flipped and moved at all. ONLY that answer, for the ROLE: every other failure (an outage, a
 * 401 or 403, a 5xx) is rethrown, and so is a 404 for a group or its members or subgroups (those are read outside this function, by group id).
 */
async function readRoleAnswer<T>(read: () => Promise<readonly T[]>): Promise<readonly T[]> {
  try {
    return await read()
  } catch (err) {
    if (err instanceof KcAdminError && err.status === 404) return []
    throw err
  }
}

/**
 * Reads, from Keycloak, everything a run needs: the account of each subject, the holders of the five admin realm roles (the direct holders
 * and the members of any realm group that carries the role, with its subgroups), and the
 * count of people in a flat staff group without the role. Any Keycloak failure OTHER THAN "user not found" aborts: an outage must never
 * turn every member into an unknown one. The one other exception is a realm role the realm does not have (readRoleAnswer): no holder, no group.
 */
export async function gatherKeycloak(kc: KcSource, subjects: Iterable<string>, opts: { concurrency?: number; log?: (l: string) => void } = {}): Promise<KcDirectory> {
  const holders = new Map<AdminRoleKey, KcPerson[]>()
  const adminGroups: Record<string, number> = {}
  const byRealmRole = new Map<string, Set<string>>()
  for (const { realmRole, roleKey } of ADMIN_REALM_ROLES) {
    const list = (await readRoleAnswer(() => kc.listRealmRoleMembers(realmRole))).map(lite)
    adminGroups[roleKey] = 0
    if (kc.listRealmRoleGroups && kc.getGroupMembers && kc.listSubGroups) {
      const carrying = await readRoleAnswer(() => kc.listRealmRoleGroups!(realmRole))
      adminGroups[roleKey] = carrying.length
      const known = new Set(list.map((u) => u.id))
      const seen = new Set<string>()
      const visit = async (groupId: string, depth: number): Promise<void> => {
        if (seen.has(groupId)) return
        seen.add(groupId)
        const members = await kc.getGroupMembers!(groupId)
        // the member read is capped: a full page may be cut, and a grant must never come from a partial list
        if (members.length >= GROUP_MEMBERS_CAP) throw new Error(`Keycloak group ${groupId} may have more than ${GROUP_MEMBERS_CAP - 1} members: the admin holders cannot be read completely`)
        for (const m of members) {
          if (known.has(m.id)) continue
          known.add(m.id)
          list.push(lite(m))
        }
        const children = await kc.listSubGroups!(groupId)
        if (children.length > 0 && depth >= GROUP_DEPTH_MAX) throw new Error(`Keycloak group ${groupId} is nested deeper than ${GROUP_DEPTH_MAX} levels: the admin holders cannot be read completely`)
        for (const child of children) await visit(child.id, depth + 1)
      }
      for (const g of carrying) await visit(g.id, 1)
    }
    holders.set(roleKey, list)
    byRealmRole.set(realmRole, new Set(list.map((u) => u.id)))
  }
  const adminIds = new Set([...holders.values()].flat().map((u) => u.id))
  const users = new Map<string, KcPerson | null>()
  for (const u of [...holders.values()].flat()) users.set(u.id, u)
  const wanted = [...new Set(subjects)].filter((s) => !users.has(s))
  const looked = await pool(wanted, opts.concurrency ?? 4, async (sub) => {
    try {
      return [sub, lite(await kc.getUser(sub))] as const
    } catch (err) {
      if (isNotFound(err)) return [sub, null] as const
      throw err
    }
  })
  for (const [sub, u] of looked) users.set(sub, u)

  const staffGroups: KcDirectory['staffGroups'] = []
  if (kc.listGroups && kc.getGroupMembers) {
    const groups = await kc.listGroups()
    for (const { group, realmRole } of STAFF_GROUPS) {
      const g = groups.find((x) => x.name === group)
      const members = g ? await kc.getGroupMembers(g.id) : []
      const holding = byRealmRole.get(realmRole) ?? new Set<string>()
      staffGroups.push({ group, withoutRole: members.filter((m) => !holding.has(m.id)).length })
    }
  }
  opts.log?.(`keycloak: ${users.size} accounts read, ${adminIds.size} admin role holders`)
  return { users, holders, adminGroups, staffGroups }
}

/**
 * The Keycloak answers of a run, read before its transaction opens: no lock and no open transaction waits for Keycloak. The subjects come from the
 * legacy tables as they stand, and from the persons an earlier run made (one who has left the roster may have been erased). A customer whose catalogue
 * is not there yet is refused here, before anybody is looked up.
 */
export async function readDirectory(deps: Pick<BackfillDeps, 'kc' | 'kernel' | 'concurrency' | 'log'>): Promise<KcDirectory> {
  const subjects = await kernelRead(async (raw) => {
    const tx = raw as unknown as KernelTx
    await assertCatalogueReady(tx)
    const out = legacySubjects(await readLegacy(tx))
    for (const p of await systemWriter(tx).listBackfillPersons()) out.add(p.sub)
    return out
  }, deps.kernel)
  return gatherKeycloak(deps.kc, subjects, { concurrency: deps.concurrency, log: deps.log })
}

// ---- the run -----------------------------------------------------------------------------------------------------

class DryRunRollback extends Error {
  constructor(readonly report: BackfillReport) {
    super('dry run: rolled back')
  }
}

class RootQuarantined extends Error {
  constructor() {
    super('root quarantined')
  }
}

const dbCode = (err: unknown): string => {
  const e = err as { code?: unknown; message?: unknown } | null
  // the kernel guards word their refusal as `code: text`; a SQLSTATE otherwise
  const m = typeof e?.message === 'string' ? /^([a-z_]{4,40})(:|$)/.exec(e.message)?.[1] : undefined
  return m ?? (typeof e?.code === 'string' ? e.code : 'error')
}

const zero = (): Remapped => ({ kinds: 0, noEmail: 0, noKcUser: 0, disabledAccounts: 0, termDates: 0, manualElected: 0, electedDiffers: 0, graceClamped: 0, successionShifts: 0, lateSuccessions: 0, recalled: 0, endCutShort: 0, electionRefText: 0, superseded: 0 })

/** Runs the backfill. `dryRun` rolls everything back and still returns the full report (preview). */
export async function runBackfill(deps: BackfillDeps): Promise<BackfillReport> {
  const directory = deps.directory ?? (await readDirectory(deps))
  if (deps.tx) return backfillIn(deps.tx, deps, directory)
  try {
    return await kernelWrite(async (tx) => {
      await deps.guard?.(tx)
      const report = await backfillIn(tx, deps, directory)
      if (deps.dryRun) throw new DryRunRollback(report)
      return report
    }, deps.kernel)
  } catch (err) {
    if (err instanceof DryRunRollback) return err.report
    throw err
  }
}

async function backfillIn(tx: KernelTx, deps: BackfillDeps, kc: KcDirectory): Promise<BackfillReport> {
  const log = deps.log ?? (() => {})
  const w = systemWriter(tx)
  await assertCatalogueReady(tx)
  const legacy = await readLegacy(tx)
  const subjects = legacySubjects(legacy)
  // a subject that appeared after the directory was read: asked now (a live fallback, rare)
  for (const sub of subjects) {
    if (kc.users.has(sub)) continue
    try {
      kc.users.set(sub, lite(await deps.kc.getUser(sub)))
    } catch (err) {
      if (!isNotFound(err)) throw err
      kc.users.set(sub, null)
    }
  }

  const c = zero()
  const quarantined: BackfillReport['quarantined'] = []
  const superseded: BackfillReport['superseded'] = []

  // ---- persons: the subjects of the three tables, the holders of the five admin roles, the shared placeholder ----
  const everyone = new Map<string, KcPerson | null>()
  for (const s of subjects) everyone.set(s, kc.users.get(s) ?? null)
  for (const list of kc.holders.values()) for (const u of list) everyone.set(u.id, u)
  const administrationBodyId = await w.ensureAdministrationBody()
  const personOf = new Map<string, string>()
  /** persons of an earlier run who are active and whose account has been disabled or deleted since: closed after the admin grants are written */
  const switchedOff: { personId: string; sub: string; account: KcPerson | null }[] = []
  const follow = async (p: { personId: string; state: AccountState }, sub: string, u: KcPerson | null) => {
    if (p.state !== 'active' && p.state !== 'disabled') return
    if (p.state === 'active' && !u?.enabled) {
      switchedOff.push({ personId: p.personId, sub, account: u })
      return
    }
    if (p.state === 'disabled' && u?.enabled) await w.setPersonState(p.personId, 'active')
    await w.describePerson(p.personId, sub, u === null ? null : { name: displayNameOf(u), email: u.email })
  }
  for (const [sub, u] of everyone) {
    const p = u === null ? await w.ensureUnknownPerson(sub) : await w.ensurePersonDetailed(sub, { name: displayNameOf(u), email: u.email, enabled: u.enabled })
    personOf.set(sub, p.personId)
    if (u === null) c.noKcUser++
    else if (!u.enabled) c.disabledAccounts++
    if (p.created) await w.recordChange({ bodyId: administrationBodyId, kind: 'note', personId: p.personId, note: NOTE_BACKFILL_PERSON })
    else await follow(p, sub, u)
  }
  // a person of an earlier run who has left the roster: the account is followed while Keycloak knows it
  for (const p of await w.listBackfillPersons()) {
    const u = everyone.has(p.sub) ? null : kc.users.get(p.sub)
    if (u) await follow(p, p.sub, u)
  }
  // a property of the data, so every run over the same data reports the same number: how many of these people carry the no-address form
  const noEmail = (await tx`
    SELECT count(*) AS c FROM idt.person
     WHERE idp_subject = ANY(${[...everyone].filter(([, u]) => u !== null).map(([s]) => s)}::text[]) AND email ~ ${'^noemail\\+[a-z0-9]+@invalid\\.example$'}`) as unknown as { c: string }[]
  c.noEmail = Number(noEmail[0]?.c ?? 0)
  const erasedHolders = legacy.history.some((h) => h.user_keycloak_id === null)
  const placeholder = erasedHolders ? await w.ensureErasedPlaceholder() : null

  // ---- structure and people, one savepoint per root ----
  const byParent = new Map<string | null, LegacyUnit[]>()
  for (const u of legacy.units) byParent.set(u.parent_id, [...(byParent.get(u.parent_id) ?? []), u])
  const roots = byParent.get(null) ?? []
  const seatsOf = new Map<string, LegacySeat[]>()
  for (const s of legacy.seats) seatsOf.set(s.org_unit_id, [...(seatsOf.get(s.org_unit_id) ?? []), s])
  const membersOf = new Map<string, LegacyMemberRow[]>()
  for (const m of legacy.members) membersOf.set(m.org_unit_id, [...(membersOf.get(m.org_unit_id) ?? []), m])
  const seatUnit = new Map(legacy.seats.map((s) => [s.id, s.org_unit_id]))
  const livePlans = legacy.assignments.map((a) => planLiveTenure(a, legacy.today))
  const historyPlans = legacy.history.map((h) => planHistoryTenure(h))
  const election = new Map(legacy.assignments.map((a) => [a.id, a.helios_election_id]))

  for (const root of roots) {
    const tree: LegacyUnit[] = []
    const walk = (u: LegacyUnit) => {
      tree.push(u)
      for (const child of byParent.get(u.id) ?? []) walk(child)
    }
    walk(root)
    const here: BackfillReport['quarantined'] = []
    const parked: BackfillReport['superseded'] = []
    const counters = zero()
    try {
      // the savepoint's OWN handle carries every query of the root: a refused query records its error on the scope it ran in, so a
      // query run on the outer handle would fail the whole transaction at its end even though the refusal was handled here
      await tx.savepoint(async (sp) => {
        await backfillRoot(sp, { root, tree, seatsOf, membersOf, seatUnit, livePlans, historyPlans, election, personOf, placeholder, today: legacy.today, parked }, here, counters)
        if (here.length > 0) throw new RootQuarantined()
      })
    } catch (err) {
      if (!(err instanceof RootQuarantined)) throw err
      log(`root ${root.id}: quarantined ${here.length} row(s), nothing written for it`)
    }
    // the numbers describe the data whether or not the root could be written
    quarantined.push(...here)
    superseded.push(...parked)
    for (const k of Object.keys(counters) as (keyof Remapped)[]) c[k] += counters[k]
  }

  // ---- a row of an earlier run whose legacy row is gone: ended at once, never counted ----
  await w.endOrphans({
    memberships: new Set(legacy.members.map((m) => `${m.user_keycloak_id}|${m.org_unit_id}`)),
    tenures: new Set([...livePlans, ...historyPlans].filter((p) => p.superseded === null).map((p) => `${p.roleId}|${p.subject ?? ''}|${p.startsOn}`)),
    superseded: new Set(superseded.map((p) => p.id)),
  })

  // ---- the admin realm roles become customer-scoped grants in the administration body ----
  // (an account that is switched off cannot use the role: it gets no grant, so it never counts as the council admin a flip needs)
  const adminSubjects: string[] = []
  const admins: Record<string, number> = {}
  const disabledAdmins: Record<string, number> = {}
  const enabledHolders = new Map<AdminRoleKey, KcPerson[]>()
  for (const { roleKey } of ADMIN_REALM_ROLES) {
    const holders = kc.holders.get(roleKey) ?? []
    const list = holders.filter((u) => u.enabled)
    enabledHolders.set(roleKey, list)
    admins[roleKey] = list.length
    disabledAdmins[roleKey] = holders.length - list.length
    for (const u of list) {
      const personId = personOf.get(u.id)!
      const g = await w.grantCustomerRole(personId, roleKey, administrationBodyId)
      if (g.created) await writeAuditEntry({ userId: deps.actorId, field: 'admin.grant', oldValue: null, newValue: `${administrationBodyId}:${personId}:migration` }, tx)
      if (!adminSubjects.includes(u.id)) adminSubjects.push(u.id)
    }
  }

  // ---- a grant of an earlier run whose realm role has gone: revoked (the new holders are granted first, so the last-council-admin guard still holds) ----
  const holdsNow = new Set<string>()
  for (const { roleKey } of ADMIN_REALM_ROLES) for (const u of enabledHolders.get(roleKey) ?? []) holdsNow.add(`${personOf.get(u.id)}|${roleKey}`)
  const keptAdmins = new Set<string>()
  for (const g of await w.listMigrationAdminGrants(administrationBodyId)) {
    if (holdsNow.has(`${g.personId}|${g.roleKey}`)) continue
    try {
      await tx.savepoint(async (sp) => systemWriter(sp).revokeMigrationGrant(g.grantId))
    } catch (err) {
      quarantined.push({ table: 'authz_grant', id: g.grantId, code: dbCode(err) })
      keptAdmins.add(g.personId)
      continue
    }
    await writeAuditEntry({ userId: deps.actorId, field: 'admin.revoke', oldValue: null, newValue: `${administrationBodyId}:${g.personId}:${g.roleKey}:migration_revoked` }, tx)
  }

  // ---- the accounts that were switched off since the earlier run: last, because the last council admin can only go once another one is there ----
  for (const { personId, sub, account } of switchedOff) {
    if (keptAdmins.has(personId)) continue // the last council admin: already reported, the person stays as it is
    try {
      await tx.savepoint(async (sp) => {
        const sw = systemWriter(sp)
        await sw.setPersonState(personId, 'disabled')
        await sw.describePerson(personId, sub, account === null ? null : { name: displayNameOf(account), email: account.email })
      })
    } catch (err) {
      quarantined.push({ table: 'person', id: personId, code: dbCode(err) })
    }
  }

  // ---- a person an earlier run made whom neither the legacy roster nor Keycloak knows any more: blanked, unless anything speaks against it. After the tenures
  //      and the orphans: the rows have gone to the placeholder or are ended by now ----
  let erasedPersons = 0
  let erasureOwed = 0
  for (const p of await w.listBackfillPersons()) {
    if (everyone.has(p.sub) || kc.users.get(p.sub) !== null) continue // `undefined` = Keycloak was not asked, which is not an answer
    if (p.holdsAdminGrant) continue // the last council admin, reported above
    if (p.foreignRows) {
      erasureOwed++
      continue
    }
    try {
      await tx.savepoint(async (sp) => systemWriter(sp).erasePerson(p.personId))
    } catch (err) {
      quarantined.push({ table: 'person', id: p.personId, code: dbCode(err) })
      continue
    }
    await writeAuditEntry({ userId: deps.actorId, field: 'person.erase', oldValue: null, newValue: `${administrationBodyId}:${p.personId}:migration` }, tx)
    erasedPersons++
  }

  // ---- the check: the same counts from both sides ----
  const adminIds = new Map<AdminRoleKey, string[]>([...enabledHolders].map(([k, v]) => [k, v.map((u) => u.id)]))
  const verify = await verifyIn(tx, { admins: adminIds, people: [...kc.holders.values()].flat().map((u) => u.id), superseded: superseded.length })
  return {
    state: quarantined.length === 0 && verify.ok ? 'verified' : 'blocked',
    counts: verify.counts,
    quarantined,
    superseded,
    remapped: c,
    staffGroups: kc.staffGroups,
    admins,
    disabledAdmins,
    erasedPersons,
    erasureOwed,
    adminGroups: kc.adminGroups,
    verify,
    administrationBodyId,
    adminSubjects,
  }
}

interface RootCtx {
  root: LegacyUnit
  tree: LegacyUnit[]
  seatsOf: Map<string, LegacySeat[]>
  membersOf: Map<string, LegacyMemberRow[]>
  seatUnit: Map<string, string>
  livePlans: TenurePlan[]
  historyPlans: TenurePlan[]
  election: Map<string, string | null>
  personOf: Map<string, string>
  placeholder: string | null
  today: string
  /** collects the history rows of this root that are superseded */
  parked: BackfillReport['superseded']
}

/** Runs one row in its own savepoint (the writer it gets is bound to that savepoint); a refusal of the database is reported against the row and the run goes on. */
async function row<T>(tx: KernelTx, table: string, id: string, here: BackfillReport['quarantined'], fn: (w: SystemWriter) => Promise<T>): Promise<T | null> {
  try {
    return (await tx.savepoint(async (sp) => fn(systemWriter(sp)))) as T
  } catch (err) {
    here.push({ table, id, code: dbCode(err) })
    return null
  }
}

async function backfillRoot(tx: KernelTx, x: RootCtx, here: BackfillReport['quarantined'], c: Remapped): Promise<void> {
  // body and units, parents before children (walk order)
  const bodyId = await row(tx, 'org_units', x.root.id, here, (rw) => rw.ensureBody({ appRootId: x.root.id, kindKey: bodyKindOf(x.root.kind), name: x.root.name, createdAt: x.root.created_at }))
  if (bodyId === null) return
  const unitOf = new Map<string, string>()
  for (const u of x.tree) {
    const parent = u.parent_id === null ? null : (unitOf.get(u.parent_id) ?? null)
    if (u.parent_id !== null && parent === null) {
      here.push({ table: 'org_units', id: u.id, code: 'parent_quarantined' })
      continue
    }
    const id = await row(tx, 'org_units', u.id, here, (rw) => rw.ensureOrgUnit({ appUnitId: u.id, bodyId, parentOrgUnitId: parent, kindKey: unitKindOf(u.kind), name: u.name, createdAt: u.created_at }))
    if (id !== null) unitOf.set(u.id, id)
  }

  // offices (and their bundle roles)
  const seatOf = new Map<string, string>()
  for (const u of x.tree) {
    for (const s of x.seatsOf.get(u.id) ?? []) {
      const grace = graceDaysOf(s.grace_period_days)
      if (grace.clamped) c.graceClamped++
      if (s.election_method === 'manual' && s.is_elected) c.manualElected++
      if (s.is_elected !== (fillModeOf(s.election_method) === 'direct_election')) c.electedDiffers++
      const unitId = unitOf.get(u.id)
      if (!unitId) {
        here.push({ table: 'committee_roles', id: s.id, code: 'parent_quarantined' })
        continue
      }
      const seatId = await row(tx, 'committee_roles', s.id, here, async (rw) => (await rw.upsertSeat({ appSeatId: s.id, bodyId, unitId, title: s.name, fillMode: fillModeOf(s.election_method), graceDays: grace.value, roleKey: officeRoleKeyOf(s.id) })).seatId)
      if (seatId !== null) seatOf.set(s.id, seatId)
    }
  }

  // memberships
  for (const u of x.tree) {
    const unitId = unitOf.get(u.id)
    for (const m of x.membersOf.get(u.id) ?? []) {
      const plan = planMembership(m, x.today)
      if (plan.kindRemapped) c.kinds++
      if (plan.keptTermDates) c.termDates++
      const personId = x.personOf.get(m.user_keycloak_id)
      if (!unitId || !personId) {
        here.push({ table: 'org_unit_members', id: m.id, code: unitId ? 'person_missing' : 'parent_quarantined' })
        continue
      }
      await row(tx, 'org_unit_members', m.id, here, async (rw) => {
        const r = await rw.startMembership({ bodyId, unitId, personId, kind: plan.kind, voting: plan.voting, validFrom: plan.validFrom, createdAt: m.joined_at, source: 'import' })
        if (r.created && plan.keptTermDates) {
          await rw.recordChange({ bodyId, unitId, kind: 'note', personId, membershipId: r.membershipId, before: plan.keptTermDates, note: NOTE_TERM_DATES_KEPT })
        }
      })
    }
  }

  // tenures, seat by seat: the same-day succession rule needs the whole seat at once
  const treeIds = new Set(x.tree.map((u) => u.id))
  const bySeat = new Map<string, TenurePlan[]>()
  // in the order the legacy roster recorded them (readLegacy reads the history by the instant it was archived): shiftSuccessions tells successors by it
  for (const p of [...x.historyPlans, ...x.livePlans]) {
    const unit = x.seatUnit.get(p.roleId)
    if (unit === undefined || !treeIds.has(unit)) continue
    bySeat.set(p.roleId, [...(bySeat.get(p.roleId) ?? []), p])
  }
  for (const [roleId, plans] of bySeat) {
    const seatId = seatOf.get(roleId)
    shiftSuccessions(plans)
    // WRITE ORDER: the superseded records first (an earlier run's row of one gives its days up), then the plans that end (by start day), the open ones
    // last. A seat's tenures may not overlap, and an earlier run left the holder of an office that has since changed hands OPEN: the successor can only be
    // written once that holder's end has been.
    const rank = (p: TenurePlan) => (p.superseded !== null ? 0 : p.endedOn !== null ? 1 : 2)
    plans.sort((a, b) => rank(a) - rank(b) || a.startsOn.localeCompare(b.startsOn) || a.id.localeCompare(b.id))
    const unitId = unitOf.get(x.seatUnit.get(roleId)!) ?? null
    const holderOf = (p: TenurePlan): string | null => (p.subject === null ? x.placeholder : (x.personOf.get(p.subject) ?? null))
    const legacyRows = new Set(plans.filter((p) => p.superseded === null).map((p) => `${holderOf(p)}|${p.startsOn}`))
    for (const p of plans) {
      if (p.superseded !== null) {
        c.superseded++
        x.parked.push({ table: p.table, id: p.id, code: p.superseded })
        const personId = holderOf(p)
        if (!seatId || !personId) {
          here.push({ table: p.table, id: p.id, code: !seatId ? 'parent_quarantined' : 'person_missing' })
          continue
        }
        await row(tx, p.table, p.id, here, (rw) =>
          rw.parkSupersededTenure({ record: p.id, bodyId, seatId, personId, startsOn: p.startsOn, plannedEndOn: p.plannedEndOn, endedOn: p.shiftedFrom ?? p.endedOn, endReason: p.endReason, archivedAt: p.archivedAt, createdAt: p.createdAt, source: p.source, legacyRows, erased: p.subject === null }),
        )
        continue
      }
      if (p.recalled) c.recalled++
      if (p.shifted) c[p.late ? 'lateSuccessions' : 'successionShifts']++
      if (p.cutShort) c.endCutShort++
      const text = p.table === 'role_assignments' ? electionNoteOf(x.election.get(p.id) ?? null) : null
      if (text !== null) c.electionRefText++
      const personId = holderOf(p)
      if (!seatId || !personId) {
        here.push({ table: p.table, id: p.id, code: !seatId ? 'parent_quarantined' : 'person_missing' })
        continue
      }
      if (p.refused) {
        here.push({ table: p.table, id: p.id, code: p.refused })
        continue
      }
      await row(tx, p.table, p.id, here, async (rw) => {
        const r = await rw.startTenure({
          legacyRows,
          erased: p.subject === null,
          bodyId,
          seatId,
          personId,
          startsOn: p.startsOn,
          plannedEndOn: p.plannedEndOn,
          endedOn: p.endedOn,
          endReason: p.endReason,
          endedAt: p.endedAt,
          archivedAt: p.archivedAt,
          createdAt: p.createdAt,
          electionRef: p.electionRef,
          source: p.source,
        })
        // the notes of an end are written when the row is written AND when an earlier run's open row is ended now (a recall made after a run)
        if (!r.created && !r.closed && !r.movedEnd) return
        const note = (kind: 'office_end' | 'term_shift' | 'note', code: string, extra: { before?: unknown; after?: unknown; basisKind?: 'paper' } = {}) =>
          rw.recordChange({ bodyId, unitId, kind, personId, tenureId: r.tenureId, before: extra.before, after: extra.after, basis: extra.basisKind ? { kind: extra.basisKind, note: code } : undefined, note: code })
        // the recall is told apart from a plain removal by this exact note: RECALLED_BASIS_NOTE is the constant the reader (read.ts) matches
        if (r.movedEnd) {
          // an end that moved since the earlier run: only the shift is told now, the notes of the end itself were written when it was closed
          if (p.shifted) await note('term_shift', NOTE_SUCCESSION_DAY_SHIFT, { before: { endedOn: p.shiftedFrom }, after: { endedOn: p.endedOn } })
          return
        }
        if (p.recalled) await note('office_end', RECALLED_BASIS_NOTE, { basisKind: 'paper' })
        if (p.shifted) await note('term_shift', NOTE_SUCCESSION_DAY_SHIFT, { before: { endedOn: p.shiftedFrom }, after: { endedOn: p.endedOn } })
        if (p.cutShort) await note('note', NOTE_END_CUT_AT_ARCHIVE, { before: { plannedEndOn: p.plannedEndOn } })
        if (text !== null && r.created) await note('note', NOTE_ELECTION_REF_TEXT, { after: { ref: text } })
      })
    }
  }
}
