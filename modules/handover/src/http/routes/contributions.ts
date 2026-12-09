// modules/handover/src/http/routes/contributions.ts
//
// The route that stores what a module's provider answered for an event, under /api/v1 and the guard of ../server.ts:
//   PUT /events/:id/contributions/:moduleId   { status, sections: [{ sectionType, payload? }] }  -> Contribution[]
// `status` is ok | inactive | unavailable (see ../../store/contributions.ts); a mutating call needs the actor in
// `x-actor-id`. The module id is the one of the path, so a body cannot store an answer for another module.
import { z } from 'zod'
import { CONTRIBUTION_STATUSES, putContributions } from '../../store/contributions.js'
import type { Route } from '../router.js'
import { actorOf, uuidParam } from './events.js'
import { createRouteKit, readBody, sendData, type StoreFn } from './support.js'

const PutBody = z.object({
  status: z.enum(CONTRIBUTION_STATUSES),
  sections: z.array(z.object({ sectionType: z.string(), payload: z.unknown().optional() })),
})

export function contributionRoutes(store: StoreFn): Route[] {
  const kit = createRouteKit(store)

  return [
    {
      method: 'PUT',
      path: '/api/v1/events/:id/contributions/:moduleId',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        const actorId = actorOf(ctx)
        const body = PutBody.parse(await readBody(ctx.req))
        sendData(ctx.res, await putContributions(await kit.storeFn(ctx.tenant), id, ctx.params.moduleId ?? '', body, actorId))
      }),
    },
  ]
}
