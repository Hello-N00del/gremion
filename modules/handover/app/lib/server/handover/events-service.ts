// modules/handover/app/lib/server/handover/events-service.ts
//
// What a person may do with a handover event, on top of the leaf (backend/events-client.ts). Every function takes
// the person (id and realm roles) and goes through roles.ts first: 404 not_found for an event the person cannot
// see, 403 forbidden for a visible event whose role they lack. The routes under /api/handover/events are one-liners
// over this file.
//
//   listEvents       the events of the tracks the person sees, plus those they are a party of (an admin: all)
//   getEvent         the EventView of a visible event
//   createEvent      admin: from a proposal or by hand. The required steps come from the manifests of the track's
//                    modules; names the caller does not send are read from the identity provider.
//   designate        admin: the signatories (dropping the incoming person is the same right)
//   transition, addGap, completeStep   the outgoing person or an admin
//   ask              the incoming person; answer: the outgoing person
//   refresh          the contributions of the modules, with the rights of the person who asks (contributions.ts)
//   Whatever the modules contributed leaves here only for a person who may read it (contribution-visibility.ts): every
//   function that hands out an event, the answer of a refresh or a snapshot goes through it.
//   sign, finish     signing.ts, finish.ts
//   readSnapshot     a visible event's sealed snapshot; one the person cannot see is 404 like an unknown id
//   listProposals    admin
// A body that is not what the route takes is 422 invalid_input naming the first field.
import { z } from 'zod'
import { handoverAccess, type HandoverAccess, type HandoverUser } from './access'
import {
  EventsServiceError,
  eventsClient,
  type Contribution,
  type EventFilter,
  type EventsClient,
  type EventSummary,
  type EventView,
  type Gap,
  type Question,
  type SnapshotView,
  type Step,
} from './backend/events-client'
import { tracksClient, type TracksClient } from './backend/tracks-client'
import { createContributionVisibility } from './contribution-visibility'
import { refreshContributions, requiredStepsFor } from './contributions'
import { finishEvent } from './finish'
import { displayNamesOf } from './kernel-reads'
import { proposeTurnovers, type Proposal } from './proposal'
import { authorizeEvent, isEventId, isLeafNotFound, requireAdmin, visibleTrackIds, type EventAccess } from './roles'
import { signEvent, type SignUser } from './signing'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const text = z.string()
const userId = z.string().trim().min(1).max(200)
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const id = z.string().regex(GUID)

const createSchema = z.strictObject({
  trackId: id,
  outgoingUserId: userId,
  outgoingName: text.optional(),
  incomingUserId: userId.nullable().optional(),
  incomingName: text.optional(),
  termEnd: z.string().regex(DAY).nullable().optional(),
})
const transitionSchema = z.strictObject({ to: z.enum(['PREPARING', 'READY', 'HANDOFF', 'SIGNED']) })
const designateSchema = z.strictObject({
  signatories: z.array(z.strictObject({ partyKind: z.string().min(1), userId, displayName: text.optional() })).max(20),
})
const gapSchema = z.strictObject({ sectionId: id.nullable().optional(), stepKey: text.nullable().optional(), code: z.string().min(1), note: text.nullable().optional() })
const stepSchema = z.strictObject({ stepKey: z.string().min(1) })
const questionSchema = z.strictObject({ question: text })
const answerSchema = z.strictObject({ questionId: id, answer: text })
const signSchema = z.strictObject({ signatoryId: id, capacity: text })
const listSchema = z.strictObject({
  trackId: id.optional(),
  state: z.enum(['PREPARING', 'READY', 'HANDOFF', 'SIGNED']).optional(),
  termFrom: z.string().regex(DAY).optional(),
  termTo: z.string().regex(DAY).optional(),
})

/** The parsed input, or 422 invalid_input naming the first field that is wrong. */
function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const r = schema.safeParse(input)
  if (r.success) return r.data
  const path = r.error.issues[0]?.path ?? []
  throw new EventsServiceError(422, 'invalid_input', { field: path.length > 0 ? path.map(String).join('.') : '(body)' })
}

const notFound = (): EventsServiceError => new EventsServiceError(404, 'not_found')

