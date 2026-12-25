// The verticals the panel offers: every directory under verticals/ at the repository root that has a
// vertical.json. Adding one needs no code here. The glob is resolved when the panel is BUILT (Vite inlines
// the files), so the image needs the folder in its build context only, not at run time. The host's handlers
// and the container's verbs still decide whether a vertical loads.
import { VERTICAL_ID } from '../members'

const manifests = import.meta.glob<{ id: string; name: string }>('../../../../../verticals/*/vertical.json', { eager: true, import: 'default' })

/** The picker's entries from the manifests, keyed by their path. Refuses one the container's loader would
 *  not load by its folder name, so that the build fails instead of offering it. */
export function verticalsOf(found: Record<string, { id: string; name: string }>): { id: string; label: string }[] {
  // a glob that matches nothing is not an error for Vite: fail loudly instead of drawing an empty picker
  if (Object.keys(found).length === 0) throw new Error('the panel was built without verticals/: it has no vertical to offer')
  return Object.entries(found)
    .map(([path, m]) => {
      const folder = path.split('/').at(-2) ?? ''
      if (!VERTICAL_ID.test(folder) || m?.id !== folder || typeof m.name !== 'string' || !m.name) {
        throw new Error(`verticals/${folder}/vertical.json: needs "id" equal to its folder name and a non-empty "name"`)
      }
      return { id: folder, label: `${m.name} (${folder})` }
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}

export const VERTICALS: readonly { id: string; label: string }[] = Object.freeze(verticalsOf(manifests))

export const isKnownVertical = (v: string): boolean => VERTICAL_ID.test(v) && VERTICALS.some((x) => x.id === v)
