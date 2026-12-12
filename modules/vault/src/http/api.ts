// modules/vault/src/http/api.ts
//
// The route kit: what every route builder is handed, so all routes answer the same way.
//
//   sql(tenant)        the customer's pool, or a tenant-level refusal (404 tenant_not_provisioned,
//                      503 schema_not_current or tenant_unavailable) that route() answers
//   scope(ctx, opts)   the scope headers (x-vault-actor, x-vault-units, x-vault-chain), 400 when bad
//   body(ctx)          the JSON body, at most 400 KiB (413 body_too_large), 400 invalid_json
//   ok / fail          { success: true, data } and { success: false, error }
//   route(handler)     wraps a handler with the ONE error mapping below
//
// Error mapping (route()):
//   a tenant refusal                    -> its status and code, cache-control: no-store, Retry-After on a 503
//   HttpError                           -> its status and code
//   a zod error                         -> 400 with the messages
//   SQLSTATE 3D000 at query time        -> 404 tenant_not_provisioned (the database was dropped under a cached gate verdict)
//   SQLSTATE 42501 and the connection is refused
//                                       -> 404 tenant_not_provisioned (the module is switched off)
//   a lost connection (57P01..., ECONNRESET...)
//                                       -> re-classify the tenant: 404 when its database is gone, else 503
//   SQLSTATE 22P02 (a malformed id)     -> 404 not_found, the same answer as a random id
//   SQLSTATE 22021 (text Postgres refuses, e.g. a NUL byte) -> 400 invalid_text
//   anything else                       -> 500 { success: false, error: 'internal error' } and one log line
//                                          with the error class and SQLSTATE, never the message or a body
import type http from 'node:http'
import { z } from 'zod'
import type { Scope, Sql, TenantRef } from '../store/index.js'
import {
  CONNECTION_LOST,
  isRefusal,
  isTenantDatabaseOff,
  NOT_PROVISIONED,
  sqlState,
  unavailable,
  warnIfConnectRefused,
  type Refusal,
} from '../store/tenant-db.js'
import { ensureBody } from './body.js'
import { HttpError } from './errors.js'
import type { Route, RouteContext } from './router.js'
import { parseScope, type ParseScopeOptions } from './scope.js'

export { HttpError } from './errors.js'

export interface ApiContext extends RouteContext {
  req: http.IncomingMessage
  res: http.ServerResponse
  tenant: TenantRef
}

export type ApiHandler = (ctx: ApiContext) => Promise<void>

/** Per-tenant store accessor: the tenant's pool, or a tenant-level refusal. buildApp (src/app.ts) supplies it. */
export type StoreFn = (tenant: TenantRef) => Promise<Sql | Refusal>

/** What one route file exports: a function from the kit to its routes. */
export type RouteBuilder = (kit: RouteKit) => Route[]

export interface RouteKit {
  sql(tenant: TenantRef): Promise<Sql>
  scope(ctx: ApiContext, opts?: ParseScopeOptions): Scope
  body(ctx: ApiContext): Promise<unknown>
  ok(res: http.ServerResponse, status: number, data: unknown): void
  fail(res: http.ServerResponse, status: number, error: string): void
  route(handler: ApiHandler): Route['handler']
}

/** Thrown by sql() to answer a tenant-level refusal (caught by route()). */
class RefusedError extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.code)
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  res.writeHead(status, { 'content-type': 'application/json', ...extraHeaders })
  res.end(JSON.stringify(body))
}

/** A refusal is about the tenant, not the resource: never cached by anyone downstream. */
function sendRefusal(res: http.ServerResponse, refusal: Refusal): void {
  sendJson(
    res,
    refusal.status,
    { success: false, error: refusal.code },
    { 'cache-control': 'no-store', ...(refusal.retryAfter !== undefined ? { 'retry-after': String(refusal.retryAfter) } : {}) },
  )
}

export function createRouteKit(store: StoreFn): RouteKit {
  const sql = async (tenant: TenantRef): Promise<Sql> => {
    const r = await store(tenant)
    if (isRefusal(r)) throw new RefusedError(r)
    return r
  }

  /** After a lost connection: is the tenant's database gone (404) or just unreachable (503)? */
  const reclassify = async (tenant: TenantRef): Promise<Refusal> => {
    try {
      const r = await store(tenant)
      if (isRefusal(r)) return r
      await r`SELECT 1`
      return unavailable()
    } catch (err) {
      warnIfConnectRefused(err, tenant.id)
      return isTenantDatabaseOff(err) ? NOT_PROVISIONED : unavailable()
    }
  }

  /** A 42501 from a query: true only when the connection itself is refused (a blocked database), not a missing table grant. */
  const connectionRefused = async (tenant: TenantRef): Promise<boolean> => {
    try {
      const r = await store(tenant)
      // the schema gate saw the same refused connect and already answered "not provisioned": that IS the 404
      if (isRefusal(r)) return r.code === NOT_PROVISIONED.code
      await r`SELECT 1`
      return false
    } catch (err) {
      return isTenantDatabaseOff(err)
    }
  }

  const fail = (res: http.ServerResponse, status: number, error: string): void => sendJson(res, status, { success: false, error })

  const route =
    (handler: ApiHandler): Route['handler'] =>
    async (ctx) => {
      const extended = ctx as unknown as ApiContext
      const { res, tenant } = extended
      try {
        await handler(extended)
      } catch (err) {
        const code = sqlState(err)
        if (err instanceof RefusedError) {
          sendRefusal(res, err.refusal)
        } else if (err instanceof HttpError) {
          fail(res, err.status, err.code)
        } else if (err instanceof z.ZodError) {
          fail(res, 400, err.issues.map((e) => e.message).join('; '))
        } else if (code === '3D000') {
          sendRefusal(res, NOT_PROVISIONED)
        } else if (code === '42501' && (await connectionRefused(tenant))) {
          // a 404 is invisible to 5xx alerting: say so, so a stray revoke on an enabled module can be told from a switch-off
          console.warn('[vault:api] the tenant database refused the connection (42501): answering tenant_not_provisioned', tenant.id)
          sendRefusal(res, NOT_PROVISIONED)
        } else if (code !== undefined && CONNECTION_LOST.has(code)) {
          sendRefusal(res, await reclassify(tenant))
        } else if (code === '22P02') {
          fail(res, 404, 'not_found')
        } else if (code === '22021') {
          fail(res, 400, 'invalid_text')
        } else {
          // the class and the SQLSTATE only: a database message can carry a key or a value
          console.error('[vault:api] unhandled route error', err instanceof Error ? err.name : typeof err, code ?? '')
          if (!res.headersSent) fail(res, 500, 'internal error')
        }
      }
    }

  return {
    sql,
    scope(ctx, opts) {
      const r = parseScope(ctx.req.headers as Record<string, string | undefined>, opts)
      if (!r.ok) throw new HttpError(r.status, r.error)
      return r.scope
    },
    body: (ctx) => ensureBody(ctx.req),
    ok: (res, status, data) => sendJson(res, status, { success: true, data }),
    fail,
    route,
  }
}
