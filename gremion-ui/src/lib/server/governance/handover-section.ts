// src/lib/server/governance/handover-section.ts
// 'minutes:handover-section': what the minutes contribute to a handover, as TWO sections (the minutes are
// kernel code with two section types): the open action items of the units' protocols ('open_action_items'),
// and the resolutions passed in the term ('resolutions_in_term', listed as context: no "carried out" status
// exists and none is introduced).
//
// The SQL answers per unit, with the unit's visibility and the protocol's status next to each row, and asks
// for the requested units only. WHO MAY SEE a row is then decided in code with the one rule of
// governance/visibility.ts (R29-F104-KTWIN, D-3), for the actor the answer is fetched for: a member of the
// unit sees everything of it, an admin sees everything, anyone else only the published protocols of an
// all-members unit. A draft or a committee-only protocol therefore never reaches someone who could not open
// it in the minutes. The actor's roles are optional in the request; absent means none, which can only narrow
// the answer, never widen it. A failure (the database, the membership lookup) rejects: the caller records the
// section as unavailable and never reads it as "nothing open".
import { Role } from '$lib/auth/types'
import type { HandoverSectionItem, HandoverSectionRequest, HandoverSectionResult } from '$lib/server/modules/runtime-registry'
import { capHandoverSection, emptyHandoverSection } from '$lib/server/modules/handover-section'
import { getDb } from '../db'
import { getOrgUnitIdsForUser } from './org-units-db'
import { canSeeProtocol, seesAllGovernance, type OrgUnitVisibility, type GovernanceStatus } from './visibility'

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
  status: GovernanceStatus
  visibility: OrgUnitVisibility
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

  const sql = getDb()
  const actionRows = await sql<MinutesRow[]>`
    SELECT ai.id::text                             AS "id",
           ai.text                                 AS "text",
           ai.assignee_keycloak_id                 AS "assignee",
           to_char(ai.due_date, 'YYYY-MM-DD')      AS "dueDate",
           p.committee_id::text                    AS "committeeId",
           p.status                                AS "status",
           ou.visibility                           AS "visibility",
           p.title                                 AS "protocolTitle",
           to_char(p.meeting_date, 'YYYY-MM-DD')   AS "meetingDate"
    FROM protocol_action_items ai
    JOIN protocols p  ON p.id = ai.protocol_id
    JOIN org_units ou ON ou.id = p.committee_id
    WHERE ai.completed = false
      AND p.committee_id = ANY(${unitIds}::uuid[])`
  const resolutionRows = await sql<MinutesRow[]>`
    SELECT r.id::text                              AS "id",
           r.text                                  AS "text",
           NULL::text                              AS "assignee",
           NULL::text                              AS "dueDate",
           p.committee_id::text                    AS "committeeId",
           p.status                                AS "status",
           ou.visibility                           AS "visibility",
           p.title                                 AS "protocolTitle",
           to_char(p.meeting_date, 'YYYY-MM-DD')   AS "meetingDate"
    FROM protocol_resolutions r
    JOIN protocols p  ON p.id = r.protocol_id
    JOIN org_units ou ON ou.id = p.committee_id
    WHERE r.result = 'passed'
      AND p.meeting_date >= ${termFrom}::date
      AND p.meeting_date <= ${atDay}::date
      AND p.committee_id = ANY(${unitIds}::uuid[])`

  const visible = await visibleTo(req, [...actionRows, ...resolutionRows], new Set(unitIds))
  const toItem = (row: MinutesRow): HandoverSectionItem => ({
    id: row.id,
    title: clip(row.text),
    detail: `${row.protocolTitle} (${germanDay(row.meetingDate)})`,
    dueDate: row.dueDate,
    assignee: row.assignee,
  })
  return both(
    actionRows.filter((r) => visible.has(r)).map(toItem),
    resolutionRows.filter((r) => visible.has(r)).map(toItem),
  )
}

function both(actionItems: HandoverSectionItem[], resolutionItems: HandoverSectionItem[]): HandoverSectionResult[] {
  return [
    capHandoverSection('minutes', 'open_action_items', actionItems),
    capHandoverSection('minutes', 'resolutions_in_term', resolutionItems),
  ]
}

/** The rows the actor may see: the visibility rule of the minutes, applied to the actor of the request. */
async function visibleTo(req: HandoverSectionRequest, rows: readonly MinutesRow[], requestedUnits: ReadonlySet<string>): Promise<ReadonlySet<MinutesRow>> {
  const viewer = {
    id: req.actorUserId,
    roles: (req.actorRoles ?? []).filter((r): r is Role => KNOWN_ROLES.has(r)),
  }
  const inRequest = rows.filter((r) => requestedUnits.has(r.committeeId))
  if (inRequest.length === 0) return new Set()
  const memberOf: ReadonlySet<string> = seesAllGovernance(viewer) ? new Set() : new Set(await getOrgUnitIdsForUser(viewer.id))
  return new Set(inRequest.filter((r) => canSeeProtocol(viewer, r, r.status, memberOf.has(r.committeeId))))
}