export interface EventsServiceDeps {
  events: EventsClient
  tracks: Pick<TracksClient, 'get'>
  access: HandoverAccess
  authorize: EventAccess['authorize']
  requireAdmin: EventAccess['requireAdmin']
  visibleTrackIds(user: HandoverUser): Promise<ReadonlySet<string>>
  names(userIds: readonly string[]): Promise<Map<string, string>>
  refresh(user: HandoverUser, eventId: string): Promise<Contribution[]>
  sign(user: SignUser, eventId: string, signatoryId: string, capacity: string): Promise<EventView>
  finish(user: HandoverUser, eventId: string): Promise<EventView>
  proposals(opts: { now: Date; actorId: string }): Promise<Proposal[]>
  now(): Date
}

export interface EventsService {
  listEvents: (user: HandoverUser, query: unknown) => Promise<EventSummary[]>
  getEvent: (user: HandoverUser, eventId: string) => Promise<EventView>
  createEvent: (user: HandoverUser, body: unknown) => Promise<EventView>
  designate: (user: HandoverUser, eventId: string, body: unknown) => Promise<EventView>
  transition: (user: HandoverUser, eventId: string, body: unknown) => Promise<EventView>
  addGap: (user: HandoverUser, eventId: string, body: unknown) => Promise<Gap>
  completeStep: (user: HandoverUser, eventId: string, body: unknown) => Promise<Step>
  ask: (user: HandoverUser, eventId: string, body: unknown) => Promise<Question>
  answer: (user: HandoverUser, eventId: string, body: unknown) => Promise<Question>
  refresh: (user: HandoverUser, eventId: string) => Promise<Contribution[]>
  sign: (user: SignUser, eventId: string, body: unknown) => Promise<EventView>
  finish: (user: HandoverUser, eventId: string) => Promise<EventView>
  readSnapshot: (user: HandoverUser, snapshotId: string) => Promise<SnapshotView>
  listProposals: (user: HandoverUser) => Promise<Proposal[]>
}

