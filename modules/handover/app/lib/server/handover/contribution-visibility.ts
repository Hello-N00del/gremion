// modules/handover/app/lib/server/handover/contribution-visibility.ts
//
// Who may read the CONTENT of the stored contributions of an event.
//
// The refresh asks each provider with the rights of the person who asks (contributions.ts). The answer is stored in
// the event, and the event is read by more people than the one who asked: the other party, every witness, the
// members of the track's units and an admin. A provider that holds content with its own visibility (the minutes of a
// closed committee, boards) only vouches for the person it was asked for, so the stored content must not be handed
// on to somebody who could not have asked for it themself.
//
// The rule, applied wherever a contribution leaves the app (the event, the answer of a refresh, a sealed snapshot):
//   - an admin (it-admin) reads everything;
//   - anybody else reads the items of a contribution only when they belong to EVERY org unit it covers: the units of
//     the track's bindings now, and the units the answer was fetched for when the bindings changed since; content
//     that covers no unit at all is read by an admin only;
//   - for everybody else the entry stays (module, section, status, time) and its content is withheld:
//     `payload = WITHHELD_PAYLOAD`. The count is withheld too: a count would show that something is there.
// Membership is the roster (the roster port, access.ts), the narrowest reading of the providers' rules: it can only withhold
// more than a provider would have shown, never less. An entry without content (unavailable, inactive, an empty
// answer) is never touched and costs no lookup. A failing lookup is thrown, never read as "may see".
//
// The stored rows and the sealed snapshot are not changed; only what is handed out. The completeness gate is
// decided by the leaf and does not depend on who reads.
import type { HandoverAccess, HandoverUser } from './access'
import type { Contribution, EventView, SnapshotView } from './backend/events-client'
import { isLeafNotFound } from './roles'
import type { TracksClient } from './backend/tracks-client'

/** What a reader gets in place of content they may not read. */
export const WITHHELD_PAYLOAD = Object.freeze({ items: [] as never[], totalCount: 0, truncated: false, link: null, withheld: true as const })

const INSTALL_SCOPE = { admin: true, unitIds: [] as string[] }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Whether the contribution holds anything a reader could learn from (items or a count). */
export function hasContent(c: Pick<Contribution, 'status' | 'payload'>): boolean {
  if (c.status !== 'ok' || c.payload === null || c.payload === undefined) return false
  if (!isObject(c.payload)) return true
  if (c.payload.withheld === true) return false
  const items = c.payload.items
  const count = c.payload.totalCount
  return (Array.isArray(items) && items.length > 0) || (typeof count === 'number' && count > 0) || (!Array.isArray(items) && typeof count !== 'number')
}

/** The units a stored answer was fetched for (written by the refresh), or []. */
function fetchedFor(c: Pick<Contribution, 'payload'>): string[] {
  const ids = isObject(c.payload) ? c.payload.orgUnitIds : undefined
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
}

export interface ContributionVisibilityDeps {
  access: HandoverAccess
  tracks: Pick<TracksClient, 'get'>
}

export interface ContributionVisibility {
  forContributions: <C extends Contribution>(user: HandoverUser, trackId: string, contributions: readonly C[]) => Promise<C[]>
  forView: <V extends Pick<EventView, 'trackId' | 'contributions'>>(user: HandoverUser, view: V) => Promise<V>
  forSnapshot: <S extends Pick<SnapshotView, 'document'>>(user: HandoverUser, trackId: string, snapshot: S) => Promise<S>
}

export function createContributionVisibility(deps: ContributionVisibilityDeps): ContributionVisibility {
  async function forContributions<C extends Contribution>(user: HandoverUser, trackId: string, contributions: readonly C[]): Promise<C[]> {
    if (!contributions.some(hasContent)) return [...contributions]
    const scope = await deps.access.visibleUnitIds(user)
    if (scope.admin) return [...contributions]

    let bound: string[] | null
    try {
      const track = await deps.tracks.get(user.id, INSTALL_SCOPE, trackId)
      bound = [...new Set(track.bindings.flatMap((b) => [b.resolvedOrgUnitId ?? b.orgUnitId].filter((id): id is string => id !== null)))]
    } catch (err) {
      if (!isLeafNotFound(err, 'not_found')) throw err
      bound = null
    }
    const mine = new Set(scope.unitIds)
    return contributions.map((c) => {
      if (!hasContent(c)) return c
      // An entry that covers no unit at all is read by an admin only: `every` over nothing would let anybody read it.
      const units = bound === null ? [] : [...bound, ...fetchedFor(c)]
      const may = units.length > 0 && units.every((u) => mine.has(u))
      return may ? c : { ...c, payload: WITHHELD_PAYLOAD }
    })
  }

  return {
    forContributions,
    async forView(user, view) {
      if (!Array.isArray(view.contributions)) return view // nothing there, nothing to hide
      return { ...view, contributions: await forContributions(user, view.trackId, view.contributions) }
    },
    async forSnapshot(user, trackId, snapshot) {
      const doc = snapshot.document
      if (!isObject(doc) || !Array.isArray(doc.contributions)) return snapshot
      return { ...snapshot, document: { ...doc, contributions: await forContributions(user, trackId, doc.contributions as Contribution[]) } }
    },
  }
}
