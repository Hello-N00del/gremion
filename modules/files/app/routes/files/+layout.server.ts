import type { LayoutServerLoad } from './$types'
import { getOrgUnit } from '$lib/server/governance/org-units-db'
import type { SessionUser } from '$lib/auth'
import { mayLearnOfLoadedUnit } from '$lib/server/files/folder-access'
import { errorLogDescriptor } from '$lib/server/files/upstream-failure'
import { decodeSegment, isUnitSegment, plainMountLabel } from '$lib/server/files/unit-folders'

// A unit's folder is addressed by the unit id (/files/<unit id>/..., lib/server/files/unit-folders.ts), so the
// address never carries the customer's key and survives a rename. Every page under /files shows the unit's
// plain NAME instead: the layout looks the name up once, for the top bar (crumbOverrides: the bar names the
// folder from the URL) and for the breadcrumb of the file browser (unitNames: address segment -> name).
export const load: LayoutServerLoad = async ({ url, locals }) => {
  const crumbOverrides: Record<string, string | null> = {}
  const unitNames: Record<string, string> = {}
  const session = await locals.auth()
  const viewer = session?.user
  // /files/<unit>/... and /files/edit/<unit>/...: the unit is the first or second segment below /files
  const segments = url.pathname.split('/').filter(Boolean)
  for (const segment of segments.slice(1, 3)) {
    if (!isUnitSegment(segment)) {
      // a folder that no unit's ledger row names still carries the customer's suffix in its mount point: shown without it
      const decoded = decodeSegment(segment)
      const plain = plainMountLabel(decoded)
      if (plain !== decoded) {
        crumbOverrides[segment] = plain
        unitNames[decoded] = plain
      }
      continue
    }
    // a name that cannot be looked up leaves the segment as it is; the page itself does not depend on it
    const unitId = segment.toLowerCase()
    const unit = await getOrgUnit(unitId).catch(() => {
      // not silent: the bar shows the id instead of the name, and the log says for which unit (no name, no error text)
      console.error('[files] the name of a unit could not be read for the top bar:', { unitId })
      return null
    })
    // only a unit that keeps a folder is named: the same set the sidebar lists, so no other unit's name is read off an id
    if (!unit?.wants_nextcloud_folder) continue
    // ... and only to somebody who may be told the unit exists (a committee_only unit is named to its own committee)
    let may = false
    try {
      may = !!viewer && (await mayLearnOfLoadedUnit(viewer as SessionUser, unit))
    } catch (err) {
      // not silent: the unit is then not named (fail closed), and the log says for which unit and why
      console.error('[files] whether a unit may be named in the top bar could not be decided:', { unitId, ...errorLogDescriptor(err) })
    }
    if (!may) continue
    crumbOverrides[segment] = unit.name
    unitNames[segment] = unit.name
  }
  return { crumbOverrides, unitNames }
}
