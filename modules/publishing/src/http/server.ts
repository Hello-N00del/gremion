// services/newsletter/src/http/server.ts
// The node:http server (NO web framework — D-P1-1). It owns the request lifecycle:
//   /healthz          → guard-EXEMPT, returns {"status":"ok"}
//   /healthz/tenants  → internal secret required (401 otherwise), per-tenant DB ping
//   everything else   → checkGuard() (403 bad secret / 400 bad tenant headers) then
//                       the router (404 unknown path / 405 wrong method / dispatch)
// T9: routes receive an extended RouteContext carrying req + res + tenant so
// handlers in routes.ts can read the body and write the response directly.
import http from 'node:http'
import { createRouter, type Route, type RouteContext } from './router.js'
import { checkGuard, hasInternalSecret, isHealthzPath } from './guard.js'
import type { TenantLister, StoreFn } from './routes.js'
import { tenantHealthHandler } from './routes.js'

export interface ServerOptions {
  /** Shared secret expected in x-internal-auth (INTERNAL_NEWSLETTER_SECRET). */
  secret: string | undefined
  /** API routes (Task 9). Empty array in the T3 scaffold. */
  routes?: Route[]
  /** Optional per-tenant health data source (Task 9 /healthz/tenants). */
  healthz?: {
    listTenants: TenantLister
    storeFn: StoreFn
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', ...extraHeaders })
  res.end(payload)
}

export function createServer(opts: ServerOptions): http.Server {
  const router = createRouter(opts.routes ?? [])

  return http.createServer((req, res) => {
    void handle(req, res).catch((err) => {
      // Last-resort handler — never leak internals.
      console.error('[newsletter] unhandled request error', err)
      if (!res.headersSent) sendJson(res, 500, { success: false, error: 'internal error' })
    })
  })

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? 'GET'
    // Strip the query string; node gives us a path-relative URL.
    const path = (req.url ?? '/').split('?')[0] ?? '/'

    // Health probe: exempt from the guard, no tenant context.
    if (isHealthzPath(path)) {
      if (method !== 'GET') {
        return sendJson(res, 405, { success: false, error: 'method not allowed' }, { allow: 'GET' })
      }
      // /healthz/tenants → per-tenant DB ping (health-pane feed). Internal only: 401 before the
      // catalog or any tenant pool is touched. Plain /healthz (the container healthcheck) stays open.
      if (path === '/healthz/tenants' && opts.healthz) {
        if (!hasInternalSecret(req.headers as Record<string, string | undefined>, opts.secret)) {
          return sendJson(res, 401, { success: false, error: 'unauthorized' })
        }
        return tenantHealthHandler(res, opts.healthz.listTenants, opts.healthz.storeFn)
      }
      return sendJson(res, 200, { status: 'ok' })
    }

    // Internal guard: shared secret + tenant headers.
    const guard = checkGuard({
      path,
      headers: req.headers as Record<string, string | undefined>,
      secret: opts.secret,
    })
    if (!guard.ok) {
      return sendJson(res, guard.status, { success: false, error: guard.message })
    }

    // Route dispatch. T9: thread req + res + tenant into the context so
    // handlers in routes.ts can read the body and write the response directly.
    const m = router.match(method, path)
    if (m.type === 'not-found') {
      return sendJson(res, 404, { success: false, error: 'not found' })
    }
    if (m.type === 'method-not-allowed') {
      return sendJson(res, 405, { success: false, error: 'method not allowed' }, { allow: [...m.allowed].join(', ') })
    }
    // Cast to include the extended ApiContext fields that routes.ts handlers expect.
    const ctx = { params: m.params, req, res, tenant: guard.tenant } as unknown as RouteContext
    await m.handler(ctx)
  }
}
