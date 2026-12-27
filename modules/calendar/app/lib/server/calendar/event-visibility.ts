// Who sees the date of a calendar event. One rule, used by every reader of events on the server before
// anything leaves it. A person sees an event when one of these holds:
//   - it names no committee;
//   - at least one of its committees is one the person may see: open to all members (guests read the dates of
//     open committees too), or one on whose roster the person is, or the person sees all governance;
//   - it is marked public (isPublic: somebody put it into the shared calendar);
//   - the election automation entered it (source 'helios'): people outside the committee may be entitled to
//     vote. No request body sets the source; the type and the title, which a person chooses, count for nothing;
//   - the person made it.
// An event of an open and a closed committee is shown whole: the list of committees names the closed one anyway.
// Without a signed-in person the answer is empty.
// A failed look-up leaves dates out, and the caller can tell: an outage is not an answer about the person.
// A list says that a look-up failed whatever it holds, so that saying it tells nothing about the events.
// Writing has its own rule (event-authz.ts).

import { getOrgUnitIdsForUser, listOrgUnits } from '$lib/server/governance/org-units-db'
import { canSeeOrgUnit, seesAllGovernance, type OrgUnitVisibility } from '$lib/server/governance/visibility'
import type { Role } from '$lib/auth'
import type { EventSource } from './backend/port'

/** The signed-in person, as visibility.ts takes one. Declared here because the lint run over modules/ cannot
 *  resolve the kernel's types, and a union with an unresolved one is an error to it. */
export interface EventViewer {
  readonly id: string
  readonly roles: readonly Role[]
}

/** What the rule reads of an event. */
export interface AudienceEvent {
  readonly committeeIds: readonly string[]
  readonly isPublic: boolean
  readonly createdBy: string
  readonly source: EventSource
}

export interface VisibleEventsOptions {
  /** The viewer's roster units, where the caller has read them already. */
  readonly memberOf?: ReadonlySet<string>
  /** The committees' visibility by id, where the caller has read the list already. */
  readonly committees?: ReadonlyMap<string, OrgUnitVisibility>
  /** Called when a look-up failed, so that the answer can be short of events of closed committees. */
  readonly onLookupFailed?: () => void
  /** Make the look-ups whatever the events are, so that onLookupFailed depends on the look-ups alone. A person
   *  who sees all governance needs none. */
  readonly lookUpAlways?: boolean
  /** Called when a look-up failed and events were left out: the person may see them after all. */
  readonly onLeftOutUnchecked?: () => void
}

interface Audience {
  readonly visibilityOf: ReadonlyMap<string, OrgUnitVisibility>
  readonly memberOf: ReadonlySet<string>
}

function maySee(viewer: EventViewer, event: AudienceEvent, audience: Audience): boolean {
  if (event.committeeIds.length === 0 || event.isPublic === true || event.source === 'helios') return true
  if (seesAllGovernance(viewer) || event.createdBy === viewer.id) return true
  return event.committeeIds.some((id) => {
    // A committee the list does not name counts as closed.
    const visibility = audience.visibilityOf.get(id) ?? 'committee_only'
    return visibility === 'all_members' || canSeeOrgUnit(viewer, { visibility }, audience.memberOf.has(id))
  })
}

/** A look-up that answers `empty` when it fails: unknown counts as closed and as not a member. */
async function lookUp<T>(what: string, read: () => Promise<T>, empty: T, onFailed?: () => void): Promise<T> {
  try {
    return await read()
  } catch (err) {
    // The class only: an error text can repeat what was asked for.
    console.error(`[calendar] the ${what} look-up failed:`, err instanceof Error ? err.name : typeof err)
    onFailed?.()
    return empty
  }
}

async function readCommittees(): Promise<ReadonlyMap<string, OrgUnitVisibility>> {
  return new Map((await listOrgUnits()).map((u) => [u.id, u.visibility]))
}

/**
 * The events of `events` that `viewer` may see, in the order given. At most one committee query and one
 * membership query for the whole list, and none when no answer can depend on them (see lookUpAlways).
 */
export async function visibleEvents<T extends AudienceEvent>(
  viewer: EventViewer | null | undefined,
  events: readonly T[],
  options: VisibleEventsOptions = {},
): Promise<T[]> {
  if (!viewer) return []
  const known: Audience = { visibilityOf: new Map(), memberOf: options.memberOf ?? new Set() }
  const always = options.lookUpAlways === true && !seesAllGovernance(viewer)
  if (!always && events.every((e) => maySee(viewer, e, known))) return [...events]

  let failed = false
  const onFailed = () => {
    if (!failed) options.onLookupFailed?.()
    failed = true
  }
  const [visibilityOf, memberOf] = await Promise.all([
    options.committees ??
      lookUp('committee', readCommittees, new Map<string, OrgUnitVisibility>(), onFailed),
    options.memberOf ??
      lookUp(
        'membership',
        async () => new Set(await getOrgUnitIdsForUser(viewer.id)),
        new Set<string>(),
        onFailed,
      ),
  ])
  const seen = events.filter((e) => maySee(viewer, e, { visibilityOf, memberOf }))
  if (failed && seen.length < events.length) options.onLeftOutUnchecked?.()
  return seen
}

/**
 * One event, as read by its id: the event when `viewer` may see it, null when not or when there is none, and
 * 'unchecked' when a failed look-up leaves that open.
 */
export async function visibleEvent<T extends AudienceEvent>(
  viewer: EventViewer,
  found: T | null | undefined,
  options: VisibleEventsOptions = {},
): Promise<T | 'unchecked' | null> {
  let unchecked = false
  const [event] = await visibleEvents(viewer, found ? [found] : [], {
    ...options,
    onLeftOutUnchecked: () => {
      unchecked = true
    },
  })
  return event ?? (unchecked ? 'unchecked' : null)
}

/**
 * For a reader that answers per committee: the ids of `unitIds` whose dates `viewer` may read, which is all
 * of them less those that no longer exist (an id the list does not name). Null when the viewer may not see the
 * dates of one that does exist, or when that could not be checked. When the list cannot be read, no id is
 * taken for gone and each counts as not public. An administrator gets every id, and no list is read.
 */
export async function readableCommittees(
  viewer: EventViewer | null | undefined,
  unitIds: readonly string[],
): Promise<readonly string[] | null> {
  if (!viewer) return null
  if (seesAllGovernance(viewer)) return unitIds
  const committees = await lookUp('committee', readCommittees, null)
  const existing = committees ? unitIds.filter((id) => committees.has(id)) : unitIds
  // One event per committee that nothing but the committee could show: not public, entered by hand, made by nobody.
  const asked = existing.map((id) => ({ committeeIds: [id], isPublic: false, createdBy: '', source: 'manual' as const }))
  const seen = await visibleEvents(viewer, asked, { committees: committees ?? new Map() })
  return seen.length === asked.length ? existing : null
}
