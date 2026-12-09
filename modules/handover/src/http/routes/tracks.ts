// modules/handover/src/http/routes/tracks.ts
//
// The routes for tracks, bindings, contribution selection and the playbook (all under /api/v1):
//   GET   /tracks                  the tracks the caller may see
//   POST  /tracks                  create (optionally with bindings and modules, in one step)
//   GET   /tracks/:id              one track with bindings and modules; 404 not_found when not visible
//   PATCH /tracks/:id              name, description, countersign, proposal window
//   POST  /tracks/:id/archive      archive
//   PUT   /tracks/:id/bindings     replace the bindings
//   PUT   /tracks/:id/modules      replace the contribution selection
//   GET   /tracks/:id/sections     the playbook
//   POST  /tracks/:id/sections     add a section
//   PATCH /sections/:id            edit a section; the body names its track (trackId)
//
// Who asks travels with every call: x-actor-id (the user), ?units=<uuid,...> (their org units) and ?admin=0|1.
// The app half derives them from the session; the leaf never trusts a caller that did not pass the guard, and
// applies the visibility rule of ../../store/tracks.ts on EVERY route: a track the caller cannot see is a 404
// not_found, the same body as an id that does not exist, before anything else is said about it. Whether the
// caller may WRITE (admin, member of a bound unit) is the app's call; the leaf answers what it is asked once
// the track is visible.
import type http from 'node:http'
import { z } from 'zod'
import {
  archiveTrack,
  createTrack,
  getTrack,
  listSections,
  listTracks,
  setBindings,
  setModules,
  TRACK_LIMITS,
  TrackError,
  updateTrack,
  upsertSection,
  type TrackScope,
} from '../../store/tracks.js'
import type { Route } from '../router.js'
import { HttpError, UUID, createRouteKit, readBody, sendData, type ApiContext, type ApiHandler, type StoreFn } from './support.js'

const NOT_FOUND = 'not_found'
const uuid = z.string().regex(UUID)
const sortOrder = z.number().int().min(TRACK_LIMITS.sortOrderMin).max(TRACK_LIMITS.sortOrderMax)

const bindingSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('role'), roleId: uuid, resolvedOrgUnitId: uuid }),
  z.strictObject({ kind: z.literal('org_unit'), orgUnitId: uuid }),
])
const bindingsSchema = z.array(bindingSchema).max(TRACK_LIMITS.bindings)
const modulesSchema = z.array(z.string()).max(TRACK_LIMITS.modules)

const createSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).nullable().optional(),
  name: z.string(),
  description: z.string().nullable().optional(),
  countersignRequired: z.boolean().optional(),
  proposalWindowDays: z.number().int().min(1).max(365).optional(),
  bindings: bindingsSchema.optional(),
  modules: modulesSchema.optional(),
})

const patchSchema = z.strictObject({
  name: z.string().optional(),
  description: z.string().nullable().optional(),
  countersignRequired: z.boolean().optional(),
  proposalWindowDays: z.number().int().min(1).max(365).optional(),
})

const bindingsBody = z.strictObject({ bindings: bindingsSchema })
const modulesBody = z.strictObject({ modules: modulesSchema })

const sectionCreateSchema = z.strictObject({
  sourceKind: z.enum(['module', 'guided', 'free']),
  sectionType: z.string(),
  moduleId: z.string().nullable().optional(),
  title: z.string(),
  body: z.string().nullable().optional(),
  required: z.boolean().optional(),
  sortOrder: sortOrder.optional(),
})

const sectionPatchSchema = z.strictObject({
  trackId: uuid,
  title: z.string().optional(),
  body: z.string().nullable().optional(),
  required: z.boolean().optional(),
  sortOrder: sortOrder.optional(),
})

/** The validated body, or 422 invalid_input naming the first offending field. */
function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body)
  if (r.success) return r.data
  const first = r.error.issues[0]
  const path = first?.path ?? []
  const field = path.length > 0 ? path.map(String).join('.') : '(body)'
  throw new HttpError(422, 'invalid_input', { field })
}

