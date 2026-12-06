// What Nextcloud shows a member of a folder, read off its own answers.
//
// Nextcloud answers a folder it does not show a member (the group folder of a unit they are not in, a path
// that is not there) with the same 404. Whether a member "has no access" is therefore read from what they are
// shown of the TOP LEVEL of the unit's folder, never guessed from the unit list or the member's groups.
import { buildWebdavPath } from './webdav-path'
import { errorLogDescriptor, upstreamStatus } from './upstream-failure'
import type { UnitFolder } from './unit-folders'
import type { FilesBackendPort } from './backend/port'
import { getOrgUnit, getOrgUnitIdsForUser, isMemberOf } from '$lib/server/governance/org-units-db'
import type { OrgUnit } from '$lib/server/governance/org-units-db'
import { canSeeOrgUnit, seesAllGovernance } from '$lib/server/governance/visibility'
import type { Viewer } from '$lib/server/governance/visibility'

type Prober = Pick<FilesBackendPort, 'propfind'>

/** True for an upstream answer that says "not there for you": a 404, or a 403. Anything else (Nextcloud down) is no verdict. */
export function isNotThereForYou(err: unknown): boolean {
  const status = upstreamStatus(err)
  return status === 404 || status === 403
}

/**
 * May this viewer be told that the unit (and so its folder) exists? The ONE concealment rule of the files module,
 * the same as the committee pages (governance/visibility.ts canSeeOrgUnit): a unit that is visible to its own
 * committee only is not told to anybody else. The sidebar does not list it, the top bar does not name it, the
 * page and the API answer it like a folder that is not there. Throws when the membership cannot be read.
 */
export async function mayLearnOfLoadedUnit(viewer: Viewer, unit: Pick<OrgUnit, 'id' | 'visibility'>): Promise<boolean> {
  // the membership is asked only when it can change the answer: the same test learnableUnits makes for the sidebar, so
  // the list and the single answers cannot disagree about a person (a unit member without the Member role, say)
  if (canSeeOrgUnit(viewer, unit, false)) return true
  return canSeeOrgUnit(viewer, unit, await isMemberOf(unit.id, viewer.id))
}

/** mayLearnOfLoadedUnit for a unit id: a unit that does not exist, or cannot be read, is answered the same way (no),
 *  logged with the unit id. */
export async function mayLearnOfUnit(viewer: Viewer, unitId: string): Promise<boolean> {
  try {
    const unit = await getOrgUnit(unitId)
    if (!unit) return false
    return await mayLearnOfLoadedUnit(viewer, unit)
  } catch (err) {
    console.error('[files:upstream]', { op: 'unit-visibility', unitId, detail: 'the unit could not be read', ...errorLogDescriptor(err) })
    return false
  }
}

/**
 * The units this viewer may be told of, out of a list: the filter of the sidebar. One membership query, and none
 * when it cannot change the answer. A membership that cannot be read leaves only what is visible without it
 * (logged): never a unit that is hidden from the viewer.
 */
export async function learnableUnits<T extends Pick<OrgUnit, 'id' | 'visibility'>>(viewer: Viewer, units: readonly T[]): Promise<T[]> {
  const needsMembership = !seesAllGovernance(viewer) && units.some((u) => !canSeeOrgUnit(viewer, u, false))
  let own: ReadonlySet<string> = new Set()
  if (needsMembership) {
    try {
      own = new Set(await getOrgUnitIdsForUser(viewer.id))
    } catch (err) {
      console.error('[files] the units of a member could not be read; the sidebar lists the units that need no membership', errorLogDescriptor(err))
    }
  }
  return units.filter((u) => canSeeOrgUnit(viewer, u, own.has(u.id)))
}

/**
 * True when the member has no access to the folder of this unit: Nextcloud does not show them its top level.
 * `ncPath` is the path that just failed (below the member's Nextcloud root). When it IS the top level the failure
 * already is the verdict; below it the top level is asked about. A top level that answers means the member has
 * access and the path below it is simply not there. An answer that is neither (Nextcloud down) is no verdict:
 * false, logged once with the unit id.
 */
export async function lacksFolderAccess(backend: Prober, uname: string, unit: UnitFolder, ncPath: string): Promise<boolean> {
  if (ncPath.replace(/^\/+|\/+$/g, '') === unit.mountPoint) return true
  try {
    await backend.propfind(buildWebdavPath(uname, unit.mountPoint), uname, '0')
    return false
  } catch (err) {
    if (isNotThereForYou(err)) return true
    console.error('[files:upstream]', { op: 'probe-unit-folder', unitId: unit.unitId, ...errorLogDescriptor(err) })
    return false
  }
}
