// modules/handover/app/lib/server/handover/backend/events-client.ts
//
// The app half's typed calls to the leaf's event routes (events, the state machine, signatories and signing, gaps,
// steps, questions, freeze and finalize, stored contributions, snapshots, the records of a person). One function
// per leaf route; every call names the person who acts (x-actor-id).
//
// The leaf answers for an event WITHOUT knowing who asks: whether a person may see or change an event is decided
// in the app (roles.ts). Nothing here decides who may do what.
//
// The types are what the leaf answers (camelCase, timestamps as ISO strings, days as YYYY-MM-DD).
import { handoverFetch } from './http'

export type HandoverState = 'PREPARING' | 'READY' | 'HANDOFF' | 'SIGNED'
export type PartyKind = 'outgoing' | 'incoming' | 'witness' | 'countersign'

export interface Signatory {
  id: string
  partyKind: PartyKind
  userId: string
  displayName: string
  capacity: string | null
  stepUpAt: string | null
  signedAt: string | null
}

export interface Gap {
  id: string
  sectionId: string | null
  stepKey: string | null
  code: string
  note: string | null
  createdBy: string
  createdAt: string
}

export interface Step {
  moduleId: string
  stepId: string
  key: string
  required: boolean
  completedAt: string | null
  completedBy: string | null
}

export type ContributionStatus = 'ok' | 'inactive' | 'unavailable'

export interface Contribution {
  moduleId: string
  sectionType: string
  status: ContributionStatus
  payload: unknown
  fetchedAt: string
}

export interface Question {
  id: string
  askedBy: string
  question: string
  answeredBy: string | null
  answer: string | null
  createdAt: string
  answeredAt: string | null
}

export interface GateItem {
  id: string
  kind: 'section' | 'step' | 'contribution'
  state: 'filled' | 'gap' | 'open'
  required: boolean
  inactive?: true
}

export interface EventView {
  id: string
  trackId: string
  state: HandoverState
  outgoingUserId: string
  incomingUserId: string | null
  termEnd: string | null
  signatories: Signatory[]
  gaps: Gap[]
  steps: Step[]
  contributions: Contribution[]
  questions: Question[]
  gate: { ok: boolean; items: GateItem[] }
  floor: { ok: boolean; missing: string[] }
  frozen: boolean
  snapshotPending: boolean
  snapshotId: string | null
  createdAt: string
  signedAt: string | null
}

export interface EventSummary {
  id: string
  trackId: string
  state: HandoverState
  outgoingUserId: string
  incomingUserId: string | null
  termEnd: string | null
  frozen: boolean
  snapshotId: string | null
  createdAt: string
  signedAt: string | null
}

export interface SnapshotView {
  id: string
  eventId: string
  contentHash: string
  auditLogId: string | null
  auditRowHash: string | null
  finalizedAt: string | null
  createdAt: string
  document: unknown
  redactions: { path: string; reason: string; actor: string; createdAt: string }[]
  verification: { ok: boolean; badPaths: string[] }
}

export interface EventFilter {
  trackId?: string
  state?: HandoverState
  termFrom?: string
  termTo?: string
  userId?: string
}

export interface LeafCreateEvent {
  trackId: string
  outgoingUserId: string
  outgoingName: string
  incomingUserId?: string | null
  incomingName?: string
  termEnd?: string | null
  requiredSteps?: { moduleId: string; stepId: string }[]
}

export interface LeafSignatory {
  partyKind: string
  userId: string
  displayName: string
}

export interface LeafGap {
  sectionId?: string | null
  stepKey?: string | null
  code: string
  note?: string | null
}

export interface LeafContributionInput {
  status: ContributionStatus
  sections: { sectionType: string; payload?: unknown }[]
}

export interface ErasureAnswer {
  pseudonym: string
  counts: Record<string, number>
}

/** Thrown for this app half's own refusals about an event: the status, a stable code and extra fields of the answer. */
export class EventsServiceError extends Error {
  constructor(
    readonly status: 401 | 403 | 404 | 409 | 422 | 502,
    readonly code: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(code)
    this.name = 'EventsServiceError'
  }
}

type Fetch = typeof handoverFetch

