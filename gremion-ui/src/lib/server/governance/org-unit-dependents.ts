// org-unit-dependents.ts -- what still hangs on an org unit, and how to say so.
//
// Deleting an org unit is refused while records exist that the council would lose
// or that the database will not orphan. Every foreign key onto org_units is
// classified; delete.integration.test.ts reads pg_constraint and fails on one that
// is in neither list.
//
//   The members and the live offices come from the roster port (idt in kernel mode, the legacy tables in app mode). A placement that starts on a
//   later day counts in both modes.
//
//   Refused while rows exist (named in the 409 text):
//     org_unit_members   the roster                    sub-groups (org_units.parent_id)
//     committee_elections                              protocols (minutes)
//     protocol_resolutions                             caucus (Fraktionen)
//     board (with its stacks and cards)                event_committees (calendar events)
//     role_assignments in status active or grace (live offices; an office does not need a roster row)
//     finance rows (the finance module's own answer, where finance is installed)
//   Goes with the unit (rows that belong to it and mean nothing without it):
//     committee_roles, with the ended role_assignments (expired, vacated) and the
//     role_assignment_history behind them, so a body whose offices changed over the years can
//     still be deleted once nothing is live,
//     committee_calendar_settings (colour), beschluss_register_settings, the provisioning
//     ledger and pending member operations, governance_membership_record (erasure
//     bookkeeping of the unit).
//
// Boards and events live in the kernel tables for a customer that never moved them and
// in the board/calendar module's own database for one that did. A module that is
// installed answers through its data provider ('board:org-unit-refs',
// 'calendar:org-unit-refs'), read where the rows really are. Only when no provider is
// registered does the kernel count its own tables. A provider that cannot answer makes
// the delete refuse (503): an unanswered question is never read as "none". The module
// answers are read before the delete transaction opens; the transaction locks the unit
// row and counts the kernel tables.
import type { PgTransaction, SqlRunner } from '../db/tx'
import { getRolloutFresh } from '../rollout'
import { kernelPlacedLater, kernelRosterFacts } from '../roster/read'
import { kernelRosterFactsOn } from '../roster/tx-read'
import { getDataProvider } from '../modules/runtime-registry'
import { m } from '$lib/i18n/paraglide/messages.js'

export interface OrgUnitDependents {
  readonly members: number
  readonly children: number
  readonly elections: number
  readonly protocols: number
  readonly resolutions: number
  readonly caucuses: number
  /** Live offices: role_assignments in status active or grace. */
  readonly offices: number
  readonly boards: number
  readonly events: number
  readonly finance: number
}

/** What the installed modules say about an org unit; null = no provider, the kernel tables decide. */
export interface ModuleRefCounts {
  readonly boards: number | null
  readonly events: number | null
  readonly finance: number
}

/** A module that is installed could not say what it holds for the unit. */
export class OrgUnitCheckUnavailable extends Error {
  constructor(readonly what: string) {
    super(`org unit dependents check unavailable: ${what}`)
    this.name = 'OrgUnitCheckUnavailable'
  }
}

type Refs = { referenced: boolean; counts: Record<string, number> }

async function ask(
  what: string, provider: ((id: string) => Promise<Refs>) | undefined, orgUnitId: string,
): Promise<Refs | null> {
  if (!provider) return null
  try {
    return await provider(orgUnitId)
  } catch {
    // The reason stays out of the answer and out of the log line: it can carry a tenant or host.
    throw new OrgUnitCheckUnavailable(what)
  }
}

function pick(refs: Refs | null, key: string): number | null {
  if (!refs) return null
  const n = refs.counts[key]
  if (typeof n === 'number' && Number.isFinite(n) && n >= 0) return n
  return refs.referenced ? 1 : 0
}

/** Ask the installed modules. Cross-database, so it runs outside the row lock. */
export async function askModulesAboutOrgUnit(orgUnitId: string): Promise<ModuleRefCounts> {
  const [boards, events, finance] = await Promise.all([
    ask('boards', getDataProvider('board:org-unit-refs'), orgUnitId),
    ask('events', getDataProvider('calendar:org-unit-refs'), orgUnitId),
    ask('finance', getDataProvider('finance:org-unit-refs'), orgUnitId),
  ])
  const financeTotal = finance
    ? Object.values(finance.counts).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0)
    : 0
  return {
    boards: pick(boards, 'boards'),
    events: pick(events, 'events'),
    finance: finance && finance.referenced ? Math.max(financeTotal, 1) : 0,
  }
}

