// src/lib/server/governance/protocols-db.ts
// Read-side aggregation for the two top-level governance surfaces that draw
// from the meeting-minutes schema (migrations/0007_protocols.sql):
//   • /protokolle  — every protocol across all committees (listProtocols)
//   • /beschluesse — the resolutions of all published protocols (listBeschluesse)
//                    — the canonical Beschlussbuch source.
// `committees` was renamed to `org_units` (migration 010), so
// `protocols.committee_id` joins `org_units.id` 1:1.
import { getDb } from '../db'

export interface BeschlussRow {
  id: string
  globalNr: string | null
  sequenceNr: number
  text: string
  // Nullable (Phase-2 acclamation franchise): an acclamation Beschluss carries
  // NO tally — the counts are optional show-of-hands numbers, NULL when unrecorded.
  votesYes: number | null
  votesNo: number | null
  votesAbstain: number | null
  // 'tally' = counted vote (verdict computed); 'acclamation' = declared by the
  // chair. Values match the DB column (migration 054) 1:1.
  adoptionMode: 'tally' | 'acclamation'
  requiredMajority: string
  // The stored value. For a resolution nobody voted on it is the rule engine's
  // placeholder 'rejected' (lib/governance/resolution-vote-state.ts).
  result: 'passed' | 'rejected' | 'withdrawn'
  meetingDate: string // YYYY-MM-DD
  protocolId: string
  protocolTitle: string
  committeeId: string
  committeeName: string
  // R29-F104-KTWIN (D-3): the unit's visibility, so the caller can apply the
  // ONE rule (governance/visibility.ts filterVisiblePublished) without a
  // second query.
  visibility: 'all_members' | 'committee_only'
  // T6 (#320 contestability): number of OPEN challenges (migration 055,
  // resolution_challenges.status = 'open') against this resolution — drives
  // the 'Einspruch offen' badge on /beschluesse.
  openChallengeCount: number
}

// Every resolution of the published protocols (passed, rejected, withdrawn),
// newest meeting first. Draft and submitted protocols are excluded.
// UNFILTERED across units: a caller that renders this to a user must pass it
// through governance/visibility.ts filterVisiblePublished (R29-F104-KTWIN,
// D-3), or a Guest reads every committee_only unit's resolutions.
export async function listBeschluesse(): Promise<readonly BeschlussRow[]> {
  return getDb()<BeschlussRow[]>`
    SELECT r.id::text                                AS "id",
           r.global_nr                               AS "globalNr",
           r.sequence_nr                             AS "sequenceNr",
           r.text                                    AS "text",
           r.votes_yes                               AS "votesYes",
           r.votes_no                                AS "votesNo",
           r.votes_abstain                           AS "votesAbstain",
           r.adoption_mode                           AS "adoptionMode",
           r.required_majority                       AS "requiredMajority",
           r.result                                  AS "result",
           to_char(p.meeting_date, 'YYYY-MM-DD')     AS "meetingDate",
           p.id::text                                AS "protocolId",
           p.title                                   AS "protocolTitle",
           ou.id::text                               AS "committeeId",
           ou.name                                   AS "committeeName",
           ou.visibility                             AS "visibility",
           (SELECT count(*)::int FROM resolution_challenges c
              WHERE c.resolution_id = r.id AND c.status = 'open') AS "openChallengeCount"
    FROM protocol_resolutions r
    JOIN protocols  p  ON p.id = r.protocol_id
    JOIN org_units  ou ON ou.id = p.committee_id
    WHERE p.status = 'published'
    ORDER BY p.meeting_date DESC, p.id, r.sequence_nr ASC`
}

// T6 (#320 contestability): one challenge row for the admin disposition
// controls on /beschluesse. Field names follow the APPLIED 055 schema
// (raised_by / resolved_by / resolved_at) — the migration is the source of
// truth for this read side. resolvedBy/resolvedAt are NULL while the
// challenge is open.
export interface BeschlussChallengeRow {
  id: string
  resolutionId: string
  raisedBy: string
  grounds: string
  status: 'open' | 'upheld' | 'dismissed' | 'withdrawn'
  resolvedBy: string | null
  resolvedAt: string | null
  createdAt: string
}

// Companion to listBeschluesse for CouncilAdmin viewers: every challenge of a
// passed resolution of a published protocol. Only a passed resolution can be
// contested, and each of these is a row of the register. Open challenges first,
// newest first within each group.
export async function listChallengesForBeschluesse(): Promise<readonly BeschlussChallengeRow[]> {
  return getDb()<BeschlussChallengeRow[]>`
    SELECT c.id::text            AS "id",
           c.resolution_id::text AS "resolutionId",
           c.raised_by           AS "raisedBy",
           c.grounds             AS "grounds",
           c.status              AS "status",
           c.resolved_by         AS "resolvedBy",
           to_char(c.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "resolvedAt",
           to_char(c.created_at  AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "createdAt"
    FROM resolution_challenges c
    JOIN protocol_resolutions r ON r.id = c.resolution_id
    JOIN protocols p            ON p.id = r.protocol_id
    WHERE r.result = 'passed' AND p.status = 'published'
    ORDER BY (c.status = 'open') DESC, c.created_at DESC`
}

