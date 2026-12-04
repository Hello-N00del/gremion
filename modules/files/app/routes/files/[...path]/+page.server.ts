import { error, isHttpError, redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { createFolderLookup, decodeSegment, encodeAddress, resolveAddress } from '$lib/server/files/unit-folders'
import { mountKeyOf } from '$lib/files/mount-label'
import { lookupCurrentAddress } from '$lib/server/files/stale-address'
import { resolveFilesBackendOr503 } from '$lib/server/files/backend/resolve'
import { FOLDER_GONE } from '$lib/files/folder-gone'
import { lacksFolderAccess, mayLearnOfUnit } from '$lib/server/files/folder-access'
import { errorLogDescriptor, upstreamStatus } from '$lib/server/files/upstream-failure'
import { buildWebdavPath } from '$lib/server/files/webdav-path'

export const load: PageServerLoad = async ({ locals, params, url }) => {
  // An address from before the folder was named by the unit id (a bookmark, a mail) carries the mount point
  // with the customer's key: it leads to the current address. A lookup that fails leaves the page as it is
  // (and is logged).
  const current = await lookupCurrentAddress(params.path ?? '')
  if (current) throw redirect(302, '/files/' + encodeAddress(current) + url.search)

  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined
  await requireFolderThere(locals, user, params.path ?? '')
  return { user }
}

/**
 * A path that is not there answers 404, not an empty folder with upload actions. Nextcloud is asked as the member,
 * about the path itself (Depth 0): a 404 is the answer, and anything else is no verdict: a guest (no Nextcloud
 * account), an unconfigured files backend or Nextcloud being down load the page as before (the browser inside it
 * reports what it finds), the last one logged once. A unit's folder the member has no access to is not "gone": the
 * page loads and the browser shows its no-access state.
 */
async function requireFolderThere(locals: App.Locals, user: SessionUser | undefined, address: string): Promise<void> {
  const roles = user?.roles ?? []
  if (!user || (roles.length === 1 && roles[0] === Role.Guest)) return
  // An address that still carries a customer's key (a mount point of an earlier release, or another customer's) is
  // never put to Nextcloud from here: the page loads and the browser inside it asks the files API, which answers
  // not found. The key is the namespace's business, and an address with another customer's must cost no request.
  if (mountKeyOf(decodeSegment(address.replace(/^\/+/, '').split('/')[0] ?? '')) !== null) return
  const backend = resolveFilesBackendOr503({ webdavBearer: locals.accessToken ?? undefined })
  if (backend instanceof Response) return
  try {
    const { path, unit } = await resolveAddress(address, '[files:upstream]', { op: 'folder-page' }, createFolderLookup())
    try {
      await backend.propfind(buildWebdavPath(user.id, path), user.id, '0')
    } catch (err) {
      // only a 404 is "not there"; a 403 is "no access" (the browser inside the page says so), anything else no verdict
      const status = upstreamStatus(err)
      if (status !== 404 && !(unit && status === 403)) throw err
      if (unit && (await lacksFolderAccess(backend, user.id, unit, path))) {
        // a unit that is visible to its own committee only is not confirmed to anybody else: the page answers like
        // a folder that is not there, as the files API does (one rule: folder-access.ts mayLearnOfUnit)
        if (!(await mayLearnOfUnit(user, unit.unitId))) throw error(404, FOLDER_GONE)
        return
      }
      if (status !== 404) throw err
      throw error(404, FOLDER_GONE)
    }
  } catch (err) {
    if (isHttpError(err) && err.status === 404) throw err
    // a refused path (400), a failed look-up (resolveAddress logs its own detail) or Nextcloud down: no verdict
    if (!isHttpError(err) && upstreamStatus(err) !== 403) console.error('[files:upstream]', { op: 'folder-page', ...errorLogDescriptor(err) })
  }
}
