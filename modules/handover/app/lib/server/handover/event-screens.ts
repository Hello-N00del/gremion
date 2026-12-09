// modules/handover/app/lib/server/handover/event-screens.ts
//
// What the loads of the second set of handover screens read: the event, the designation, the start screen, the
// end-of-term view, the sealed snapshot, and the two small additions to the track screens (the snapshots of a track, the
// count of upcoming turnovers). Everything goes through the services that already decide who may see what
// (events-service.ts over roles.ts): this file only asks them and shapes the answer for a component, with names
// resolved. A person who may not see an event gets the service's 404 here, before anything else is read.
import { m } from '$lib/i18n/paraglide/messages.js'
import { MODULE_MANIFESTS } from '$lib/modules/registry'
import { isDay } from '$lib/handover/format'
import { isErasedUserId } from '$lib/handover/gate-view'
import { sectionLabel, type SectionType } from '$lib/handover/meta'
import { sectionHeading } from '$lib/handover/track-card'
import type { DesignateScreen, EventScreen, PersonOption, ProposalCard, SnapshotListItem, StartScreen, TermEventCard, TermScreen, TrackChoice } from '$lib/handover/screens'
import { listOrgUnitMembers } from '$lib/server/governance/org-units-db'
import { visibleUnitIds, type HandoverUser } from './access'
import { EventsServiceError, type EventSummary, type EventView, type SnapshotView } from './backend/events-client'
import { tracksClient, type TrackView } from './backend/tracks-client'
import { getEvent, listEvents, listProposals, readSnapshot } from './events-service'
import { verifyIntegrity } from './export'
import { displayNamesOf, knownPeople, type KnownPerson } from './kernel-reads'
import { isLeafNotFound, mayDo, relationsOf } from './roles'

const INSTALL_SCOPE = { admin: true, unitIds: [] as string[] }
const forbidden = (): EventsServiceError => new EventsServiceError(403, 'forbidden')

/** The units a track is bound to (a role binding by the unit its role sits in). */
function unitsOf(track: Pick<TrackView, 'bindings'>): string[] {
  return [...new Set(track.bindings.map((b) => b.resolvedOrgUnitId ?? b.orgUnitId).filter((id): id is string => id !== null))]
}

async function trackOrNull(user: HandoverUser, trackId: string): Promise<TrackView | null> {
  try {
    return await tracksClient.get(user.id, INSTALL_SCOPE, trackId)
  } catch (err) {
    if (isLeafNotFound(err, 'not_found')) return null
    throw err
  }
}

async function requireAdminScope(user: HandoverUser): Promise<void> {
  if (!(await visibleUnitIds(user)).admin) throw forbidden()
}

/** The text of a step of a module (its manifest names the catalogue key); the step's id when this build does not know it. */
function stepLabel(moduleId: string, stepId: string): string {
  const key = MODULE_MANIFESTS.find((man) => man.id === moduleId)?.handover?.requiredSteps.find((s) => s.id === stepId)?.labelKey
  const messages = m as unknown as Record<string, ((vars?: Record<string, string>) => string) | undefined>
  const message = key !== undefined && Object.hasOwn(messages, key) ? messages[key] : undefined
  if (message) return message()
  const moduleName = Object.hasOwn(messages, `handover.track.module.${moduleId}`) ? messages[`handover.track.module.${moduleId}`]!() : moduleId
  return m['handover.event.steps.unknown']({ step: stepId, module: moduleName })
}

function moduleName(moduleId: string): string {
  const messages = m as unknown as Record<string, (() => string) | undefined>
  const key = `handover.track.module.${moduleId}`
  return Object.hasOwn(messages, key) ? messages[key]!() : moduleId
}

/** The ids of every person an event names: the parties, the questions and the people the modules put into their items. */
function peopleOf(view: EventView): string[] {
  const ids = new Set<string>([view.outgoingUserId, ...view.signatories.map((s) => s.userId)])
  if (view.incomingUserId) ids.add(view.incomingUserId)
  for (const q of view.questions) {
    ids.add(q.askedBy)
    if (q.answeredBy) ids.add(q.answeredBy)
  }
  for (const c of view.contributions) {
    const items = (c.payload as { items?: unknown } | null)?.items
    if (!Array.isArray(items)) continue
    for (const item of items) {
      const assignee = (item as { assignee?: unknown } | null)?.assignee
      if (typeof assignee === 'string' && assignee !== '') ids.add(assignee)
    }
  }
  return [...ids]
}

const sorted = <T extends { name: string }>(list: T[]): T[] => list.sort((a, b) => a.name.localeCompare(b.name, 'de') || 0)

