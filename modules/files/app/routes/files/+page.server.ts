import type { PageServerLoad } from './$types'
import { hasRole, Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth'
import { storageOverview } from '$lib/server/files/storage-limit'
import { listOrgUnits } from '$lib/server/governance/org-units-db'
import { learnableUnits } from '$lib/server/files/folder-access'
import { deriveAbbr, deriveHue } from '$lib/governance/committee-color'

export interface FileWorkspace {
  id: string
  /** The unit's plain name, as members are shown it. */
  label: string
  /** The address of the unit's folder: the unit id. The server turns it into the folder's mount point, which is never shown. */
  rootPath: string
  abbr: string
  hue: number
}

export const load: PageServerLoad = async ({ locals, url }) => {
  const session = await locals.auth()

  // Workspaces = org-units that provision a Nextcloud folder (seeder-backed, not
  // hardcoded). The sidebar uses these to scope the FileBrowser; absent a DB the
  // list degrades to empty and the sidebar shows only the "Alle Dateien" root.
  const units = await listOrgUnits().catch(() => {
    // not silent: the sidebar then lists no workspaces, and the log says why
    console.error('[files] the units could not be read; the page lists no workspaces')
    return []
  })
  // The same rule as every other surface of the module: a unit that is visible to its own committee only is not
  // listed for anybody else (folder-access.ts mayLearnOfLoadedUnit), and so cannot be reached by ?ou= either.
  const viewer = session?.user as SessionUser | undefined
  const withFolder = viewer ? await learnableUnits(viewer, units.filter((u) => u.wants_nextcloud_folder)) : []
  // The folder of a unit is addressed by the unit's id, not by a name: its mount point on the Nextcloud shared by
  // every customer carries the customer's key and follows the unit when it is renamed. The files API finds the
  // folder by the id the ledger stores (lib/server/files/unit-folders.ts), so this page asks Nextcloud for nothing.
  const workspaces: FileWorkspace[] = withFolder.map((u) => ({
    id: u.id,
    label: u.name,
    rootPath: u.id,
    abbr: deriveAbbr(u.name),
    hue: deriveHue(u.id),
  }))

  // Deep-link support (#157): the Gremien detail panel links to
  // `/files?ou=<orgUnitId>` so "Dokumente" lands directly in that committee's
  // folder. The active workspace (and thus the FileBrowser rootPath + sidebar
  // highlight) is keyed by the folder's path, so we resolve the incoming id to
  // its workspace's rootPath (the same id). Unknown id or no param → '' ("Alle Dateien"
  // root), which is also the no-deep-link default.
  const ou = url.searchParams.get('ou')
  const initialWorkspace = ou ? (workspaces.find((w) => w.id === ou)?.rootPath ?? '') : ''

  return {
    user: session?.user as SessionUser | undefined,
    workspaces,
    initialWorkspace,
    // how full the customer's file storage is, for administrators (an it-admin is a council-admin in the role
    // order). Not awaited: a measurement asks Nextcloud and Keycloak, and the page does not wait for it.
    storage: viewer && hasRole(viewer.roles, Role.CouncilAdmin) ? storageOverview() : null,
  }
}
