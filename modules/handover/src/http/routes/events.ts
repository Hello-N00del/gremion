// modules/handover/src/http/routes/events.ts
//
// The routes of the handover event, all under /api/v1 and the guard of ../server.ts:
//   GET  /events?trackId&state&termFrom&termTo&userId   list (summaries), newest first, at most 500
//   POST /events                                        create (201, EventView)
//   GET  /events/:id                                    EventView
//   POST /events/:id/transition        { to }           PREPARING -> READY -> HANDOFF (SIGNED only by finalize)
//   PUT  /events/:id/signatories       { signatories }  designate, until the first signature
//   POST /events/:id/signatories/:sid/sign { stepUpAt, capacity }   the designated person signs
//   POST /events/:id/gaps              { sectionId?, stepKey?, code, note? }   documented gap (201 new, 200 updated)
//   POST /events/:id/steps/:stepKey/complete            a module step is done
//   POST /events/:id/questions         { question }     the successor asks (201)
//   POST /questions/:id/answer         { answer }       the outgoing person answers
//   GET  /people/:userId/records                        { events: { eventId, paths }[] }
//   POST /people/:userId/erase         { names? }       erase a person (see ../../store/people.ts); names = what the caller knows them by
// A mutating route needs the actor in `x-actor-id` (the app puts the Keycloak user id there): 400
// `actor_required` without it. An unknown or malformed id is 404 with the code of the thing that was named.
import { z } from 'zod'
import { HANDOVER_STATES, type HandoverState } from '../../logic/event-state.js'
import {
  addGap,
  addQuestion,
  answerQuestion,
  checkActor,
  completeStep,
  createEvent,
  designateSignatories,
  getEventView,
  listEvents,
  sign,
  transition,
} from '../../store/events.js'
import { erasePerson, personRecords } from '../../store/people.js'
import type { Route } from '../router.js'
import { createRouteKit, HttpError, readBody, sendData, UUID, type ApiContext, type StoreFn } from './support.js'

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** The actor of a mutating call, from the header the app sets. */
export function actorOf(ctx: ApiContext): string {
  const raw = ctx.req.headers['x-actor-id']
  return checkActor(typeof raw === 'string' ? raw : '')
}

/** A path id that must be a uuid: anything else names nothing, so it is the route's own 404. */
export function uuidParam(value: string | undefined, code: string): string {
  if (value === undefined || !UUID.test(value)) throw new HttpError(404, code)
  return value
}

const CreateBody = z.object({
  trackId: z.string(),
  outgoingUserId: z.string(),
  outgoingName: z.string(),
  incomingUserId: z.string().nullable().optional(),
  incomingName: z.string().optional(),
  termEnd: z.string().nullable().optional(),
  requiredSteps: z.array(z.object({ moduleId: z.string(), stepId: z.string() })).optional(),
})

const TransitionBody = z.object({ to: z.enum(HANDOVER_STATES) })

const DesignateBody = z.object({
  signatories: z.array(z.object({ partyKind: z.string(), userId: z.string(), displayName: z.string() })),
})

const SignBody = z.object({ stepUpAt: z.string(), capacity: z.string() })

const GapBody = z.object({
  sectionId: z.string().nullable().optional(),
  stepKey: z.string().nullable().optional(),
  code: z.string(),
  note: z.string().nullable().optional(),
})

// `names`: names the caller knows the person by, on top of the display names the leaf holds (capped in the store)
const EraseBody = z.object({ names: z.array(z.string()).nullable().optional() })

const QuestionBody = z.object({ question: z.string() })
const AnswerBody = z.object({ answer: z.string() })

/** YYYY-MM-DD that is a real day (a date the database would refuse is a 400 here, not a 500). */
function isCalendarDay(v: string): boolean {
  if (!DATE.test(v) || v.startsWith('0000')) return false
  const t = new Date(`${v}T00:00:00.000Z`)
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === v
}

function queryOf(ctx: ApiContext): URLSearchParams {
  return new URL(ctx.req.url ?? '/', 'http://leaf.invalid').searchParams
}

function listFilter(q: URLSearchParams) {
  const f: { trackId?: string; state?: HandoverState; termFrom?: string; termTo?: string; userId?: string } = {}
  const trackId = q.get('trackId')
  if (trackId !== null) {
    if (!UUID.test(trackId)) throw new HttpError(400, 'invalid_query')
    f.trackId = trackId
  }
  const state = q.get('state')
  if (state !== null) {
    if (!(HANDOVER_STATES as readonly string[]).includes(state)) throw new HttpError(400, 'invalid_query')
    f.state = state as HandoverState
  }
  for (const key of ['termFrom', 'termTo'] as const) {
    const v = q.get(key)
    if (v !== null) {
      if (!isCalendarDay(v)) throw new HttpError(400, 'invalid_query')
      f[key] = v
    }
  }
  const userId = q.get('userId')
  if (userId !== null) {
    if (userId.trim() === '' || userId.length > 200) throw new HttpError(400, 'invalid_query')
    f.userId = userId
  }
  return f
}

