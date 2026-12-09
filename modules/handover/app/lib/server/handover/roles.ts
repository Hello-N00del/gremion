// modules/handover/app/lib/server/handover/roles.ts
//
// Who may do what with a handover event, in ONE table (ROLE_MATRIX) that every event route goes through.
//
//   action          who
//   create          admin      (from a proposal or by hand)
//   designate       admin      (the signatories)
//   removeIncoming  admin      (a proposed incoming person is dropped)
//   transition      admin or the outgoing person of the event
//   gap, step       admin or the outgoing person
//   refresh         admin or the outgoing person (the contributions of the modules)
//   ask             the incoming person (signatory `incoming`) of the event: nobody else, an admin included
//   answer          the outgoing person
//   read            an admin, a party of the event (outgoing, incoming or any signatory) or anybody who sees the track
//   sign            the designated signatory, themself
//   finish          an admin, the outgoing person or any signatory (it only repeats the last step of a signature)
//
// "Admin" is the install admin (the it-admin role), read through the HandoverAccess port of ./access.ts: the same
// seam as the tracks. "Sees the track" means: a member of a unit the track is bound to (a role binding counts
// through the unit its role sits in), and the track is not archived. It is NOT the leaf's per-person rule for a
// track, which also shows a track to the signatories of ANY of its events: events are not tracks, and a witness of
// one handover must not read another on the same track. A signatory sees the events they are a party of, by the
// event itself. The track is read with the install's own scope and the units are compared here.
//
// Seeing an event is not reading everything in it: the CONTENT of the module contributions goes only to an admin
// or to a person who belongs to every unit it covers (contribution-visibility.ts, applied by events-service.ts).
//
// Every route answers 404 not_found for an event the person cannot see, with the same body as an id that does
// not exist, and 403 forbidden only when the person can see the event but lacks the role. The leaf does not know
// who asks (it only applies the guard and records the actor), so this is where the visibility of an event lives.
import { handoverAccess, type HandoverAccess, type HandoverUser } from './access'
import { EventsServiceError, eventsClient, type EventsClient, type EventView } from './backend/events-client'
import { HandoverServiceError } from './backend/http'
import { tracksClient, type TrackView, type TracksClient } from './backend/tracks-client'

export type EventAction =
  | 'create'
  | 'designate'
  | 'removeIncoming'
  | 'transition'
  | 'gap'
  | 'step'
  | 'refresh'
  | 'ask'
  | 'answer'
  | 'read'
  | 'sign'
  | 'finish'

/** How a person stands to an event. */
export type Relation = 'admin' | 'outgoing' | 'incoming' | 'signatory'

export const ROLE_MATRIX: Readonly<Record<EventAction, readonly Relation[]>> = Object.freeze({
  create: ['admin'],
  designate: ['admin'],
  removeIncoming: ['admin'],
  transition: ['admin', 'outgoing'],
  gap: ['admin', 'outgoing'],
  step: ['admin', 'outgoing'],
  refresh: ['admin', 'outgoing'],
  ask: ['incoming'],
  answer: ['outgoing'],
  read: ['admin', 'outgoing', 'incoming', 'signatory'],
  sign: ['signatory'],
  finish: ['admin', 'outgoing', 'signatory'],
})

type Parties = Pick<EventView, 'outgoingUserId' | 'signatories'>

/** The relations of a person to an event: admin, the outgoing person of it, an incoming or any signatory. */
export function relationsOf(userId: string, event: Parties, admin: boolean): Set<Relation> {
  const relations = new Set<Relation>()
  if (admin) relations.add('admin')
  if (event.outgoingUserId === userId) relations.add('outgoing')
  for (const s of event.signatories) {
    if (s.userId !== userId) continue
    relations.add('signatory')
    if (s.partyKind === 'outgoing') relations.add('outgoing')
    if (s.partyKind === 'incoming') relations.add('incoming')
  }
  return relations
}

