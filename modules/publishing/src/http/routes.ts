// services/newsletter/src/http/routes.ts
//
// Task 9: all /api/v1/* route handlers for the newsletter leaf service.
//
// All routes run under the Task-3 guard (shared secret + tenant headers).
// Handler shape: each factory receives a `storeFn` callback (DI so tests can
// inject a pre-seeded per-tenant Sql without touching the real storeFor).
//
// Error envelope: {success:false,error} — mirrors the monolith house JSON shape
// (gremion-ui/src/lib/server/response.ts sendError / sendSuccess pattern).
//
// Body reading: the server provides no body helper, so readBody() is module-local.
//
// /healthz/tenants skips the tenant-header guard per guard.ts isHealthzPath(), but server.ts
// requires the internal secret on it before calling tenantHealthHandler.
//
// ── Send 202 / 409 design ──────────────────────────────────────────────────────
// Send → 202, a send that cannot have the newsletter → 409. The claim is made BEFORE
// the answer (claimDispatch), so that a take-back or a move that comes afterwards is
// refused; one that came in between the read and the claim wins, and the send gets
// the 409. Only the sending itself runs on after the 202.

import type http from 'node:http'
import { z } from 'zod'
import {
  InvalidTenantIdError,
  InvalidTenantSlugError,
  TenantIdentityMismatchError,
  type Sql,
  type TenantRef,
} from '../tenant-store.js'
import type { Route, RouteContext } from './router.js'
import { readOrMintCorrelationId } from '@gremion/ports/tracer'
import {
  createMailingList,
  listMailingLists,
  deleteMailingList,
  addMember,
  listMembers,
  deleteMember,
  countSubscribers,
  createNewsletter,
  listNewsletters,
  getNewsletter,
  getSendState,
  updateNewsletter,
  scheduleNewsletter,
  unscheduleNewsletter,
  setNewsletterRecipients,
  getNewsletterRecipients,
  addUnsubscribeByToken,
  recordNewsletterAudit,
} from '../store/index.js'
import { claimDispatch, type DispatchDeps } from '../dispatch.js'

// ── types ─────────────────────────────────────────────────────────────────────

/**
 * Augmented RouteContext: includes the raw request, response, and the
 * resolved tenant identity (extracted from guard-validated headers).
 * The server.ts handle() function casts to this type after guard passes.
 */
export interface ApiContext extends RouteContext {
  req: http.IncomingMessage
  res: http.ServerResponse
  tenant: TenantRef
}

export type ApiHandler = (ctx: ApiContext) => Promise<void>

/** Per-tenant store accessor (injected so tests can supply pre-seeded pools). */
export type StoreFn = (tenant: TenantRef) => Promise<Sql>

/** Dependencies for the send route's async dispatch. */
export interface SendDeps {
  /**
   * F2 (T16): factory receives the per-request correlation id (read-or-minted
   * from the inbound x-correlation-id header) so dispatch, the outbox row, and
   * the NATS envelope all carry the kernel's id rather than falling back to
   * String(newsletterId). Scheduler-initiated dispatches pass a freshly-minted
   * UUID (no HTTP context).
   */
  dispatchDeps: (tenant: TenantRef, sql: Sql, correlationId: string) => DispatchDeps
  /** How long the kernel may take to answer the link base on Send now. */
  linkBaseDeadlineMs?: number
}

// ── JSON helpers ──────────────────────────────────────────────────────────────

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', ...extraHeaders })
  res.end(payload)
}

function sendOk(res: http.ServerResponse, data: unknown, status = 200): void {
  sendJson(res, status, { success: true, data })
}

function sendError(res: http.ServerResponse, status: number, error: string): void {
  sendJson(res, status, { success: false, error })
}

// ── body reader ───────────────────────────────────────────────────────────────

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8')
      if (!raw) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

// ── Zod schemas ───────────────────────────────────────────────────────────────

const CreateListSchema = z.object({
  name: z.string().min(1).max(255),
})

const AddMemberSchema = z.object({
  email: z.string().email(),
  name: z.string().max(255).nullable().optional(),
  source: z.enum(['csv', 'manual']).optional().default('manual'),
})

const CreateNewsletterSchema = z.object({
  title: z.string().min(1).max(255),
  odt_path: z.string().min(1),
  subject: z.string().min(1).max(998),
  created_by: z.string().min(1),
})

