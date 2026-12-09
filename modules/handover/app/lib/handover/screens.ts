// modules/handover/app/lib/handover/screens.ts
//
// The shapes the second set of handover screens (start, designate, event, snapshot, end of term) get from their loads:
// plain data, with names already resolved, so a component renders and never asks. Client-safe: types only.
import type { EventView, HandoverState } from '$lib/server/handover/backend/events-client'

export interface PersonOption {
  userId: string
  name: string
  /** The org units the person is a member of. */
  unitIds: string[]
}

export interface EventScreen {
  event: EventView
  track: { id: string; name: string } | null
  /** gate item id ('step:<module>:<step>' included) and step key -> the text of the item. */
  labels: Record<string, string>
  /** user id -> name. A person the identity provider does not know shows as their id. */
  people: Record<string, string>
  viewerId: string
  admin: boolean
  /** Transition, gaps, steps and a refresh of the contributions: an admin or the outgoing person, until the content is frozen. */
  canEdit: boolean
  /** The incoming person asks, until SIGNED. */
  canAsk: boolean
  /** The outgoing person answers, until SIGNED. */
  canAnswer: boolean
  /** The viewer's own signatory row that is still to sign (state HANDOFF, not frozen), or null: a non-signatory has none. */
  mySignatoryId: string | null
  /** The viewer may sign now: mySignatoryId is set. */
  canSign: boolean
  /** A designated person who still had to sign was erased: the floor cannot be met until an admin replaces them. */
  vacant: boolean
  /** The state the next transition leads to (READY, HANDOFF), or null (HANDOFF and SIGNED leave by signing). */
  nextState: 'READY' | 'HANDOFF' | null
}

export interface DesignateScreen {
  event: EventView
  track: { id: string; name: string; countersignRequired: boolean } | null
  /** Members of the units the track is bound to. */
  members: PersonOption[]
  /** Everybody else the install knows (the free pick: a witness, a person of another unit). */
  others: PersonOption[]
  /** The units the track is bound to. */
  unitIds: string[]
  /** The leaf refuses a change: somebody has signed (and nobody is vacant) or the content is frozen. */
  locked: boolean
  frozen: boolean
}

export interface ProposalCard {
  trackId: string
  trackName: string
  outgoing: { userId: string; name: string }
  incoming: { userId: string; name: string } | null
  termEnd: string
}

export interface TrackChoice {
  id: string
  name: string
  unitIds: string[]
}

export interface StartScreen {
  proposals: ProposalCard[]
  /** The proposals could not be read: an empty list then means "unknown", not "none". */
  proposalsUnavailable: boolean
  tracks: TrackChoice[]
  people: PersonOption[]
}

export interface TermEventCard {
  id: string
  trackName: string
  state: HandoverState
  outgoingName: string
  incomingName: string | null
  termEnd: string | null
  snapshotId: string | null
}

export interface TermScreen {
  from: string
  to: string
  badRange: boolean
  events: TermEventCard[]
}

export interface SnapshotListItem {
  id: string
  termEnd: string | null
  signedAt: string | null
}