export function mayDo(action: EventAction, relations: ReadonlySet<Relation>): boolean {
  return ROLE_MATRIX[action].some((r) => relations.has(r))
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** An id in a route is anything a caller typed: one that is no guid names nothing. */
export const isEventId = (value: string): boolean => GUID.test(value)

const notFound = (): EventsServiceError => new EventsServiceError(404, 'not_found')
const forbidden = (): EventsServiceError => new EventsServiceError(403, 'forbidden')

export interface EventSeen {
  view: EventView
  relations: ReadonlySet<Relation>
  admin: boolean
}

export interface EventAccessDeps {
  events: Pick<EventsClient, 'get'>
  access: HandoverAccess
  /** Whether the person sees the track (the tracks' visibility rule). */
  trackVisible(user: HandoverUser, trackId: string): Promise<boolean>
}

export interface EventAccess {
  /** The event and the person's relations to it, or null when they cannot see it (or it does not exist). */
  seeing: (user: HandoverUser, eventId: string) => Promise<EventSeen | null>
  /** `seeing`, then the role: 404 not_found, or 403 forbidden for a visible event the role does not allow. */
  authorize: (user: HandoverUser, eventId: string, action: EventAction) => Promise<EventSeen>
  /** 403 forbidden unless the person is an admin (create has no event to hide behind). */
  requireAdmin: (user: HandoverUser) => Promise<void>
}

export function createEventAccess(deps: EventAccessDeps): EventAccess {
  async function seeing(user: HandoverUser, eventId: string): Promise<EventSeen | null> {
    if (!isEventId(eventId)) return null
    let view: EventView
    try {
      view = await deps.events.get(user.id, eventId.toLowerCase())
    } catch (err) {
      // only "there is no such event": a leaf that is down or whose database is blocked is not "not found"
      if (isLeafNotFound(err, 'event_not_found')) return null
      throw err
    }
    const admin = (await deps.access.visibleUnitIds(user)).admin
    const relations = relationsOf(user.id, view, admin)
    const involved = relations.size > 0 || view.incomingUserId === user.id
    if (!involved && !(await deps.trackVisible(user, view.trackId))) return null
    return { view, relations, admin }
  }

  return {
    seeing,
    async authorize(user, eventId, action) {
      const seen = await seeing(user, eventId)
      if (!seen) throw notFound()
      if (action !== 'read' && !mayDo(action, seen.relations)) throw forbidden()
      return seen
    },
    async requireAdmin(user) {
      if (!(await deps.access.visibleUnitIds(user)).admin) throw forbidden()
    },
  }
}

/** A leaf 404 that says the thing is not there (`code`); any other refusal or failure is not that answer. */
export function isLeafNotFound(err: unknown, ...codes: string[]): boolean {
  return err instanceof HandoverServiceError && err.status === 404 && err.code !== undefined && codes.includes(err.code)
}

/** Whether a track is bound to one of the units (a role binding by the unit its role sits in). */
export function trackBoundToUnits(track: Pick<TrackView, 'bindings'>, unitIds: readonly string[]): boolean {
  const mine = new Set(unitIds)
  return track.bindings.some((b) => (b.resolvedOrgUnitId !== null && mine.has(b.resolvedOrgUnitId)) || (b.orgUnitId !== null && mine.has(b.orgUnitId)))
}

export interface TrackVisibilityDeps {
  tracks: Pick<TracksClient, 'get' | 'list'>
  access: HandoverAccess
}

export interface TrackVisibility {
  /** Whether the person sees the track by their units (an admin: every track, archived ones too). */
  trackVisible: (user: HandoverUser, trackId: string) => Promise<boolean>
  /** The ids of the tracks the person sees by their units. */
  visibleTrackIds: (user: HandoverUser) => Promise<ReadonlySet<string>>
}

const INSTALL_SCOPE = { admin: true, unitIds: [] as string[] }

export function createTrackVisibility(deps: TrackVisibilityDeps): TrackVisibility {
  return {
    async trackVisible(user, trackId) {
      const scope = await deps.access.visibleUnitIds(user)
      if (scope.admin) return true
      let track: TrackView
      try {
        track = await deps.tracks.get(user.id, INSTALL_SCOPE, trackId)
      } catch (err) {
        if (isLeafNotFound(err, 'not_found')) return false
        throw err
      }
      return track.archivedAt === null && trackBoundToUnits(track, scope.unitIds)
    },
    async visibleTrackIds(user) {
      const scope = await deps.access.visibleUnitIds(user)
      const tracks = await deps.tracks.list(user.id, INSTALL_SCOPE)
      return new Set(tracks.filter((t) => scope.admin || (t.archivedAt === null && trackBoundToUnits(t, scope.unitIds))).map((t) => t.id))
    },
  }
}

const defaultVisibility = createTrackVisibility({ tracks: tracksClient, access: handoverAccess })

/** The ids of the tracks the person sees by their units (see the file header). */
export const visibleTrackIds = defaultVisibility.visibleTrackIds

const defaultAccess = createEventAccess({ events: eventsClient, access: handoverAccess, trackVisible: defaultVisibility.trackVisible })

export const seeing = defaultAccess.seeing
export const authorizeEvent = defaultAccess.authorize
export const requireAdmin = defaultAccess.requireAdmin
