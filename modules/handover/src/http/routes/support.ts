// modules/handover/src/http/routes/support.ts
//
// What every route file of the leaf shares: the per-tenant store accessor, the JSON envelope
// ({ success: true, data } / { success: false, error }), the body reader and wrap(), which turns
// a thrown error into the right answer. The route files (tracks, events, snapshots, contributions)
// build their handlers on createRouteKit(store) and stay free of transport details.
//
// Error mapping in wrap():
//   RefusedError (tenant-level refusal from the store accessor) -> its status + code (404 / 503 + Retry-After)
//   HttpError(status, code, details?)  -> that status, { success:false, error: code, ...details }
//   ZodError                           -> 400 with the messages
//   unparseable JSON body              -> 400 invalid JSON body
//   SQLSTATE 3D000 at query time       -> 404 tenant_not_provisioned (the database was dropped under a cached verdict)
//   SQLSTATE 42501 and the connect itself is refused -> 404 tenant_not_provisioned (module switched off)
//   57P01/57P02/57P03, a lost connection -> re-classify the tenant: 404 when its database is gone, else 503
//   22P02 (a malformed id)             -> the route's own 404 (`badRef`), when it names one
//   22021 (text Postgres refuses)      -> 400 invalid text
// Anything else is a 500 and is logged.
import type http from 'node:http'
import { ZodError } from 'zod'
import type { Sql, TenantRef } from '../../store/index.js'
import {
  CONNECTION_LOST,
  isRefusal,
  isTenantDatabaseOff,
  NOT_PROVISIONED,
  sqlState,
  unavailable,
  warnIfConnectRefused,
  type Refusal,
} from '../../store/tenant-db.js'
import type { Route, RouteContext } from '../router.js'

export interface ApiContext extends RouteContext {
  req: http.IncomingMessage
  res: http.ServerResponse
  tenant: TenantRef
}

export type ApiHandler = (ctx: ApiContext) => Promise<void>

/**
 * Per-tenant store accessor: the tenant's (tenant, handover) pool, or a tenant-level refusal
 * (404 tenant_not_provisioned, 503 schema_not_current / tenant_unavailable). buildApp supplies it.
 */
export type StoreFn = (tenant: TenantRef) => Promise<Sql | Refusal>

/** A row id as Postgres' uuid type accepts it in canonical form (any version: rows use gen_random_uuid). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Thrown by a handler or a store op to answer a specific status with a stable code. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(code)
  }
}

/** Thrown to answer a tenant-level refusal (caught by wrap()). */
class RefusedError extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.code)
  }
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  res.writeHead(status, { 'content-type': 'application/json', ...extraHeaders })
  res.end(JSON.stringify(body))
}

/** 200 (or `status`) with the success envelope. */
export function sendData(res: http.ServerResponse, data: unknown, status = 200): void {
  sendJson(res, status, { success: true, data })
}

export function sendError(res: http.ServerResponse, status: number, error: string, details: Readonly<Record<string, unknown>> = {}): void {
  sendJson(res, status, { success: false, error, ...details })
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

/** After a body passed its bound, this many more bytes are read and dropped before the connection is cut. */
const DRAIN_LIMIT = 64 << 20

/**
 * The request body as parsed JSON ({} when empty). Bounded: a body past 1 MiB is refused with 413. The reader
 * stops buffering at the bound but keeps consuming (and dropping) what the client is still sending, so the 413
 * answer reaches a client that is mid-upload instead of meeting a reset socket (closing a connection that still
 * has unread upload makes the kernel reset it, and the client then never reads the answer). A client that keeps
 * sending past DRAIN_LIMIT is cut.
 */
export async function readBody(req: http.IncomingMessage, maxBytes = 1 << 20): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let refused = false
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (refused) {
        if (size > maxBytes + DRAIN_LIMIT) req.destroy()
        return
      }
      if (size > maxBytes) {
        refused = true
        chunks.length = 0
        reject(new HttpError(413, 'body_too_large'))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (refused) return
      const raw = Buffer.concat(chunks).toString('utf-8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

export interface RouteKit {
  /** The tenant's pool, or a RefusedError that wrap() answers. */
  storeFn(tenant: TenantRef): Promise<Sql>
  /**
   * @param badRef the route's 404 code for a reference that is malformed (22P02), when it has one.
   */
  wrap(handler: ApiHandler, badRef?: string): Route['handler']
}

export function createRouteKit(store: StoreFn): RouteKit {
  const storeFn = async (tenant: TenantRef): Promise<Sql> => {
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

  const wrap =
    (handler: ApiHandler, badRef?: string): Route['handler'] =>
    async (ctx) => {
      const extended = ctx as unknown as ApiContext
      try {
        await handler(extended)
      } catch (err) {
        const code = sqlState(err)
        if (err instanceof RefusedError) {
          sendRefusal(extended.res, err.refusal)
        } else if (err instanceof HttpError) {
          sendError(extended.res, err.status, err.code, err.details)
        } else if (err instanceof ZodError) {
          sendError(extended.res, 400, err.issues.map((e) => e.message).join('; '))
        } else if (err instanceof SyntaxError || (err instanceof Error && err.message === 'invalid JSON body')) {
          sendError(extended.res, 400, 'invalid JSON body')
        } else if (code === '3D000') {
          sendRefusal(extended.res, NOT_PROVISIONED)
        } else if (code === '42501' && (await connectionRefused(extended.tenant))) {
          // a 404 is invisible to 5xx alerting: say so, so a stray revoke on an enabled module can be told from a switch-off
          console.warn('[handover:api] the tenant database refused the connection (42501): answering tenant_not_provisioned', extended.tenant.id)
          sendRefusal(extended.res, NOT_PROVISIONED)
        } else if (code !== undefined && CONNECTION_LOST.has(code)) {
          sendRefusal(extended.res, await reclassify(extended.tenant))
        } else if (code === '22P02' && badRef) {
          sendError(extended.res, 404, badRef)
        } else if (code === '22021') {
          // text Postgres refuses to store (e.g. a NUL byte): the caller's input
          sendError(extended.res, 400, 'invalid text')
        } else {
          console.error('[handover:api] unhandled route error', err)
          if (!extended.res.headersSent) sendError(extended.res, 500, 'internal error')
        }
      }
    }

  return { storeFn, wrap }
}
