// src/lib/server/governance/visibility.ts
//
// R29-F104-KTWIN (kernel twin of F1-FIX-04 / H19, S3#27, S3#28, S3#33, S3#39):
// the ONE rule for who may see what of an org unit. Before this helper,
// `org_units.visibility` ('all_members' | 'committee_only') was stored and
// defaulted but never read by any kernel governance read surface, so every
// signed-in user -- Guests included -- read every committee's drafts,
// attendance, resolutions and rosters. Ported from the product's reference
// implementation (the product repo's gremion-ui governance/visibility.ts,
// F1-FIX-04-S).
//
// The rule for MINUTES. Operator decision 2026-12-26, in these words: "drafts should
// always be considered internal as they might change to address things that can not
// move into public minutes". The rule applies it to everything that is not published,
// SUBMITTED minutes included: they wait for approval and can still be withdrawn and
// changed. Minutes that are not published are read only by:
//   - CouncilAdmin (and ITAdmin, via the role hierarchy);
//   - a person on the unit's roster (org_unit_members), whatever their realm role.
// That holds in every unit, an all_members one too. Anyone else is answered "not
// found", as for a committee_only unit, and learns no title, date or count.
// Published minutes are read by whoever sees the unit, and those of an all_members
// unit by everybody who is signed in.
//
// The rule for the UNIT itself (its page, roster, history, folder, search hit):
//   - CouncilAdmin and ITAdmin see every unit; a person on the roster sees theirs;
//   - a Member sees all_members units;
//   - anyone else signed in (a Guest) sees only the published minutes and
//     resolutions of all_members units. Nothing of a committee_only unit, no rosters.
//   - No session sees nothing.
//
// Until 2026-12-26 the rule for minutes was D-3 (R29-I16) alone: a Member saw
// all_members units in full, their drafts and submitted minutes included.
//
// Unit LISTING (names in the org tree and the committee list) is deliberately
// not decided here: whether D-3 covers the org chart is an open operator
// question, so those surfaces are left as they are.
//
// The pure predicates take the membership answer as an argument so callers can
// skip the membership query whenever the answer cannot change the outcome.
import { hasRole, Role } from '$lib/auth'
import { getOrgUnitIdsForUser, isMemberOf } from './org-units-db'

export type OrgUnitVisibility = 'all_members' | 'committee_only'
export type GovernanceStatus = 'draft' | 'submitted' | 'published'

/** The caller as the routes know it (locals.user / session.user). */
export interface Viewer {
  readonly id: string
  readonly roles: readonly Role[]
}

export interface UnitVisibilityInfo {
  readonly visibility: OrgUnitVisibility
}

/** CouncilAdmin (ITAdmin inherits through the role hierarchy) sees everything. */
export function seesAllGovernance(viewer: Viewer | null | undefined): boolean {
  return !!viewer && hasRole([...viewer.roles], Role.CouncilAdmin)
}

/** May the viewer see the unit itself: its page and its roster (members, role
 *  holders, history)? Its unpublished minutes are decided by canSeeProtocol. */
export function canSeeOrgUnit(
  viewer: Viewer | null | undefined,
  unit: UnitVisibilityInfo,
  isUnitMember: boolean,
): boolean {
  if (!viewer) return false
  if (seesAllGovernance(viewer)) return true
  if (isUnitMember) return true
  return unit.visibility === 'all_members' && hasRole([...viewer.roles], Role.Member)
}

/** May the viewer see one protocol (or anything derived from it) of this unit
 *  in this status? Not published: the roster and the governance administrators
 *  only. Published: whoever sees the unit, and everybody signed in for an
 *  all_members unit. */
export function canSeeProtocol(
  viewer: Viewer | null | undefined,
  unit: UnitVisibilityInfo,
  status: GovernanceStatus,
  isUnitMember: boolean,
): boolean {
  if (!viewer) return false
  // Anything but 'published' is internal, whatever the unit's visibility.
  if (status !== 'published') return seesAllGovernance(viewer) || isUnitMember
  return canSeeOrgUnit(viewer, unit, isUnitMember) || unit.visibility === 'all_members'
}

