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

/** `name` without this customer's key suffix; unchanged when it does not end in it, when there is no key, or when nothing would be left. */
export function stripMountSuffix(name: string, key: string): string {
  if (key === '') return name
  const match = new RegExp(` \\(${escapeRegExp(key)}${SUFFIX_TAIL}`).exec(name)
  if (!match || match.index === 0) return name
  return name.slice(0, match.index)
}