export function createEventsService(deps: EventsServiceDeps): EventsService {
  const { events } = deps
  const shown = createContributionVisibility({ access: deps.access, tracks: deps.tracks })
  const installScope = { admin: true, unitIds: [] as string[] }

  /** The name the caller sent, else the one of the identity provider (the person's id when it does not know them). */
  async function withNames<T extends { userId: string; displayName?: string }>(people: readonly T[]): Promise<(T & { displayName: string })[]> {
    const missing = people.filter((p) => !p.displayName || p.displayName.trim() === '').map((p) => p.userId)
    const known = missing.length === 0 ? new Map<string, string>() : await deps.names(missing)
    return people.map((p) => ({ ...p, displayName: p.displayName && p.displayName.trim() !== '' ? p.displayName : (known.get(p.userId) ?? p.userId) }))
  }

  return {
    async listEvents(user, query) {
      const filter: EventFilter = parse(listSchema, query)
      const scope = await deps.access.visibleUnitIds(user)
      if (scope.admin) return events.list(user.id, filter)
      // asked per track the person sees: the leaf lists the newest 500 only, and the events of the person's own
      // tracks must not drop out because the install has newer ones elsewhere
      const visible = await deps.visibleTrackIds(user)
      const trackIds = filter.trackId === undefined ? [...visible] : visible.has(filter.trackId) ? [filter.trackId] : []
      const [ofTracks, mine] = await Promise.all([
        Promise.all(trackIds.map((trackId) => events.list(user.id, { ...filter, trackId }))),
        events.list(user.id, { ...filter, userId: user.id }),
      ])
      const byId = new Map<string, EventSummary>()
      for (const e of [...ofTracks.flat(), ...mine]) byId.set(e.id, e)
      return [...byId.values()].sort((a, b) => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? 1 : -1) : a.id < b.id ? -1 : 1))
    },

    async getEvent(user, eventId) {
      return shown.forView(user, (await deps.authorize(user, eventId, 'read')).view)
    },

    async createEvent(user, body) {
      await deps.requireAdmin(user)
      const input = parse(createSchema, body)
      const track = await deps.tracks.get(user.id, installScope, input.trackId.toLowerCase()).catch((err: unknown) => {
        if (isLeafNotFound(err, 'not_found')) throw notFound()
        throw err
      })
      const [outgoing] = await withNames([{ userId: input.outgoingUserId, displayName: input.outgoingName }])
      const incoming = input.incomingUserId ? (await withNames([{ userId: input.incomingUserId, displayName: input.incomingName }]))[0]! : null
      return shown.forView(user, await events.create(user.id, {
        trackId: track.id,
        outgoingUserId: outgoing!.userId,
        outgoingName: outgoing!.displayName,
        incomingUserId: incoming?.userId ?? null,
        incomingName: incoming?.displayName ?? '',
        termEnd: input.termEnd ?? null,
        requiredSteps: requiredStepsFor(track.modules),
      }))
    },

    async designate(user, eventId, body) {
      const { view } = await deps.authorize(user, eventId, 'designate')
      const input = parse(designateSchema, body)
      const hadIncoming = view.signatories.some((s) => s.partyKind === 'incoming')
      if (hadIncoming && !input.signatories.some((s) => s.partyKind === 'incoming')) await deps.authorize(user, eventId, 'removeIncoming')
      return shown.forView(user, await events.designate(user.id, view.id, await withNames(input.signatories)))
    },

    async transition(user, eventId, body) {
      const { view } = await deps.authorize(user, eventId, 'transition')
      return shown.forView(user, await events.transition(user.id, view.id, parse(transitionSchema, body).to))
    },

    async addGap(user, eventId, body) {
      const { view } = await deps.authorize(user, eventId, 'gap')
      return events.addGap(user.id, view.id, parse(gapSchema, body))
    },

    async completeStep(user, eventId, body) {
      const { view } = await deps.authorize(user, eventId, 'step')
      const { stepKey } = parse(stepSchema, body)
      if (!view.steps.some((s) => s.key === stepKey)) throw notFound()
      return events.completeStep(user.id, view.id, stepKey)
    },

    async ask(user, eventId, body) {
      const { view } = await deps.authorize(user, eventId, 'ask')
      return events.addQuestion(user.id, view.id, parse(questionSchema, body).question)
    },

    async answer(user, eventId, body) {
      const { view } = await deps.authorize(user, eventId, 'answer')
      const { questionId, answer } = parse(answerSchema, body)
      // the leaf answers by question id alone: a question of another event must not be answered through this one
      if (!view.questions.some((q) => q.id === questionId.toLowerCase())) throw notFound()
      return events.answerQuestion(user.id, questionId.toLowerCase(), answer)
    },

    async refresh(user, eventId) {
      const { view } = await deps.authorize(user, eventId, 'refresh')
      return shown.forContributions(user, view.trackId, await deps.refresh(user, view.id))
    },

    async sign(user, eventId, body) {
      const input = parse(signSchema, body)
      return shown.forView(user, await deps.sign(user, eventId, input.signatoryId, input.capacity))
    },

    async finish(user, eventId) {
      const { view } = await deps.authorize(user, eventId, 'finish')
      return shown.forView(user, await deps.finish(user, view.id))
    },

    async readSnapshot(user, snapshotId) {
      if (!isEventId(snapshotId)) throw notFound()
      let snapshot: SnapshotView
      try {
        snapshot = await events.getSnapshot(user.id, snapshotId.toLowerCase())
      } catch (err) {
        if (isLeafNotFound(err, 'snapshot_not_found')) throw notFound()
        throw err
      }
      const { view } = await deps.authorize(user, snapshot.eventId, 'read')
      return shown.forSnapshot(user, view.trackId, snapshot)
    },

    async listProposals(user) {
      await deps.requireAdmin(user)
      return deps.proposals({ now: deps.now(), actorId: user.id })
    },
  }
}

const defaultService = createEventsService({
  events: eventsClient,
  tracks: tracksClient,
  access: handoverAccess,
  authorize: authorizeEvent,
  requireAdmin,
  visibleTrackIds,
  names: displayNamesOf,
  refresh: refreshContributions,
  sign: signEvent,
  finish: finishEvent,
  proposals: proposeTurnovers,
  now: () => new Date(),
})

export const listEvents = defaultService.listEvents
export const getEvent = defaultService.getEvent
export const createEvent = defaultService.createEvent
export const designateSignatories = defaultService.designate
export const transitionEvent = defaultService.transition
export const addEventGap = defaultService.addGap
export const completeEventStep = defaultService.completeStep
export const askQuestion = defaultService.ask
export const answerQuestion = defaultService.answer
export const refreshEventContributions = defaultService.refresh
export const signEventService = defaultService.sign
export const finishEventService = defaultService.finish
export const readSnapshot = defaultService.readSnapshot
export const listProposals = defaultService.listProposals
