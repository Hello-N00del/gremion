// What Nextcloud shows a member of a folder, read off its own answers.
//
// Nextcloud answers a folder it does not show a member (the group folder of a unit they are not in, a path
// that is not there) with the same 404. Whether a member "has no access" is therefore read from what they are
// shown of the TOP LEVEL of the unit's folder, never guessed from the unit list or the member's groups.
import { buildWebdavPath } from './webdav-path'
import { upstreamStatus } from './upstream-failure'
import type { UnitFolder } from './unit-folders'
import type { FilesBackendPort } from './backend/port'

type Prober = Pick<FilesBackendPort, 'propfind'>

/** True for an upstream answer that says "not there for you": a 404, or a 403. Anything else (Nextcloud down) is no verdict. */
export function isNotThereForYou(err: unknown): boolean {
  const status = upstreamStatus(err)
  return status === 404 || status === 403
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
    console.error('[files:upstream]', { op: 'probe-unit-folder', unitId: unit.unitId, status: upstreamStatus(err) })
    return false
  }
}