export interface EventsClient {
  list(actorId: string, filter?: EventFilter): Promise<EventSummary[]>
  create(actorId: string, input: LeafCreateEvent): Promise<EventView>
  get(actorId: string, eventId: string): Promise<EventView>
  transition(actorId: string, eventId: string, to: HandoverState): Promise<EventView>
  designate(actorId: string, eventId: string, signatories: LeafSignatory[]): Promise<EventView>
  sign(actorId: string, eventId: string, signatoryId: string, input: { stepUpAt: string; capacity: string }): Promise<Signatory>
  addGap(actorId: string, eventId: string, gap: LeafGap): Promise<Gap>
  completeStep(actorId: string, eventId: string, stepKey: string): Promise<Step>
  addQuestion(actorId: string, eventId: string, question: string): Promise<Question>
  answerQuestion(actorId: string, questionId: string, answer: string): Promise<Question>
  freeze(actorId: string, eventId: string): Promise<{ snapshotId: string; contentHash: string }>
  finalize(actorId: string, eventId: string, anchor: { auditLogId: number | string; auditRowHash: string }): Promise<EventView>
  putContributions(actorId: string, eventId: string, moduleId: string, input: LeafContributionInput): Promise<Contribution[]>
  getSnapshot(actorId: string, snapshotId: string): Promise<SnapshotView>
  erasePerson(actorId: string, userId: string, names: readonly string[]): Promise<ErasureAnswer>
}

function filterQuery(filter: EventFilter): string {
  const q = new URLSearchParams()
  for (const key of ['trackId', 'state', 'termFrom', 'termTo', 'userId'] as const) {
    const v = filter[key]
    if (v !== undefined) q.set(key, v)
  }
  const text = q.toString()
  return text === '' ? '' : `?${text}`
}

export function createEventsClient(fetchLeaf: Fetch = handoverFetch): EventsClient {
  const id = encodeURIComponent
  const call = async <T>(actorId: string, method: string, path: string, body?: unknown): Promise<T> =>
    (await fetchLeaf(path, body === undefined ? { method } : { method, body }, actorId)) as T

  return {
    list: (actorId, filter = {}) => call(actorId, 'GET', `/events${filterQuery(filter)}`),
    create: (actorId, input) => call(actorId, 'POST', '/events', input),
    get: (actorId, eventId) => call(actorId, 'GET', `/events/${id(eventId)}`),
    transition: (actorId, eventId, to) => call(actorId, 'POST', `/events/${id(eventId)}/transition`, { to }),
    designate: (actorId, eventId, signatories) => call(actorId, 'PUT', `/events/${id(eventId)}/signatories`, { signatories }),
    sign: (actorId, eventId, signatoryId, input) => call(actorId, 'POST', `/events/${id(eventId)}/signatories/${id(signatoryId)}/sign`, input),
    addGap: (actorId, eventId, gap) => call(actorId, 'POST', `/events/${id(eventId)}/gaps`, gap),
    completeStep: (actorId, eventId, stepKey) => call(actorId, 'POST', `/events/${id(eventId)}/steps/${id(stepKey)}/complete`, {}),
    addQuestion: (actorId, eventId, question) => call(actorId, 'POST', `/events/${id(eventId)}/questions`, { question }),
    answerQuestion: (actorId, questionId, answer) => call(actorId, 'POST', `/questions/${id(questionId)}/answer`, { answer }),
    freeze: (actorId, eventId) => call(actorId, 'POST', `/events/${id(eventId)}/freeze`, {}),
    finalize: (actorId, eventId, anchor) => call(actorId, 'POST', `/events/${id(eventId)}/finalize`, anchor),
    putContributions: (actorId, eventId, moduleId, input) => call(actorId, 'PUT', `/events/${id(eventId)}/contributions/${id(moduleId)}`, input),
    getSnapshot: (actorId, snapshotId) => call(actorId, 'GET', `/snapshots/${id(snapshotId)}`),
    erasePerson: (actorId, userId, names) => call(actorId, 'POST', `/people/${id(userId)}/erase`, { names: [...names] }),
  }
}

export const eventsClient: EventsClient = createEventsClient()