/** The event page: the event and everything a component needs to render it for this person. */
export async function loadEventScreen(user: HandoverUser, eventId: string): Promise<EventScreen> {
  const event = await getEvent(user, eventId)
  const admin = (await visibleUnitIds(user)).admin
  const relations = relationsOf(user.id, event, admin)
  const open = event.state !== 'SIGNED'
  const editable = open && !event.frozen

  const [track, sections, names] = await Promise.all([
    trackOrNull(user, event.trackId),
    tracksClient.listSections(user.id, INSTALL_SCOPE, event.trackId).catch((err: unknown) => {
      if (isLeafNotFound(err, 'not_found', 'track_not_found')) return []
      throw err
    }),
    displayNamesOf(peopleOf(event)),
  ])

  const labels: Record<string, string> = {}
  for (const s of sections) labels[s.id] = sectionHeading(s)
  for (const item of event.gate.items) {
    if (item.id in labels) continue
    if (item.id.startsWith('step:')) {
      const [moduleId = '', ...rest] = item.id.slice(5).split(':')
      labels[item.id] = stepLabel(moduleId, rest.join(':'))
    } else if (item.id.startsWith('contribution:')) {
      const [moduleId = '', ...rest] = item.id.slice(13).split(':')
      const type = rest.join(':')
      labels[item.id] = `${moduleName(moduleId)}: ${type === '' ? '' : sectionLabelOr(type)}`
    }
  }
  for (const step of event.steps) labels[step.key] = stepLabel(step.moduleId, step.stepId)

  const mine = event.state === 'HANDOFF' && !event.frozen ? event.signatories.find((s) => s.userId === user.id && s.signedAt === null) : undefined
  const state = event.state
  return {
    event,
    track: track ? { id: track.id, name: track.name } : null,
    labels,
    people: Object.fromEntries(names),
    viewerId: user.id,
    admin,
    canEdit: editable && mayDo('transition', relations),
    canAsk: open && mayDo('ask', relations),
    canAnswer: open && mayDo('answer', relations),
    mySignatoryId: mine?.id ?? null,
    canSign: mine !== undefined,
    vacant: open && event.signatories.some((s) => s.signedAt === null && isErasedUserId(s.userId)),
    nextState: state === 'PREPARING' ? 'READY' : state === 'READY' ? 'HANDOFF' : null,
  }
}

function sectionLabelOr(type: string): string {
  try {
    return sectionLabel(type as SectionType)
  } catch {
    return type
  }
}

function optionsOf(people: readonly KnownPerson[], names: ReadonlyMap<string, string>): PersonOption[] {
  return sorted(people.map((p) => ({ userId: p.userId, name: names.get(p.userId) ?? p.userId, unitIds: p.unitIds })))
}

/** The designation screen: admin only. 404 for an event the person cannot see, 403 for a visible one they may not designate. */
export async function loadDesignateScreen(user: HandoverUser, eventId: string): Promise<DesignateScreen> {
  const event = await getEvent(user, eventId)
  await requireAdminScope(user)
  const track = await trackOrNull(user, event.trackId)
  const unitIds = track ? unitsOf(track) : []

  const memberLists = await Promise.all(unitIds.map(async (unitId) => ({ unitId, members: await listOrgUnitMembers(unitId) })))
  const unitsOfUser = new Map<string, string[]>()
  for (const { unitId, members } of memberLists) for (const member of members) unitsOfUser.set(member.user_keycloak_id, [...(unitsOfUser.get(member.user_keycloak_id) ?? []), unitId])
  const everybody = await knownPeople()
  const ids = [...new Set([...unitsOfUser.keys(), ...everybody.map((p) => p.userId)])]
  const names = await displayNamesOf(ids)

  const members = optionsOf([...unitsOfUser].map(([userId, units]) => ({ userId, unitIds: units })), names)
  const others = optionsOf(everybody.filter((p) => !unitsOfUser.has(p.userId)), names)
  const signed = event.signatories.some((s) => s.signedAt !== null)
  const vacant = event.signatories.some((s) => s.signedAt === null && isErasedUserId(s.userId))
  return {
    event,
    track: track ? { id: track.id, name: track.name, countersignRequired: track.countersignRequired } : null,
    members,
    others,
    unitIds,
    locked: event.frozen || (signed && !vacant),
    frozen: event.frozen,
  }
}

