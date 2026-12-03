// src/lib/server/files/unit-folders.ts
// Where a unit's group folder is, and how its URL is written.
//
// A unit's group folder lives on the ONE Nextcloud shared by every customer of the install, and its mount
// point is what a member's WebDAV path starts with. The mount point is not the unit's name (namespace.ts):
// it carries the customer's key and a fragment of the unit id, it follows the unit when the unit is renamed,
// and a folder made before the namespace is the plain name until the operator script moves it. So the mount
// point is never what members see or what an address contains:
//
//   address   /files/<unit id>/<path below the folder>      (the id survives every rename)
//   Nextcloud <mount point>/<path below the folder>         (found by the folder id the ledger stores)
//
// resolveUrlPath() turns the first into the second on the server, in every files entry point; a listing
// answers with addresses and unit names. A folder is found by the ledger's folder id, never by name, so a
// name can never lead to another customer's folder.
import { error, isHttpError } from '@sveltejs/kit'
import { getTenantOrNull } from '$lib/server/tenant/context'
import { getOrgUnit, listOrgUnits } from '$lib/server/governance/org-units-db'
import { getResource } from '$lib/server/governance/provisioning/ledger'
import { stripMountSuffix, mountKeyOf, isOtherCustomersMount, isUnitSegment } from '$lib/files/mount-label'
import { describeUpstreamFailure } from './upstream-failure'
import { createNextcloudClient } from './nextcloud-client'
import { currentTenantKey, unitFragment } from './namespace'
import { sanitizeRelPath } from './webdav-path'

/** One unit's folder: the unit's id and plain name, and the folder's current mount point on Nextcloud. */
export interface UnitFolder {
  readonly unitId: string
  readonly name: string
  readonly mountPoint: string
}

export { isUnitSegment }