/** Who asks: x-actor-id, ?units, ?admin. */
function scopeOf(req: http.IncomingMessage): TrackScope {
  const actor = req.headers['x-actor-id']
  if (typeof actor !== 'string' || actor.trim() === '' || actor.length > 200) throw new HttpError(400, 'actor_required')
  const params = new URL(req.url ?? '/', 'http://leaf.invalid').searchParams
  const admin = params.get('admin') === '1'
  // the unit ids of an admin are not read (the rule needs none), so a long or odd list is no reason to refuse them
  if (admin) return { actorId: actor.trim(), unitIds: [], admin }
  const raw = params.get('units') ?? ''
  const units = raw === '' ? [] : raw.split(',')
  if (units.length > TRACK_LIMITS.units || units.some((u) => !UUID.test(u))) throw new HttpError(400, 'invalid_units')
  return { actorId: actor.trim(), unitIds: [...new Set(units.map((u) => u.toLowerCase()))], admin }
}

/** A store refusal becomes the leaf's answer. */
async function answering<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof TrackError) throw new HttpError(err.status, err.code, err.details)
    throw err
  }
}

function notFound(): never {
  throw new HttpError(404, NOT_FOUND)
}

export function trackRoutes(store: StoreFn): Route[] {
  const kit = createRouteKit(store)
  const h =
    (fn: (ctx: ApiContext, scope: TrackScope) => Promise<void>): ApiHandler =>
    async (ctx) => {
      await fn(ctx, scopeOf(ctx.req))
    }
  const route = (method: Route['method'], path: string, handler: ApiHandler): Route => ({ method, path, handler: kit.wrap(handler, NOT_FOUND) })

  return [
    route(
      'GET',
      '/api/v1/tracks',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        sendData(ctx.res, await answering(() => listTracks(sql, { unitIds: [...scope.unitIds], admin: scope.admin, actorId: scope.actorId })))
      }),
    ),

    route(
      'POST',
      '/api/v1/tracks',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        const body = parse(createSchema, await readBody(ctx.req))
        sendData(ctx.res, await answering(() => createTrack(sql, { ...body, createdBy: scope.actorId })), 201)
      }),
    ),

    route(
      'GET',
      '/api/v1/tracks/:id',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        const track = await answering(() => getTrack(sql, ctx.params.id!, scope))
        if (!track) notFound()
        sendData(ctx.res, track)
      }),
    ),

    route(
      'PATCH',
      '/api/v1/tracks/:id',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        const patch = parse(patchSchema, await readBody(ctx.req))
        sendData(ctx.res, await answering(() => updateTrack(sql, ctx.params.id!, patch, scope)))
      }),
    ),

    route(
      'POST',
      '/api/v1/tracks/:id/archive',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        sendData(ctx.res, await answering(() => archiveTrack(sql, ctx.params.id!, scope)))
      }),
    ),

    route(
      'PUT',
      '/api/v1/tracks/:id/bindings',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        const { bindings } = parse(bindingsBody, await readBody(ctx.req))
        sendData(ctx.res, await answering(() => setBindings(sql, ctx.params.id!, bindings, scope)))
      }),
    ),

    route(
      'PUT',
      '/api/v1/tracks/:id/modules',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        const { modules } = parse(modulesBody, await readBody(ctx.req))
        sendData(ctx.res, await answering(() => setModules(sql, ctx.params.id!, modules, scope)))
      }),
    ),

    route(
      'GET',
      '/api/v1/tracks/:id/sections',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        const sections = await answering(() => listSections(sql, ctx.params.id!, scope))
        if (!sections) notFound()
        sendData(ctx.res, sections)
      }),
    ),

    route(
      'POST',
      '/api/v1/tracks/:id/sections',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        const body = parse(sectionCreateSchema, await readBody(ctx.req))
        sendData(ctx.res, await answering(() => upsertSection(sql, { ...body, trackId: ctx.params.id!, actorId: scope.actorId }, scope)), 201)
      }),
    ),

    route(
      'PATCH',
      '/api/v1/sections/:id',
      h(async (ctx, scope) => {
        const sql = await kit.storeFn(ctx.tenant)
        const { trackId, ...patch } = parse(sectionPatchSchema, await readBody(ctx.req))
        sendData(ctx.res, await answering(() => upsertSection(sql, { ...patch, trackId, sectionId: ctx.params.id!, actorId: scope.actorId }, scope)))
      }),
    ),
  ]
}
