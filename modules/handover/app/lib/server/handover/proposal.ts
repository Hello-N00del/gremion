// modules/handover/app/lib/server/handover/proposal.ts
//
// The turnover proposals: which offices are about to change hands, so an admin can start a handover from one.
// Nothing is stored; the list is computed from the tracks (the leaf), the open and signed events (the leaf) and the
// kernel's role assignments and unit memberships (kernel-reads.ts).
//
// The rules (pinned):
//  - ROLE-bound track (a binding to a role): an assignment of that role whose end date is within `windowDays` of
//    today (the track's own window unless the call names one) proposes an event. An end date in the PAST is still
//    proposed (a late handover) until an event of that person and term is signed or open. An assignment without an
//    end date proposes nothing (and never throws): its start date is nullable too.
//    outgoing = the holder of the assignment. incoming = the holder of another assignment of the same role that
//    starts on or after the outgoing one ends (the earliest; a null start date is no successor), else null: the
//    outgoing assignment is deleted on archive, so a missing successor is the normal case. The same person on both
//    sides drops the incoming person. Two holders of one office are two proposals.
//  - UNIT-bound track (a binding to an org unit): a member of that unit whose term ends from today to the end of
//    the window proposes an event, with no incoming person.
//  - One proposal per (track, outgoing person); the earliest end wins. An open event (not SIGNED) of that person
//    on that track hides it, so does a SIGNED one of the same term end.
//  - An archived track proposes nothing.
import { addDays } from './days'
import { eventsClient, type EventsClient, type EventSummary } from './backend/events-client'
import { tracksClient, type TracksClient, type TrackView } from './backend/tracks-client'
import { kernelReads, type KernelReads, type RoleAssignmentRow } from './kernel-reads'

export interface ProposedPerson {
  userId: string
  displayName: string
}

export interface Proposal {
  trackId: string
  roleId: string | null
  /** The org unit the role sits in, or the unit itself. */
  unitId: string
  outgoing: ProposedPerson
  incoming: ProposedPerson | null
  /** YYYY-MM-DD */
  termEnd: string
}

export interface ProposalDeps {
  tracks: Pick<TracksClient, 'list'>
  events: Pick<EventsClient, 'list'>
  kernel: KernelReads
}

export interface ProposeOptions {
  now: Date
  /** Overrides the window of every track. */
  windowDays?: number
  /** The person the leaf is asked for (the proposals are an install view; any id names the caller in the leaf's log). */
  actorId?: string
}

interface Draft {
  trackId: string
  roleId: string | null
  unitId: string
  outgoingId: string
  incomingId: string | null
  termEnd: string
}

const dayOf = (d: Date): string => d.toISOString().slice(0, 10)

/** The earliest assignment of the role that starts on or after `endDate`, or null. */
function successorOf(outgoing: RoleAssignmentRow, all: readonly RoleAssignmentRow[]): RoleAssignmentRow | null {
  const later = all
    .filter((a) => a.id !== outgoing.id && a.roleId === outgoing.roleId && a.startDate !== null && a.startDate >= outgoing.endDate!)
    .sort((a, b) => (a.startDate! !== b.startDate! ? (a.startDate! < b.startDate! ? -1 : 1) : a.id < b.id ? -1 : 1))
  return later[0] ?? null
}

export interface Proposer {
  proposeTurnovers: (opts: ProposeOptions) => Promise<Proposal[]>
}

export function createProposer(deps: ProposalDeps): Proposer {
  return {
    async proposeTurnovers(opts) {
      const actorId = opts.actorId ?? 'handover-proposals'
      const today = dayOf(opts.now)
      const tracks = (await deps.tracks.list(actorId, { admin: true, unitIds: [] })).filter((t: TrackView) => t.archivedAt === null)
      if (tracks.length === 0) return []
      // asked per track: the leaf lists at most the newest 500, and an open event of this track must not drop out
      // of the dedupe because other tracks have newer ones
      const events = (await Promise.all(tracks.map((t) => deps.events.list(actorId, { trackId: t.id })))).flat()

      const roleIds = [...new Set(tracks.flatMap((t) => t.bindings.flatMap((b) => (b.kind === 'role' && b.roleId ? [b.roleId] : []))))]
      const unitIds = [...new Set(tracks.flatMap((t) => t.bindings.flatMap((b) => (b.kind === 'org_unit' && b.orgUnitId ? [b.orgUnitId] : []))))]
      const [assignments, members] = await Promise.all([deps.kernel.roleAssignments(roleIds), deps.kernel.unitMembers(unitIds)])

      const drafts = new Map<string, Draft>()
      const keep = (d: Draft): void => {
        const key = `${d.trackId}\u0000${d.outgoingId}`
        const known = drafts.get(key)
        if (!known || d.termEnd < known.termEnd) drafts.set(key, d)
      }
      const handled = (trackId: string, outgoingId: string, termEnd: string): boolean =>
        events.some((e: EventSummary) => e.trackId === trackId && e.outgoingUserId === outgoingId && (e.state !== 'SIGNED' || e.termEnd === termEnd))

      for (const track of tracks) {
        const limit = addDays(today, opts.windowDays ?? track.proposalWindowDays)
        for (const binding of track.bindings) {
          if (binding.kind === 'role' && binding.roleId && binding.resolvedOrgUnitId) {
            const ofRole = assignments.filter((a) => a.roleId === binding.roleId)
            for (const a of ofRole) {
              if (a.endDate === null || a.endDate > limit || handled(track.id, a.userId, a.endDate)) continue
              const next = successorOf(a, ofRole)
              keep({
                trackId: track.id,
                roleId: binding.roleId,
                unitId: binding.resolvedOrgUnitId,
                outgoingId: a.userId,
                incomingId: next && next.userId !== a.userId ? next.userId : null,
                termEnd: a.endDate,
              })
            }
          } else if (binding.kind === 'org_unit' && binding.orgUnitId) {
            for (const m of members.filter((x) => x.orgUnitId === binding.orgUnitId)) {
              if (m.termEnd === null || m.termEnd < today || m.termEnd > limit || handled(track.id, m.userId, m.termEnd)) continue
              keep({ trackId: track.id, roleId: null, unitId: binding.orgUnitId, outgoingId: m.userId, incomingId: null, termEnd: m.termEnd })
            }
          }
        }
      }

      const list = [...drafts.values()]
      const names = await deps.kernel.displayNames([...new Set(list.flatMap((d) => (d.incomingId ? [d.outgoingId, d.incomingId] : [d.outgoingId])))])
      const person = (userId: string): ProposedPerson => ({ userId, displayName: names.get(userId) ?? userId })
      return list
        .sort((a, b) => (a.termEnd !== b.termEnd ? (a.termEnd < b.termEnd ? -1 : 1) : a.trackId !== b.trackId ? (a.trackId < b.trackId ? -1 : 1) : a.outgoingId < b.outgoingId ? -1 : 1))
        .map((d) => ({
          trackId: d.trackId,
          roleId: d.roleId,
          unitId: d.unitId,
          outgoing: person(d.outgoingId),
          incoming: d.incomingId === null ? null : person(d.incomingId),
          termEnd: d.termEnd,
        }))
    },
  }
}

const defaultProposer = createProposer({ tracks: tracksClient, events: eventsClient, kernel: kernelReads })

/** See the file header. */
export const proposeTurnovers = defaultProposer.proposeTurnovers