const PatchNewsletterSchema = z.object({
  subject: z.string().min(1).max(998).optional(),
  scheduled_at: z.string().nullable().optional(),
  sent_at: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
})

const SetRecipientsSchema = z.object({
  recipients: z.array(
    z.object({
      mailing_list_id: z.number().int().positive().optional(),
      keycloak_group_id: z.string().min(1).optional(),
    }),
  ),
})

const ScheduleSchema = z.object({
  scheduled_at: z.string().datetime(),
})

const SendSchema = z.object({
  actor: z.string().min(1),
})

const UnsubscribeSchema = z.object({
  token: z.string().min(1),
})

const AuditSchema = z.object({
  actor_sub: z.string().min(1),
  action: z.string().min(1),
})

/** The kernel's time to answer the link base on Send now. The app waits 5 s for the whole request. */
export const SEND_LINK_BASE_DEADLINE_MS = 3_000

// ── route builder ─────────────────────────────────────────────────────────────

/**
 * Build all /api/v1/* routes.
 *
 * The server extends RouteContext to carry req+res+tenant via a type cast in
 * server.ts (see T9 note in server.ts handle()). Each handler receives an
 * ApiContext which is the extended RouteContext.
 */
export function buildApiRoutes(storeFn: StoreFn, sendDeps?: SendDeps): Route[] {
  const wrap =
    (handler: ApiHandler): Route['handler'] =>
    async (ctx) => {
      const extended = ctx as unknown as ApiContext
      try {
        await handler(extended)
      } catch (err) {
        if (err instanceof z.ZodError) {
          sendError(extended.res, 400, err.issues.map((e) => e.message).join('; '))
        } else if (
          err instanceof SyntaxError ||
          (err instanceof Error && err.message === 'invalid JSON body')
        ) {
          sendError(extended.res, 400, 'invalid JSON body')
        } else if (err instanceof TenantIdentityMismatchError) {
          // The (id, slug) pair is not the one the catalog binds (audit #534): a
          // stale or forged pair, never a server fault. The body names neither tenant.
          console.warn(`[newsletter:api] ${err.message}`)
          sendError(extended.res, 409, 'tenant_identity_mismatch')
        } else if (err instanceof InvalidTenantIdError) {
          // A tenant id that is not a canonical lowercase uuid (follow-up to audit
          // #534): the caller's error, never a server fault. The body names nothing.
          console.warn(`[newsletter:api] ${err.message}`)
          sendError(extended.res, 400, 'invalid_tenant_id')
        } else if (err instanceof InvalidTenantSlugError) {
          // A slug storeFor will not build a database name from (reserved, or the
          // grammar): the caller's error. The body names nothing.
          console.warn(`[newsletter:api] ${err.message}`)
          sendError(extended.res, 400, 'invalid_tenant_slug')
        } else {
          console.error('[newsletter:api] unhandled route error', err)
          if (!extended.res.headersSent) {
            sendError(extended.res, 500, 'internal error')
          }
        }
      }
    }

  return [
    // ── POST /api/v1/lists ──────────────────────────────────────────────────
    {
      method: 'POST',
      path: '/api/v1/lists',
      handler: wrap(async ({ req, res, tenant }) => {
        const body = CreateListSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        const list = await createMailingList(sql, body.name)
        sendOk(res, list, 201)
      }),
    },

    // ── GET /api/v1/lists ───────────────────────────────────────────────────
    {
      method: 'GET',
      path: '/api/v1/lists',
      handler: wrap(async ({ res, tenant }) => {
        const sql = await storeFn(tenant)
        const lists = await listMailingLists(sql)
        sendOk(res, lists)
      }),
    },

    // ── DELETE /api/v1/lists/:id ────────────────────────────────────────────
    {
      method: 'DELETE',
      path: '/api/v1/lists/:id',
      handler: wrap(async ({ res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid list id')
        const sql = await storeFn(tenant)
        await deleteMailingList(sql, id)
        sendJson(res, 200, { success: true })
      }),
    },

    // ── POST /api/v1/lists/:id/members ──────────────────────────────────────
    {
      method: 'POST',
      path: '/api/v1/lists/:id/members',
      handler: wrap(async ({ req, res, params, tenant }) => {
        const listId = Number(params['id'])
        if (!Number.isInteger(listId) || listId <= 0) return sendError(res, 400, 'invalid list id')
        const body = AddMemberSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        await addMember(sql, listId, body.email, body.name ?? null, body.source)
        sendJson(res, 201, { success: true })
      }),
    },

    // ── GET /api/v1/lists/:id/members ───────────────────────────────────────
    {
      method: 'GET',
      path: '/api/v1/lists/:id/members',
      handler: wrap(async ({ res, params, tenant }) => {
        const listId = Number(params['id'])
        if (!Number.isInteger(listId) || listId <= 0) return sendError(res, 400, 'invalid list id')
        const sql = await storeFn(tenant)
        const members = await listMembers(sql, listId)
        sendOk(res, members)
      }),
    },

    // ── DELETE /api/v1/lists/:id/members/:memberId ──────────────────────────
    {
      method: 'DELETE',
      path: '/api/v1/lists/:id/members/:memberId',
      handler: wrap(async ({ res, params, tenant }) => {
        const memberId = Number(params['memberId'])
        if (!Number.isInteger(memberId) || memberId <= 0)
          return sendError(res, 400, 'invalid member id')
        const sql = await storeFn(tenant)
        await deleteMember(sql, memberId)
        sendJson(res, 200, { success: true })
      }),
    },

    // ── POST /api/v1/newsletters ────────────────────────────────────────────
    {
      method: 'POST',
      path: '/api/v1/newsletters',
      handler: wrap(async ({ req, res, tenant }) => {
        const body = CreateNewsletterSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        const newsletter = await createNewsletter(sql, body)
        sendOk(res, newsletter, 201)
      }),
    },

    // ── GET /api/v1/newsletters ─────────────────────────────────────────────
    {
      method: 'GET',
      path: '/api/v1/newsletters',
      handler: wrap(async ({ res, tenant }) => {
        const sql = await storeFn(tenant)
        const newsletters = await listNewsletters(sql)
        sendOk(res, newsletters)
      }),
    },

    // ── GET /api/v1/newsletters/:id ─────────────────────────────────────────
    {
      method: 'GET',
      path: '/api/v1/newsletters/:id',
      handler: wrap(async ({ res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid newsletter id')
        const sql = await storeFn(tenant)
        const nl = await getNewsletter(sql, id)
        if (!nl) return sendError(res, 404, 'not found')
        sendOk(res, nl)
      }),
    },

    // ── PATCH /api/v1/newsletters/:id ───────────────────────────────────────
    {
      method: 'PATCH',
      path: '/api/v1/newsletters/:id',
      handler: wrap(async ({ req, res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid newsletter id')
        const body = PatchNewsletterSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        const existing = await getNewsletter(sql, id)
        if (!existing) return sendError(res, 404, 'not found')
        await updateNewsletter(sql, id, body)
        const updated = await getNewsletter(sql, id)
        sendOk(res, updated)
      }),
    },

    // ── GET /api/v1/newsletters/:id/recipients ──────────────────────────────
    // Kernel contract endpoint: ServiceNewsletterClient.getNewsletterRecipients
    // (→ countNewsletterRecipients → the /newsletter page loader) reads this.
    // It was never registered at extraction (only PUT existed on this path), so
    // the kernel GET hit a 405 → the ACL client surfaced a 500 on any tenant
    // with ≥1 newsletter. Mirrors the PUT tail: 404 for a missing newsletter,
    // else the recipient set via the standard {success,data} envelope.
    {
      method: 'GET',
      path: '/api/v1/newsletters/:id/recipients',
      handler: wrap(async ({ res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid newsletter id')
        const sql = await storeFn(tenant)
        const existing = await getNewsletter(sql, id)
        if (!existing) return sendError(res, 404, 'not found')
        const recipients = await getNewsletterRecipients(sql, id)
        sendOk(res, recipients)
      }),
    },

    // ── PUT /api/v1/newsletters/:id/recipients ──────────────────────────────
    {
      method: 'PUT',
      path: '/api/v1/newsletters/:id/recipients',
      handler: wrap(async ({ req, res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid newsletter id')
        const body = SetRecipientsSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        const existing = await getNewsletter(sql, id)
        if (!existing) return sendError(res, 404, 'not found')
        await setNewsletterRecipients(sql, id, body.recipients)
        const recipients = await getNewsletterRecipients(sql, id)
        sendOk(res, recipients)
      }),
    },

    // ── POST /api/v1/newsletters/:id/schedule ───────────────────────────────
    {
      method: 'POST',
      path: '/api/v1/newsletters/:id/schedule',
      handler: wrap(async ({ req, res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid newsletter id')
        const body = ScheduleSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        const existing = await getNewsletter(sql, id)
        if (!existing) return sendError(res, 404, 'not found')
        if (!(await scheduleNewsletter(sql, id, body.scheduled_at))) {
          return sendError(res, 409, 'newsletter already sending or sent')
        }
        const updated = await getNewsletter(sql, id)
        sendOk(res, updated)
      }),
    },

    // ── DELETE /api/v1/newsletters/:id/schedule ─────────────────────────────
    // Take a scheduled newsletter back to a draft. 409 once it is not scheduled.
    {
      method: 'DELETE',
      path: '/api/v1/newsletters/:id/schedule',
      handler: wrap(async ({ res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid newsletter id')
        const sql = await storeFn(tenant)
        const existing = await getNewsletter(sql, id)
        if (!existing) return sendError(res, 404, 'not found')
        if (!(await unscheduleNewsletter(sql, id))) {
          return sendError(res, 409, 'newsletter is not scheduled')
        }
        const updated = await getNewsletter(sql, id)
        sendOk(res, updated)
      }),
    },

    // ── POST /api/v1/newsletters/:id/send ────────────────────────────────────
    // Returns 202 once the newsletter is claimed; the sending runs on. 409 if it is already
    // 'sending' or 'sent', or was changed since this request read it. 503 if sending cannot
    // be started (no link base): nothing is claimed then and the newsletter stays as it was.
    {
      method: 'POST',
      path: '/api/v1/newsletters/:id/send',
      handler: wrap(async ({ req, res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid newsletter id')
        const body = SendSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        const seen = await getSendState(sql, id)
        if (!seen) return sendError(res, 404, 'not found')

        if (seen.status === 'sending' || seen.status === 'sent') {
          return sendError(res, 409, 'newsletter already sending or sent')
        }

        // F2 (T16): read the inbound x-correlation-id forwarded by the kernel
        // ACL client and validate/mint via readOrMintCorrelationId so the leaf
        // dispatch, outbox row, and NATS envelope carry the kernel's id.
        const rawCorrId = req.headers['x-correlation-id']
        const correlationId = readOrMintCorrelationId(
          Array.isArray(rawCorrId) ? rawCorrId[0] : rawCorrId,
        )
        const accepted = { success: true, data: { newsletterId: id, status: 'sending' } }

        if (!sendDeps) {
          console.warn(
            `[newsletter:send] no sendDeps injected — newsletter #${id} not dispatched`,
          )
          return sendJson(res, 202, accepted)
        }

        let send: (() => Promise<void>) | null
        try {
          send = await claimDispatch(tenant, id, body.actor, {
            ...sendDeps.dispatchDeps(tenant, sql, correlationId),
            ifStill: seen,
            linkBaseDeadlineMs: sendDeps.linkBaseDeadlineMs ?? SEND_LINK_BASE_DEADLINE_MS,
          })
        } catch (err) {
          console.error(
            `[newsletter:send] newsletter #${id} not started:`,
            err instanceof Error ? err.message : String(err),
          )
          return sendError(res, 503, 'sending could not be started')
        }
        if (!send) return sendError(res, 409, 'newsletter was changed, or is already sending or sent')

        sendJson(res, 202, accepted)
        void send().catch((err) => {
          console.error(
            `[newsletter:send] async dispatch failed for newsletter #${id}:`,
            err instanceof Error ? err.message : String(err),
          )
        })
      }),
    },

    // ── POST /api/v1/unsubscribe ─────────────────────────────────────────────
    {
      method: 'POST',
      path: '/api/v1/unsubscribe',
      handler: wrap(async ({ req, res, tenant }) => {
        const body = UnsubscribeSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        const result = await addUnsubscribeByToken(sql, body.token)
        if (result.ok) {
          sendJson(res, 200, { ok: true })
        } else {
          sendJson(res, 200, { ok: false, reason: result.reason })
        }
      }),
    },

    // ── GET /api/v1/stats ────────────────────────────────────────────────────
    {
      method: 'GET',
      path: '/api/v1/stats',
      handler: wrap(async ({ res, tenant }) => {
        const sql = await storeFn(tenant)
        const subscribers = await countSubscribers(sql)
        const newsletterRows = await sql<{ c: string }[]>`SELECT COUNT(*) AS c FROM newsletters`
        const newsletters = Number(newsletterRows[0]!.c)
        sendOk(res, { subscribers, newsletters })
      }),
    },

    // ── POST /api/v1/newsletters/:id/audit ───────────────────────────────────
    {
      method: 'POST',
      path: '/api/v1/newsletters/:id/audit',
      handler: wrap(async ({ req, res, params, tenant }) => {
        const id = Number(params['id'])
        if (!Number.isInteger(id) || id <= 0) return sendError(res, 400, 'invalid newsletter id')
        const body = AuditSchema.parse(await readBody(req))
        const sql = await storeFn(tenant)
        const existing = await getNewsletter(sql, id)
        if (!existing) return sendError(res, 404, 'not found')
        await recordNewsletterAudit(sql, id, body.actor_sub, body.action)
        sendJson(res, 200, { success: true })
      }),
    },
  ]
}

// ── /healthz/tenants handler ──────────────────────────────────────────────────
// Served from the /healthz* path in server.ts, which asks for the internal secret on this
// sub-path. Returns per-tenant DB ping + subscriber + newsletter counts for the health display.
// A failure carries a fixed code in `error`; the detail is logged server-side.

export interface TenantHealth {
  tenant_id: string
  tenant_slug: string
  db_ok: boolean
  subscribers?: number
  newsletters?: number
  error?: string
}

export type TenantLister = () => Promise<TenantRef[]>

/** How long one stage of the answer (the catalog listing, then every tenant probe side by side) may take.
 *  A database that accepts the connection and never answers would otherwise hold the whole answer back,
 *  and the fleet health command that reads this route fails every tenant's leaf check when it does not
 *  hear in time. Worst case for the whole answer: two stages. Keep twice this below the command's
 *  LEAF_HEALTH_TIMEOUT_MS (gremion-ui/src/lib/server/tenant/health.ts). */
export const HEALTHZ_STAGE_DEADLINE_MS = 8_000

class HealthzDeadlineError extends Error {}

/** `work`, or a HealthzDeadlineError after `ms`. A late settle of `work` is ignored; the timer is always cleared. */
async function withinHealthzDeadline<R>(work: PromiseLike<R>, ms: number): Promise<R> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new HealthzDeadlineError(`no answer within ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([work, deadline])
  } finally {
    clearTimeout(timer)
  }
}

export async function tenantHealthHandler(
  res: http.ServerResponse,
  listTenants: TenantLister,
  storeFn: StoreFn,
  stageDeadlineMs: number = HEALTHZ_STAGE_DEADLINE_MS,
): Promise<void> {
  let tenants: TenantRef[]
  try {
    tenants = await withinHealthzDeadline(listTenants(), stageDeadlineMs)
  } catch (err) {
    console.error('[newsletter] /healthz/tenants: tenant listing failed', err)
    res.writeHead(503, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ success: false, error: 'tenant_listing_failed' }))
    return
  }

  const results: TenantHealth[] = await Promise.all(
    tenants.map(async (t): Promise<TenantHealth> => {
      try {
        const [subRows, nlRows] = await withinHealthzDeadline(
          (async () => {
            const sql = await storeFn(t)
            return Promise.all([
              sql<{ c: string }[]>`SELECT COUNT(DISTINCT email) AS c FROM mailing_list_members`,
              sql<{ c: string }[]>`SELECT COUNT(*) AS c FROM newsletters`,
            ])
          })(),
          stageDeadlineMs,
        )
        return {
          tenant_id: t.id,
          tenant_slug: t.slug,
          db_ok: true,
          subscribers: Number(subRows[0]!.c),
          newsletters: Number(nlRows[0]!.c),
        }
      } catch (err) {
        console.error(`[newsletter] /healthz/tenants: tenant ${t.id} (${t.slug}) DB probe failed`, err)
        return { tenant_id: t.id, tenant_slug: t.slug, db_ok: false, error: 'db_unreachable' }
      }
    }),
  )

  const allOk = results.every((r) => r.db_ok)
  res.writeHead(allOk ? 200 : 503, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ success: allOk, data: results }))
}