function folderIdOf(externalId: string | null | undefined): number | null {
  if (!externalId) return null
  const id = Number(externalId.slice(0, externalId.indexOf(':')))
  return Number.isInteger(id) ? id : null
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** A mount point as its customer is shown it: this customer's key and unit fragment taken off, any other name unchanged. */
export function plainMountLabel(mountPoint: string): string {
  return stripMountSuffix(mountPoint, ownKey())
}

/** A path segment as the name it spells (percent-decoded); a segment that is not valid percent-encoding is returned as it is. */
export function decodeSegment(segment: string): string {
  return safeDecode(segment)
}

/** The key of the current customer, or '' outside a customer's scope. */
function ownKey(): string {
  return getTenantOrNull() === null ? '' : currentTenantKey()
}

/**
 * The folders of these units, found by the folder id the ledger stores and read from Nextcloud's folder list.
 * A unit without a folder (no ledger row yet, a recorded folder that is gone) is left out. Throws when the
 * ledger or Nextcloud cannot answer: a caller must not read "no folders" from an answer it did not get.
 */
export async function listUnitFolders(units: ReadonlyArray<{ readonly id: string; readonly name: string }>): Promise<UnitFolder[]> {
  if (units.length === 0) return []
  const key = ownKey()
  const byId = new Map((await createNextcloudClient().listGroupFolders()).map((f) => [f.id, f]))
  const out: UnitFolder[] = []
  for (const u of units) {
    const externalId = (await getResource(u.id, 'nextcloud'))?.external_id
    const folderId = folderIdOf(externalId)
    const folder = folderId === null ? undefined : byId.get(folderId)
    if (!folder) continue
    // a folder that carries the key of ANOTHER customer is not this customer's, whatever a ledger row says; a unit
    // name that merely ends like a key suffix is not such a key (the recorded group, or the unit's own name, shows it)
    const recordedGroup = externalId ? externalId.slice(externalId.indexOf(':') + 1) : ''
    if (key !== '' && isOtherCustomersMount(folder.mountPoint, key, { ownsGroup: folder.groups.includes(recordedGroup), unitName: u.name })) continue
    if (folder.mountPoint) out.push({ unitId: u.id, name: u.name, mountPoint: folder.mountPoint })
  }
  return out
}

/** The folders of every unit of the current customer that has one. */
export async function listAllUnitFolders(): Promise<UnitFolder[]> {
  return listUnitFolders((await listOrgUnits()).filter((u) => u.wants_nextcloud_folder))
}

/** The folder of one unit, or null when the unit or its folder does not exist (for this customer). */
export async function findUnitFolder(unitId: string): Promise<UnitFolder | null> {
  const unit = await getOrgUnit(unitId)
  // only a unit that keeps a Nextcloud folder has one: the same set the sidebar lists
  if (!unit || !unit.wants_nextcloud_folder) return null
  return (await listUnitFolders([unit]))[0] ?? null
}

/**
 * The folders one request has looked up. Every look-up costs the unit row, the ledger row and Nextcloud's whole
 * folder list, and one request asks more than once (a rename resolves its source, asks whether that is a unit's
 * top level, and resolves its destination): a lookup answers each question once for the request that made it.
 * Never shared between requests or kept: a rename or a folder that went away must show at the next request.
 */
export interface FolderLookup {
  /** findUnitFolder, answered once per unit id. */
  readonly unit: (unitId: string) => Promise<UnitFolder | null>
  /** listAllUnitFolders, answered once. */
  readonly all: () => Promise<UnitFolder[]>
}

export function createFolderLookup(): FolderLookup {
  const units = new Map<string, Promise<UnitFolder | null>>()
  let all: Promise<UnitFolder[]> | undefined
  return {
    unit: (unitId) => {
      let found = units.get(unitId)
      if (!found) {
        found = findUnitFolder(unitId)
        units.set(unitId, found)
      }
      return found
    },
    all: () => (all ??= listAllUnitFolders()),
  }
}

/**
 * An address path (what follows /files/ or /api/files/) as the path below the member's Nextcloud root. A first
 * segment that is a unit id becomes that unit's current mount point; anything else is returned unchanged (the
 * member's own folders, and a unit id that is not this customer's, which Nextcloud then answers as not found).
 * A lookup that cannot be answered is a 502 for the caller: the address is never guessed.
 */
export async function resolveUrlPath(urlPath: string, lookup: FolderLookup = createFolderLookup()): Promise<{ path: string; unit: UnitFolder | null }> {
  const rel = urlPath.replace(/^\/+/, '')
  const slash = rel.indexOf('/')
  const first = slash === -1 ? rel : rel.slice(0, slash)
  if (!isUnitSegment(first)) return { path: urlPath, unit: null }
  const unit = await lookup.unit(first.toLowerCase())
  if (!unit) return { path: urlPath, unit: null }
  return { path: unit.mountPoint + (slash === -1 ? '' : rel.slice(slash)), unit }
}

/** mount point -> folder, for turning listing entries into addresses. */
export function byMountPoint(folders: readonly UnitFolder[]): Map<string, UnitFolder> {
  return new Map(folders.map((f) => [f.mountPoint, f]))
}

interface ListingEntry {
  path: string
  name: string
  is_dir: boolean
}

/**
 * One entry of a listing as the files API answers it: a path whose first segment is a unit's mount point
 * gets the unit's id instead, and a folder at the top level that IS a unit's folder is named by the unit's
 * plain name. `entry.path` is relative to the member's Nextcloud root and percent-encoded, as Nextcloud
 * reports it. Entries of other folders are returned unchanged.
 */
export function toAddressEntry<T extends ListingEntry>(entry: T, folders: ReadonlyMap<string, UnitFolder>): T {
  const slash = entry.path.indexOf('/')
  const first = slash === -1 ? entry.path : entry.path.slice(0, slash)
  const folder = folders.get(safeDecode(first))
  if (!folder) return entry
  return {
    ...entry,
    path: folder.unitId + (slash === -1 ? '' : entry.path.slice(slash)),
    name: slash === -1 && entry.is_dir ? folder.name : entry.name,
  }
}

/**
 * The listing names of the top level when the folders could not be looked up: the customer's key is taken off
 * the mount points at least, so no listing shows it.
 */
export function plainTopLevelNames<T extends ListingEntry>(entries: readonly T[]): T[] {
  const key = ownKey()
  return entries.map((e) => (e.is_dir && !e.path.includes('/') ? { ...e, name: stripMountSuffix(e.name, key) } : e))
}

/**
 * A stale address (its first segment is a mount point: the namespaced name of an earlier release, a name from
 * before a rename, a plain name from before the namespace) as the current address, or null when the first
 * segment does not carry this customer's key or is not recognised as one of its folders. Matches the current
 * mount point of a unit's folder, then the unit fragment of the mount point, then a unit of that plain name when
 * exactly one has it. That last step matches by name only: the first release's bookmarks carry no unit fragment,
 * and once a unit is renamed nothing records the name its folder had, so a bookmark of a renamed unit can lead
 * to a unit that took the old name later. The address it leads to is only an address: Nextcloud lets a member
 * into the folders of their own units and answers anything else as not found.
 */
export async function currentAddress(urlPath: string): Promise<string | null> {
  const rel = urlPath.replace(/^\/+/, '')
  if (rel === '') return null
  const slash = rel.indexOf('/')
  const first = safeDecode(slash === -1 ? rel : rel.slice(0, slash))
  if (isUnitSegment(first)) return null
  const rest = slash === -1 ? '' : rel.slice(slash)
  const key = ownKey()
  // only an address that carries this customer's key is looked up: a plain name (a folder from before the
  // namespace) opens as it is, and an ordinary page load costs no lookup
  if (key === '' || mountKeyOf(first) !== key) return null
  const folders = await listAllUnitFolders()
  const exact = folders.find((f) => f.mountPoint === first)
  if (exact) return exact.unitId + rest
  const fragment = / \(([0-9a-f]{10})-([0-9a-f]{8})\)$/.exec(first)?.[2]
  const byFragment = fragment === undefined ? [] : folders.filter((f) => unitFragment(f.unitId) === fragment)
  if (byFragment.length === 1) return byFragment[0].unitId + rest
  const plain = stripMountSuffix(first, key)
  const named = folders.filter((f) => f.name === plain)
  return named.length === 1 ? named[0].unitId + rest : null
}

/**
 * True when `urlPath` is exactly the top level of a unit's folder (its address, or its current mount point).
 * The path is read the way the request is carried out: decoded until it is stable (sanitizeRelPath, which also
 * refuses dot segments and control characters), so an address encoded twice names the same folder here as it
 * does at Nextcloud. A path that guard refuses throws its 400 for the caller.
 */
export async function isUnitFolderRoot(urlPath: string, lookup: FolderLookup = createFolderLookup()): Promise<boolean> {
  const segments = sanitizeRelPath(urlPath).split('/').filter(Boolean)
  if (segments.length !== 1) return false
  const first = segments[0]
  if (isUnitSegment(first)) return (await lookup.unit(first.toLowerCase())) !== null
  // Nextcloud normalizes the paths it is given (NFC), so a decomposed spelling names the same folder
  const spelled = first.normalize('NFC')
  return (await lookup.all()).some((f) => f.mountPoint.normalize('NFC') === spelled)
}

/** An address path as it goes into a URL: every segment percent-encoded once, the separators kept. */
export function encodeAddress(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

/** What a member is told when they rename or move the top level of a unit's folder. */
export const UNIT_FOLDER_FIXED = 'Der Ordner eines Gremiums lässt sich hier nicht umbenennen oder verschieben. Er folgt dem Namen des Gremiums.'

/** What a member is told when they delete the top level of a unit's folder: it goes only with the unit. */
export const UNIT_FOLDER_KEPT = 'Der Ordner eines Gremiums lässt sich hier nicht löschen. Er verschwindet nur mit dem Gremium.'

/**
 * resolveUrlPath for a request handler: a lookup that cannot be answered ends the request as the other upstream
 * failures do (a plain German sentence, the detail in the server log), never with the raw error.
 */
export async function resolveAddress(
  urlPath: string, tag: string, context: Record<string, unknown> = {}, lookup: FolderLookup = createFolderLookup(),
): Promise<{ path: string; unit: UnitFolder | null }> {
  try {
    return await resolveUrlPath(urlPath, lookup)
  } catch (err) {
    if (isHttpError(err)) throw err
    const failure = describeUpstreamFailure(err, tag, { ...context, op: 'resolve-address' })
    throw error(failure.status, failure.message)
  }
}