/** The internal part of the minutes: people on the unit's roster and those who see all
 *  governance, before and after publishing. Narrower than canSeeOrgUnit: a Member outside the
 *  unit does not read it, whatever the unit's visibility. For drafts it gives the same answer
 *  as canSeeProtocol; the two are separate rules. */
export function canReadInternalPart(viewer: Viewer | null | undefined, isUnitMember: boolean): boolean {
  return !!viewer && (seesAllGovernance(viewer) || isUnitMember)
}

/** canReadInternalPart with its membership query, run only when it can change the answer. */
export async function viewerCanReadInternalPart(viewer: Viewer | null | undefined, unitId: string): Promise<boolean> {
  if (!viewer) return false
  return seesAllGovernance(viewer) || canReadInternalPart(viewer, await isMemberOf(unitId, viewer.id))
}

/** True when unit membership could change the answer for this viewer and row,
 *  i.e. the membership query is worth running. */
function membershipMatters(viewer: Viewer, unit: UnitVisibilityInfo, status: GovernanceStatus): boolean {
  return !canSeeProtocol(viewer, unit, status, false)
}

/** Can the viewer see this protocol? Runs at most one membership query, and
 *  none when membership cannot change the answer. */
export async function viewerCanSeeProtocol(
  viewer: Viewer | null | undefined,
  unitId: string,
  unit: UnitVisibilityInfo,
  status: GovernanceStatus,
): Promise<boolean> {
  if (!viewer) return false
  if (!membershipMatters(viewer, unit, status)) return true
  return canSeeProtocol(viewer, unit, status, await isMemberOf(unitId, viewer.id))
}

export interface VisibleProtocolRow {
  readonly committeeId: string
  readonly visibility: OrgUnitVisibility
  readonly status: GovernanceStatus
}

/** Filters a cross-committee protocol list down to what the viewer may see.
 *  At most one membership query, and none for an admin or when no row needs it. */
export async function filterVisibleProtocols<T extends VisibleProtocolRow>(
  viewer: Viewer | null | undefined,
  rows: readonly T[],
): Promise<T[]> {
  if (!viewer) return []
  if (seesAllGovernance(viewer)) return [...rows]
  const needsMembership = rows.some((r) => membershipMatters(viewer, r, r.status))
  const memberOf: ReadonlySet<string> = needsMembership
    ? new Set(await getOrgUnitIdsForUser(viewer.id))
    : new Set()
  return rows.filter((r) => canSeeProtocol(viewer, r, r.status, memberOf.has(r.committeeId)))
}

/** The fail-closed fallback when the membership lookup failed: keep only the
 *  rows the viewer may see without being a unit member. */
export function visibleProtocolsWithoutMembership<T extends VisibleProtocolRow>(
  viewer: Viewer | null | undefined,
  rows: readonly T[],
): T[] {
  return rows.filter((r) => canSeeProtocol(viewer, r, r.status, false))
}

export interface VisiblePublishedRow {
  readonly committeeId: string
  readonly visibility: OrgUnitVisibility
}

/** Filters rows that all derive from PUBLISHED protocols (the Beschlussbuch:
 *  passed resolutions of published protocols) down to what the viewer may see.
 *  Same rule and the same single membership query as filterVisibleProtocols. */
export async function filterVisiblePublished<T extends VisiblePublishedRow>(
  viewer: Viewer | null | undefined,
  rows: readonly T[],
): Promise<T[]> {
  const tagged = rows.map((row) => ({
    row,
    committeeId: row.committeeId,
    visibility: row.visibility,
    status: 'published' as const,
  }))
  return (await filterVisibleProtocols(viewer, tagged)).map((t) => t.row)
}

/** The fail-closed fallback for published rows when the membership lookup
 *  failed: keep only the rows the viewer may see without being a unit member. */
export function visiblePublishedWithoutMembership<T extends VisiblePublishedRow>(
  viewer: Viewer | null | undefined,
  rows: readonly T[],
): T[] {
  return rows.filter((r) => canSeeProtocol(viewer, r, 'published', false))
}