/** The counts for one unit, on the runner given (the delete route passes its locking transaction). */
export async function getOrgUnitDependents(
  sql: SqlRunner, orgUnitId: string, modules: ModuleRefCounts,
): Promise<OrgUnitDependents> {
  const rows = await sql<Array<Omit<OrgUnitDependents, 'finance' | 'members' | 'offices'>>>`
    SELECT
      (SELECT count(*) FROM org_units WHERE parent_id = ${orgUnitId})::int AS children,
      (SELECT count(*) FROM committee_elections WHERE org_unit_id = ${orgUnitId})::int AS elections,
      (SELECT count(*) FROM protocols WHERE committee_id = ${orgUnitId})::int AS protocols,
      (SELECT count(*) FROM protocol_resolutions r JOIN protocols p ON p.id = r.protocol_id
         WHERE p.committee_id = ${orgUnitId})::int AS resolutions,
      (SELECT count(*) FROM caucus WHERE council_org_unit_id = ${orgUnitId})::int AS caucuses,
      (SELECT count(*) FROM board WHERE org_unit_id = ${orgUnitId})::int AS boards,
      (SELECT count(DISTINCT event_id) FROM event_committees WHERE committee_id = ${orgUnitId})::int AS events`
  const r = rows[0]
  const roster = await rosterDependents(sql, orgUnitId)
  return {
    members: roster.members,
    children: r?.children ?? 0,
    elections: r?.elections ?? 0,
    protocols: r?.protocols ?? 0,
    resolutions: r?.resolutions ?? 0,
    caucuses: r?.caucuses ?? 0,
    offices: roster.offices,
    // The module's own answer wins over the kernel table: a board that moved leaves a stale copy behind.
    boards: modules.boards ?? r?.boards ?? 0,
    events: modules.events ?? r?.events ?? 0,
    finance: modules.finance,
  }
}

/** A postgres-js transaction has `savepoint`, a pool does not: the runner the delete route passes is its locking transaction. */
const isTransaction = (sql: SqlRunner): sql is PgTransaction => typeof (sql as { savepoint?: unknown }).savepoint === 'function'

/**
 * The roster part of the answer: the members and the live offices of the unit. Which source answers is read fresh on the
 * runner given (never cached): `kernel` asks the roster port (a live membership, an office held now, grace included, by
 * idt.is_live, and the placements booked for a later day, which the legacy rows count as well); on the delete route's transaction the model is read ON it, so no second connection is opened while the
 * route holds the unit row. `app` counts the legacy tables on the same runner, exactly as before.
 */
async function rosterDependents(sql: SqlRunner, orgUnitId: string): Promise<{ members: number; offices: number }> {
  if ((await getRolloutFresh('roster.source', sql)) === 'kernel') {
    // on a transaction the facts name the customer on it first: the second read runs on the same one
    const facts = isTransaction(sql) ? await kernelRosterFactsOn(sql, orgUnitId) : await kernelRosterFacts(orgUnitId)
    const later = await kernelPlacedLater(orgUnitId, isTransaction(sql) ? { tx: sql } : {})
    return { members: new Set([...facts.members.map((x) => x.userId), ...later.members]).size, offices: facts.holders.length + later.offices }
  }
  // app branch: the legacy roster tables
  const rows = await sql<{ members: number; offices: number }[]>`
    SELECT
      (SELECT count(*) FROM org_unit_members WHERE org_unit_id = ${orgUnitId})::int AS members,
      (SELECT count(*) FROM role_assignments a JOIN committee_roles cr ON cr.id = a.role_id
         WHERE cr.org_unit_id = ${orgUnitId} AND a.status IN ('active', 'grace'))::int AS offices`
  return { members: rows[0]?.members ?? 0, offices: rows[0]?.offices ?? 0 }
}

function count(n: number, one: () => string, many: () => string): string {
  return `${n} ${n === 1 ? one() : many()}`
}

/** The 409 text, in the language of the request, naming what still hangs on the unit, or null when nothing does. */
export function describeOrgUnitDependents(d: OrgUnitDependents): string | null {
  const parts: string[] = []
  if (d.members > 0) parts.push(count(d.members, m['server.depMemberOne'], m['server.depMemberMany']))
  if (d.children > 0) parts.push(count(d.children, m['server.depSubgroupOne'], m['server.depSubgroupMany']))
  if (d.elections > 0) parts.push(count(d.elections, m['server.depElectionOne'], m['server.depElectionMany']))
  if (d.protocols > 0) parts.push(count(d.protocols, m['server.depProtocolOne'], m['server.depProtocolMany']))
  if (d.resolutions > 0) parts.push(count(d.resolutions, m['server.depResolutionOne'], m['server.resolutions']))
  if (d.caucuses > 0) parts.push(count(d.caucuses, m['server.depCaucusOne'], m['server.depCaucusMany']))
  if (d.offices > 0) parts.push(count(d.offices, m['server.depOfficeOne'], m['server.currentOffices']))
  if (d.boards > 0) parts.push(count(d.boards, m['server.depBoardOne'], m['server.depBoardMany']))
  if (d.events > 0) parts.push(count(d.events, m['server.depEventOne'], m['server.depEventMany']))
  if (d.finance > 0) parts.push(count(d.finance, m['server.depFinanceOne'], m['server.financeEntries']))
  if (parts.length === 0) return null
  return m['server.committeeCannotBeDeleted']({ v: parts.join(', ') })
}

/** The text for a foreign-key refusal that no guard anticipated. */
export function orgUnitStillReferenced(): string {
  return m['server.committeeStillReferenced']()
}

/** The 503 text when an installed module could not be asked. */
export function describeCheckUnavailable(what: string): string {
  const named =
    what === 'boards' ? m['server.checkBoards']() : what === 'events' ? m['server.checkEvents']() : what === 'finance' ? m['server.checkFinance']() : what
  return m['server.committeeWasNotDeleted']({ what: named })
}

/** True for a PostgreSQL foreign-key violation (23503), however the driver wrapped it. */
export function isForeignKeyViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23503'
}