export function eventRoutes(store: StoreFn): Route[] {
  const kit = createRouteKit(store)

  return [
    {
      method: 'GET',
      path: '/api/v1/events',
      handler: kit.wrap(async (ctx) => {
        const filter = listFilter(queryOf(ctx))
        sendData(ctx.res, await listEvents(await kit.storeFn(ctx.tenant), filter))
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/events',
      handler: kit.wrap(async (ctx) => {
        const actorId = actorOf(ctx)
        const body = CreateBody.parse(await readBody(ctx.req))
        if (!UUID.test(body.trackId)) throw new HttpError(404, 'track_not_found')
        const view = await createEvent(await kit.storeFn(ctx.tenant), {
          trackId: body.trackId,
          outgoingUserId: body.outgoingUserId,
          outgoingName: body.outgoingName,
          incomingUserId: body.incomingUserId ?? null,
          incomingName: body.incomingName ?? '',
          termEnd: body.termEnd ?? null,
          requiredSteps: body.requiredSteps ?? [],
          actorId,
        })
        sendData(ctx.res, view, 201)
      }),
    },
    {
      method: 'GET',
      path: '/api/v1/events/:id',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        sendData(ctx.res, await getEventView(await kit.storeFn(ctx.tenant), id))
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/events/:id/transition',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        const actorId = actorOf(ctx)
        const body = TransitionBody.parse(await readBody(ctx.req))
        sendData(ctx.res, await transition(await kit.storeFn(ctx.tenant), id, body.to, actorId))
      }),
    },
    {
      method: 'PUT',
      path: '/api/v1/events/:id/signatories',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        actorOf(ctx)
        const body = DesignateBody.parse(await readBody(ctx.req))
        sendData(ctx.res, await designateSignatories(await kit.storeFn(ctx.tenant), id, body.signatories))
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/events/:id/signatories/:sid/sign',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        const sid = uuidParam(ctx.params.sid, 'signatory_not_found')
        const actorId = actorOf(ctx)
        const body = SignBody.parse(await readBody(ctx.req))
        sendData(ctx.res, await sign(await kit.storeFn(ctx.tenant), id, sid, body, actorId))
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/events/:id/gaps',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        const actorId = actorOf(ctx)
        const body = GapBody.parse(await readBody(ctx.req))
        const sectionId = body.sectionId === undefined || body.sectionId === null ? null : uuidParam(body.sectionId, 'section_not_found')
        const { gap, created } = await addGap(
          await kit.storeFn(ctx.tenant),
          id,
          { sectionId, stepKey: body.stepKey ?? null, code: body.code, note: body.note ?? null },
          actorId,
        )
        sendData(ctx.res, gap, created ? 201 : 200)
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/events/:id/steps/:stepKey/complete',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        const actorId = actorOf(ctx)
        sendData(ctx.res, await completeStep(await kit.storeFn(ctx.tenant), id, ctx.params.stepKey ?? '', actorId))
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/events/:id/questions',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        const actorId = actorOf(ctx)
        const body = QuestionBody.parse(await readBody(ctx.req))
        sendData(ctx.res, await addQuestion(await kit.storeFn(ctx.tenant), id, body.question, actorId), 201)
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/questions/:id/answer',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'question_not_found')
        const actorId = actorOf(ctx)
        const body = AnswerBody.parse(await readBody(ctx.req))
        sendData(ctx.res, await answerQuestion(await kit.storeFn(ctx.tenant), id, body.answer, actorId))
      }),
    },
    {
      method: 'GET',
      path: '/api/v1/people/:userId/records',
      handler: kit.wrap(async (ctx) => {
        sendData(ctx.res, await personRecords(await kit.storeFn(ctx.tenant), ctx.params.userId ?? ''))
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/people/:userId/erase',
      handler: kit.wrap(async (ctx) => {
        const actorId = actorOf(ctx)
        const body = EraseBody.parse(await readBody(ctx.req))
        sendData(ctx.res, await erasePerson(await kit.storeFn(ctx.tenant), ctx.params.userId ?? '', actorId, body.names))
      }),
    },
  ]
}