export interface ProtokollRow {
  id: string
  title: string
  meetingDate: string // YYYY-MM-DD
  status: 'draft' | 'submitted' | 'published'
  committeeId: string
  committeeName: string
  // R29-F104-KTWIN (D-3): the unit's visibility, so callers can apply the ONE
  // rule (governance/visibility.ts filterVisibleProtocols) without a second query.
  visibility: 'all_members' | 'committee_only'
  attended: number
  total: number
  // TOPs (Tagesordnungspunkte) aren't modelled as a distinct table, so we use
  // the count of structured outcomes (resolutions + action items) as a proxy.
  // Documented seam: revisit if an agenda-item model lands.
  tops: number
}

// Every protocol across all committees, newest meeting first. UNFILTERED: a
// caller that renders this to a user must pass it through
// governance/visibility.ts filterVisibleProtocols (R29-F104-KTWIN, D-3).
export async function listProtocols(): Promise<readonly ProtokollRow[]> {
  return getDb()<ProtokollRow[]>`
    SELECT p.id::text                            AS "id",
           p.title                               AS "title",
           to_char(p.meeting_date, 'YYYY-MM-DD') AS "meetingDate",
           p.status                              AS "status",
           ou.id::text                           AS "committeeId",
           ou.name                               AS "committeeName",
           ou.visibility                         AS "visibility",
           (SELECT count(*)::int FROM protocol_attendance a
              WHERE a.protocol_id = p.id AND a.status = 'present')  AS "attended",
           (SELECT count(*)::int FROM protocol_attendance a
              WHERE a.protocol_id = p.id)                          AS "total",
           ((SELECT count(*) FROM protocol_resolutions r WHERE r.protocol_id = p.id)
            + (SELECT count(*) FROM protocol_action_items ai WHERE ai.protocol_id = p.id))::int AS "tops"
    FROM protocols p
    JOIN org_units ou ON ou.id = p.committee_id
    ORDER BY p.meeting_date DESC`
}

/** A LIKE pattern that finds `text` anywhere: the characters LIKE treats as wildcards (and the escape
 *  character itself) are escaped, so a typed `%` or `_` only ever matches itself. Pair with ESCAPE '\'. */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
}

export interface ProtocolSearchRow {
  id: string
  title: string
  meetingDate: string // YYYY-MM-DD
  status: 'draft' | 'submitted' | 'published'
  committeeId: string
  committeeName: string
  visibility: 'all_members' | 'committee_only'
}

// Minutes whose title, body text or meeting date contains `query` (case-insensitive; the date as
// DD.MM.YYYY or YYYY-MM-DD), newest meeting first, at most `limit` rows. The body is searched as text:
// markup between < and > is left out and blanks are collapsed, as the query's are. The title and the date are
// checked first (a CASE decides in the order written) and the body text is only worked out for a row they did not
// match. UNFILTERED across units, like listProtocols: the caller applies
// governance/visibility.ts BEFORE it caps the list, so it asks for more rows than it shows.
export async function searchProtocols(query: string, limit: number): Promise<readonly ProtocolSearchRow[]> {
  const pattern = containsPattern(query)
  return getDb()<ProtocolSearchRow[]>`
    SELECT p.id::text                            AS "id",
           p.title                               AS "title",
           to_char(p.meeting_date, 'YYYY-MM-DD') AS "meetingDate",
           p.status                              AS "status",
           ou.id::text                           AS "committeeId",
           ou.name                               AS "committeeName",
           ou.visibility                         AS "visibility"
    FROM protocols p
    JOIN org_units ou ON ou.id = p.committee_id
    WHERE CASE
            WHEN p.title ILIKE ${pattern} ESCAPE '\\' THEN true
            WHEN to_char(p.meeting_date, 'DD.MM.YYYY') ILIKE ${pattern} ESCAPE '\\' THEN true
            WHEN to_char(p.meeting_date, 'YYYY-MM-DD') ILIKE ${pattern} ESCAPE '\\' THEN true
            ELSE regexp_replace(regexp_replace(coalesce(p.body_html, ''), '<[^>]*>', ' ', 'g'), '\\s+', ' ', 'g') ILIKE ${pattern} ESCAPE '\\'
          END
    ORDER BY p.meeting_date DESC, p.id
    LIMIT ${limit}`
}
