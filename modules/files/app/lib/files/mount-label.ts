// A group folder's Nextcloud mount point carries its customer's namespace key as a hidden suffix
// (lib/server/files/namespace.ts): " (<key>-<unit fragment>)" for a folder made today, " (<key>)" for one
// made by the first namespace release. Members are shown the plain unit name: this removes the suffix again.
// Client-safe (no server imports).

const UNIT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** True for an address segment that names a unit's folder: the unit id (lib/server/files/unit-folders.ts). */
export function isUnitSegment(segment: string): boolean {
  return UNIT_ID.test(segment)
}

/** The tail after a key inside the brackets: the optional unit fragment, then the closing bracket at the end of the name. */
const SUFFIX_TAIL = '(?:-[0-9a-f]{8})?\\)$'

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The key a mount point ends in, whichever customer's it is, or null for a name without a namespace suffix. */
export function mountKeyOf(name: string): string | null {
  return / \(([0-9a-f]{10})(?:-[0-9a-f]{8})?\)$/.exec(name)?.[1] ?? null
}

/**
 * True when a mount point is another customer's folder by the key it ends in. A name that merely ends in ten hex
 * digits in brackets ("Projekt (2024123456)") is not: the form with a unit fragment is only ever written by the
 * app, but the bare " (<key>)" form (the first namespace release) reads like such a name, so it counts as another
 * customer's only when nothing shows the folder is this unit's: the group it carries is the one the ledger records
 * (`ownsGroup`), or its mount point is the unit's own name (`unitName`).
 */
export function isOtherCustomersMount(
  mountPoint: string, key: string, proof: { ownsGroup?: boolean; unitName?: string } = {},
): boolean {
  const match = / \(([0-9a-f]{10})(-[0-9a-f]{8})?\)$/.exec(mountPoint)
  if (!match || match[1] === key) return false
  if (match[2] !== undefined) return true
  if (proof.ownsGroup === true) return false
  return proof.unitName === undefined || mountPoint.trim() !== proof.unitName.trim()
}

/** `name` without this customer's key suffix; unchanged when it does not end in it, when there is no key, or when nothing would be left. */
export function stripMountSuffix(name: string, key: string): string {
  if (key === '') return name
  const match = new RegExp(` \\(${escapeRegExp(key)}${SUFFIX_TAIL}`).exec(name)
  if (!match || match.index === 0) return name
  return name.slice(0, match.index)
}
