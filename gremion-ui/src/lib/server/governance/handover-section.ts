// src/lib/server/governance/handover-section.ts
// 'minutes:handover-section': what the minutes contribute to a handover, as TWO sections (the minutes are
// kernel code with two section types): the open action items of the units' protocols ('open_action_items'),
// and the resolutions passed in the term ('resolutions_in_term', listed as context: no "carried out" status
// exists and none is introduced). Resolutions come from PUBLISHED protocols only (the Beschlussbuch's definition,
// protocols-db listBeschluesse): a draft's decision is not binding yet. The open action items are read from every
// protocol, drafts included: they are tasks somebody has to pick up.
//
// WHO MAY READ is decided per requested unit, before any item is read, with the one rule of
// governance/visibility.ts, for the actor the answer is fetched for. The open action items come from drafts and
// submitted minutes too, so the actor must be somebody who reads those: a person on the unit's roster or a
// governance admin, in an all-members unit as well. The result has no way to say "withheld", and a zero count would
// read as "nothing is open" (a published-only view would be a thinned answer): so an actor who may not see a
// requested unit in full gets a rejection for the whole call, which the caller records as unavailable. The
// rejection does not depend on whether the unit holds anything, so it does not reveal whether hidden items exist.
// The actor's roles are optional in the request; absent means none, which can only narrow the answer, never widen
// it. A failure (the database, the membership lookup) rejects the same way.
import { Role } from '$lib/auth/types'
import type { HandoverSectionItem, HandoverSectionRequest, HandoverSectionResult } from '$lib/server/modules/runtime-registry'
import { capHandoverSection, emptyHandoverSection } from '$lib/server/modules/handover-section'
import { getDb } from '../db'
import { getOrgUnitIdsForUser } from './org-units-db'
import { canSeeProtocol, seesAllGovernance, type OrgUnitVisibility } from './visibility'

/** How many months before the handover's date the term starts when the request does not say. */
const DEFAULT_TERM_MONTHS = 12
/** The longest title an item carries; a longer text is cut and ends in an ellipsis. */
const TITLE_MAX_CHARS = 200

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = /^\d{4}-\d{2}-\d{2}$/
const KNOWN_ROLES: ReadonlySet<string> = new Set(Object.values(Role))

interface MinutesRow {
  id: string
  text: string
  assignee: string | null
  dueDate: string | null
  committeeId: string
  protocolTitle: string
  meetingDate: string
}

function clip(text: string): string {
  const chars = Array.from(text)
  return chars.length <= TITLE_MAX_CHARS ? text : `${chars.slice(0, TITLE_MAX_CHARS - 1).join('')}…`
}

/** YYYY-MM-DD as DD.MM.YYYY. */
function germanDay(day: string): string {
  return `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`
}

/** `from` moved back by whole months in UTC; the day is kept, or is the last day of a shorter month. */
function monthsBefore(from: Date, months: number): Date {
  const target = from.getUTCMonth() - months
  const lastDay = new Date(Date.UTC(from.getUTCFullYear(), target + 1, 0)).getUTCDate()
  return new Date(Date.UTC(from.getUTCFullYear(), target, Math.min(from.getUTCDate(), lastDay)))
}

export async function minutesHandoverSection(req: HandoverSectionRequest): Promise<HandoverSectionResult[]> {
  const unitIds = [...new Set(req.orgUnitIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))]
  if (unitIds.length === 0) {
    return [emptyHandoverSection('minutes', 'open_action_items'), emptyHandoverSection('minutes', 'resolutions_in_term')]
  }

  const at = new Date(req.at)
  if (Number.isNaN(at.getTime())) throw new Error(`minutes handover section: 'at' is not a date: ${req.at}`)
  const atDay = at.toISOString().slice(0, 10)
  if (req.termFrom !== undefined && !DAY.test(req.termFrom)) {
    throw new Error(`minutes handover section: 'termFrom' is not a day (YYYY-MM-DD): ${req.termFrom}`)
  }
  const termFrom = req.termFrom ?? monthsBefore(at, DEFAULT_TERM_MONTHS).toISOString().slice(0, 10)

  await assertMayReadUnits(req, unitIds)
  const sql = getDb()
  const actionRows = await sql<MinutesRow[]>`
    SELECT ai.id::text                             AS "id",
           ai.text                                 AS "text",
           ai.assignee_keycloak_id                 AS "assignee",
           to_char(ai.due_date, 'YYYY-MM-DD')      AS "dueDate",
           p.committee_id::text                    AS "committeeId",
           p.title                                 AS "protocolTitle",
           to_char(p.meeting_date, 'YYYY-MM-DD')   AS "meetingDate"
    FROM protocol_action_items ai
    JOIN protocols p  ON p.id = ai.protocol_id
    WHERE ai.completed = false
      AND p.committee_id = ANY(${unitIds}::uuid[])`
  const resolutionRows = await sql<MinutesRow[]>`
    SELECT r.id::text                              AS "id",
           r.text                                  AS "text",
           NULL::text                              AS "assignee",
           NULL::text                              AS "dueDate",
           p.committee_id::text                    AS "committeeId",
           p.title                                 AS "protocolTitle",
           to_char(p.meeting_date, 'YYYY-MM-DD')   AS "meetingDate"
    FROM protocol_resolutions r
    JOIN protocols p  ON p.id = r.protocol_id
    WHERE r.result = 'passed'
      AND p.status = 'published'
      AND p.meeting_date >= ${termFrom}::date
      AND p.meeting_date <= ${atDay}::date
      AND p.committee_id = ANY(${unitIds}::uuid[])`

  const asked = new Set(unitIds)
  const toItem = (row: MinutesRow): HandoverSectionItem => ({
    id: row.id,
    title: clip(row.text),
    detail: `${row.protocolTitle} (${germanDay(row.meetingDate)})`,
    dueDate: row.dueDate,
    assignee: row.assignee,
  })
  return both(
    actionRows.filter((r) => asked.has(r.committeeId)).map(toItem),
    resolutionRows.filter((r) => asked.has(r.committeeId)).map(toItem),
  )
}

function both(actionItems: HandoverSectionItem[], resolutionItems: HandoverSectionItem[]): HandoverSectionResult[] {
  return [
    capHandoverSection('minutes', 'open_action_items', actionItems),
    capHandoverSection('minutes', 'resolutions_in_term', resolutionItems),
  ]
}

/** Rejects unless the actor may see every requested unit in full: the visibility rule of the minutes, per unit. A unit
 *  that does not exist holds no protocols and is not a denial. */
async function assertMayReadUnits(req: HandoverSectionRequest, unitIds: string[]): Promise<void> {
  const viewer = {
    id: req.actorUserId,
    roles: (req.actorRoles ?? []).filter((r): r is Role => KNOWN_ROLES.has(r)),
  }
  const units = await getDb()<{ id: string; visibility: OrgUnitVisibility }[]>`
    SELECT id::text AS "id", visibility AS "visibility" FROM org_units WHERE id = ANY(${unitIds}::uuid[])`
  const memberOf: ReadonlySet<string> = seesAllGovernance(viewer) ? new Set() : new Set(await getOrgUnitIdsForUser(viewer.id))
  // asked for a draft: who reads a unit's drafts reads all of its minutes
  const denied = units.find((u) => !canSeeProtocol(viewer, u, 'draft', memberOf.has(u.id)))
  if (denied) throw new Error(`minutes handover section: the actor may not read the minutes of unit ${denied.id}`)
}
