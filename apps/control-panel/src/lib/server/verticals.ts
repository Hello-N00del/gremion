// The verticals the panel offers: every directory under verticals/ at the repository root that has a
// vertical.json. Adding one needs no code here. The glob is resolved when the panel is BUILT (Vite inlines
// the files), so the image needs the folder in its build context only, not at run time. The host's handlers
// and the container's verbs still decide whether a vertical loads.
import { VERTICAL_ID } from '../members'
import { DEFAULT_STRUCTURE_KINDS, type StructureKind, type StructureOffice, type StructureUnit } from '../structure-rules'

const manifests = import.meta.glob<{ id: string; name: string; start: string }>('../../../../../verticals/*/vertical.json', { eager: true, import: 'default' })
// what a new customer may begin with: each manifest names one of these two as its start
const starts = import.meta.glob<StartFile>('../../../../../verticals/*/{start,blueprint}.json', { eager: true, import: 'default' })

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

/** The parts of a blueprint the form reads; the container's loader holds the file to its full shape. */
interface StartFile {
  orgSchema?: StructureKind[]
  orgUnits: {
    key: string
    name: string
    kind: string
    parentKey: string | null
    visibility: StructureUnit['visibility']
    wantsMatrixRoom: boolean
    wantsNextcloudFolder: boolean
    childTerm?: string | null
    kindLabel?: string | null
    authority?: StructureUnit['authority']
  }[]
  seats: { orgUnitKey: string; name: string; electionMethod: string; isElected: boolean }[]
}

export interface StartingPoint {
  id: string
  kinds: StructureKind[]
  /** a parent stands before its units */
  units: StructureUnit[]
  offices: StructureOffice[]
}

/** The starting point of every vertical, in the order of the picker; keyed by the files' paths like verticalsOf. */
export function startingPointsOf(found: Record<string, { id: string; name: string; start: string }>, files: Record<string, StartFile>): StartingPoint[] {
  return Object.entries(found)
    .map(([path, m]) => {
      const file = files[path.replace(/vertical\.json$/, m.start)]
      if (!file) throw new Error(`verticals/${m.id}: the panel was built without its starting point ${m.start}`)
      const order: StartFile['orgUnits'] = []
      const below = (parentKey: string | null): void => {
        for (const u of file.orgUnits) if (u.parentKey === parentKey) below((order.push(u), u.key))
      }
      below(null)
      const at = (key: string | null): number => order.findIndex((u) => u.key === key)
      return {
        id: m.id,
        kinds: file.orgSchema ?? DEFAULT_STRUCTURE_KINDS,
        units: order.map((u) => ({
          name: u.name,
          kind: u.kind,
          parent: u.parentKey === null ? null : at(u.parentKey),
          visibility: u.visibility,
          room: u.wantsMatrixRoom,
          folder: u.wantsNextcloudFolder,
          childTerm: u.childTerm ?? null,
          kindLabel: u.kindLabel ?? null,
          authority: u.authority ?? 'deciding',
        })),
        offices: file.seats.map((o) => ({
          unit: at(o.orgUnitKey),
          title: o.name,
          by: o.isElected && o.electionMethod !== 'manual' ? ('election' as const) : ('appointment' as const),
        })),
      }
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1))
}

export const STARTING_POINTS: readonly StartingPoint[] = Object.freeze(startingPointsOf(manifests, starts))
