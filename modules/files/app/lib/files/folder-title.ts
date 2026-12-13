/**
 * What the page of an open folder is titled: the folder's own name. A unit's folder is addressed by the
 * unit id, so its first segment is shown by the unit's name (`unitNames`: address segment -> name).
 * The top level has no folder to name; the caller shows the area's name there.
 */
export function folderTitle(path: string, unitNames: Record<string, string> = {}): string {
  const segments = path.split('/').filter(Boolean)
  const last = segments[segments.length - 1]
  if (last === undefined) return ''
  return segments.length === 1 ? (unitNames[last] ?? last) : last
}
