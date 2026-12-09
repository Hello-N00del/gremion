// modules/handover/src/http/routes/snapshots.ts
//
// The routes of the sealed snapshot, all under /api/v1 and the guard of ../server.ts:
//   POST /events/:id/freeze                        build the snapshot (idempotent) -> { snapshotId, contentHash }
//   POST /events/:id/finalize { auditLogId, auditRowHash }   set the audit anchor and SIGNED -> EventView
//   GET  /snapshots/:id                            the snapshot with its document joined from the stored values
//   POST /snapshots/:id/redactions { path, reason }          redact one field (reason is a code)
// Freeze and finalize are the two halves of the cross-database finish: freeze, then the audit entry
// (in the app), then finalize; each is safe to repeat.
import { z } from 'zod'
import { getEventView } from '../../store/events.js'
import { finalize, freeze, getSnapshot, redactValue } from '../../store/snapshots.js'
import type { Route } from '../router.js'
import { createRouteKit, readBody, sendData, type StoreFn } from './support.js'
import { actorOf, uuidParam } from './events.js'

const FinalizeBody = z.object({
  auditLogId: z.union([z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), z.string().regex(/^\d{1,18}$/)]),
  auditRowHash: z.string().trim().min(1).max(200),
})

const RedactBody = z.object({ path: z.string(), reason: z.string() })

export function snapshotRoutes(store: StoreFn): Route[] {
  const kit = createRouteKit(store)

  return [
    {
      method: 'POST',
      path: '/api/v1/events/:id/freeze',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        actorOf(ctx)
        sendData(ctx.res, await freeze(await kit.storeFn(ctx.tenant), id))
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/events/:id/finalize',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'event_not_found')
        actorOf(ctx)
        const body = FinalizeBody.parse(await readBody(ctx.req))
        const sql = await kit.storeFn(ctx.tenant)
        await finalize(sql, id, { auditLogId: String(body.auditLogId), auditRowHash: body.auditRowHash })
        sendData(ctx.res, await getEventView(sql, id))
      }),
    },
    {
      method: 'GET',
      path: '/api/v1/snapshots/:id',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'snapshot_not_found')
        sendData(ctx.res, await getSnapshot(await kit.storeFn(ctx.tenant), id))
      }),
    },
    {
      method: 'POST',
      path: '/api/v1/snapshots/:id/redactions',
      handler: kit.wrap(async (ctx) => {
        const id = uuidParam(ctx.params.id, 'snapshot_not_found')
        const actorId = actorOf(ctx)
        const body = RedactBody.parse(await readBody(ctx.req))
        sendData(ctx.res, await redactValue(await kit.storeFn(ctx.tenant), id, body.path, body.reason, actorId))
      }),
    },
  ]
}