/** The start screen: admin only. The turnover proposals, the tracks to start one on and the people to pick from. */
export async function loadStartScreen(user: HandoverUser): Promise<StartScreen> {
  await requireAdminScope(user)
  // the proposals are a convenience: a kernel read that fails must not stop an admin starting a handover by hand, and
  // "no proposals" must not be a guess, so the failure is carried to the screen
  let proposals: Awaited<ReturnType<typeof listProposals>> = []
  let proposalsUnavailable = false
  try {
    proposals = await listProposals(user)
  } catch (err) {
    console.warn(`[handover] the turnover proposals could not be read (${err instanceof Error ? err.name : 'error'})`)
    proposalsUnavailable = true
  }
  const tracks = (await tracksClient.list(user.id, INSTALL_SCOPE)).filter((t) => t.archivedAt === null)
  const everybody = await knownPeople()
  const names = await displayNamesOf(everybody.map((p) => p.userId))
  const trackNames = new Map(tracks.map((t) => [t.id, t.name]))
  const cards: ProposalCard[] = proposals.flatMap((p) => {
    const trackName = trackNames.get(p.trackId)
    return trackName === undefined
      ? []
      : [{ trackId: p.trackId, trackName, outgoing: { userId: p.outgoing.userId, name: p.outgoing.displayName }, incoming: p.incoming ? { userId: p.incoming.userId, name: p.incoming.displayName } : null, termEnd: p.termEnd }]
  })
  const choices: TrackChoice[] = sorted(tracks.map((t) => ({ id: t.id, name: t.name, unitIds: unitsOf(t) })))
  return { proposals: cards, proposalsUnavailable, tracks: choices, people: optionsOf(everybody, names) }
}

/** The end-of-term view: the events whose term ends within `from`..`to` (both optional), with their state. A view only. */
export async function loadTermScreen(user: HandoverUser, query: { from?: string | null; to?: string | null }): Promise<TermScreen> {
  const from = query.from ?? ''
  const to = query.to ?? ''
  const valid = (from === '' || isDay(from)) && (to === '' || isDay(to)) && !(from !== '' && to !== '' && from > to)
  const filter = valid ? { ...(from === '' ? {} : { termFrom: from }), ...(to === '' ? {} : { termTo: to }) } : {}
  const events: EventSummary[] = await listEvents(user, filter)
  const tracks = events.length === 0 ? [] : await tracksClient.list(user.id, INSTALL_SCOPE)
  const trackNames = new Map(tracks.map((t) => [t.id, t.name]))
  const names = await displayNamesOf([...new Set(events.flatMap((e) => (e.incomingUserId ? [e.outgoingUserId, e.incomingUserId] : [e.outgoingUserId])))])
  const cards: TermEventCard[] = events.map((e) => ({
    id: e.id,
    trackName: trackNames.get(e.trackId) ?? '',
    state: e.state,
    outgoingName: names.get(e.outgoingUserId) ?? e.outgoingUserId,
    incomingName: e.incomingUserId ? (names.get(e.incomingUserId) ?? e.incomingUserId) : null,
    termEnd: e.termEnd,
    snapshotId: e.snapshotId,
  }))
  return { from: valid ? from : '', to: valid ? to : '', badRange: !valid, events: cards }
}

export type SnapshotScreenView = Omit<SnapshotView, 'redactions'> & { redactedPaths: string[] }

/** A sealed snapshot for reading: the redactions are reduced to their paths (who erased what stays with the admin), the integrity verdict is the app's reading of the leaf's. */
export async function loadSnapshotScreen(user: HandoverUser, snapshotId: string): Promise<{ snapshot: SnapshotScreenView; verified: boolean }> {
  const read = await readSnapshot(user, snapshotId)
  const { redactions, ...rest } = read
  return { snapshot: { ...rest, redactedPaths: redactions.map((r) => r.path) }, verified: verifyIntegrity(read) }
}

/** The sealed snapshots of a track the person may see: one per signed event. */
export async function loadTrackSnapshots(user: HandoverUser, trackId: string): Promise<SnapshotListItem[]> {
  const events = await listEvents(user, { trackId, state: 'SIGNED' })
  return events.flatMap((e) => (e.snapshotId === null ? [] : [{ id: e.snapshotId, termEnd: e.termEnd, signedAt: e.signedAt }]))
}

/**
 * The number of upcoming turnovers, for the badge on the track list (an admin only: the caller asks only for an admin).
 * A failing read is null, never 0: the page then says the proposals could not be read, so "none" is never a guess.
 */
export async function loadProposalCount(user: HandoverUser): Promise<number | null> {
  try {
    return (await listProposals(user)).length
  } catch (err) {
    console.warn(`[handover] the turnover proposals could not be read (${err instanceof Error ? err.name : 'error'})`)
    return null
  }
}
