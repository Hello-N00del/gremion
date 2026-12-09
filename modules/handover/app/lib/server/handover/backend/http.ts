// modules/handover/app/lib/server/handover/backend/http.ts
//
// The app half's one way to call the handover leaf (HANDOVER_SERVICE_URL), the same shape as the board's
// service client. Every call carries the internal secret (INTERNAL_HANDOVER_SECRET), the tenant of the request
// (id and slug from getTenant(), so a call outside a request cannot be made) and the person who acts
// (x-actor-id, the Keycloak user id); the leaf's visibility and signing rules read it.
//
// `path` is relative to /api/v1 and starts with '/', e.g. '/tracks?units=a,b&admin=0'. `init.body` is JSON
// encoded here (a string is sent as it is, already JSON). The leaf answers { success, data } or
// { success:false, error }: the resolved value is `data`; a refusal throws HandoverServiceError(status, code),
// with the extra fields of the refusal (`reason` of looks_like_secret, the item of gate_open) in `details`.
//
// Retry: ONE retry, only for GET and HEAD, only after a network failure, a timeout or a 503. A write is never
// repeated. Timeout 5 s per attempt. Every timeout and retry leaves a console.warn line with method, path (no
// query: it may carry unit ids) and attempt.
import { getTenant } from '$lib/server/tenant/context'

/** Thrown for every answer that is not a success of the leaf. `status` mirrors the HTTP status. */
export class HandoverServiceError extends Error {
  readonly status: number
  /** The leaf's error text ('looks_like_secret', 'gate_open', 'not_found'...), or undefined when the body had none. */
  readonly code: string | undefined
  /** The other fields of the refusal body, e.g. { reason } or { itemId }. */
  readonly details: Readonly<Record<string, unknown>>
  constructor(status: number, code?: string, details: Record<string, unknown> = {}) {
    super(`[handover-service] leaf returned ${status}${code ? `: ${code}` : ''}`)
    this.name = 'HandoverServiceError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export interface HandoverFetchInit {
  method?: string
  body?: unknown
}

export interface HandoverFetchOptions {
  /** Test seam; defaults to globalThis.fetch. */
  fetchImpl?: typeof globalThis.fetch
}

const REQUEST_TIMEOUT_MS = 5000
const API_PREFIX = '/api/v1'
const IDEMPOTENT = new Set(['GET', 'HEAD'])
// '/' then path characters; no '..' segment, no '//', no whitespace or control character, no scheme.
const SAFE_PATH = /^\/(?:[A-Za-z0-9_\-.~%:,=&+@!$'()*;]|\/(?!\/))*(?:\?[A-Za-z0-9_\-.~%:,=&+@!$'()*;/]*)?$/

function checkPath(path: string): void {
  const pathOnly = path.split('?')[0]!
  if (!SAFE_PATH.test(path) || pathOnly.includes('//') || !segmentsStayInside(pathOnly)) {
    throw new Error('[handover-service] refused path: it must start with a single / and hold no dot segment (also percent-encoded), scheme or whitespace')
  }
}

// The URL a fetch builds resolves '.' and '..' also when they are percent-encoded (%2e%2e), so the segments are
// read the way the URL reads them: decoded. An encoded separator (%2f, %5c) would hide a segment border from this
// check and is refused too; so is a percent sequence that does not decode.
function segmentsStayInside(pathOnly: string): boolean {
  for (const segment of pathOnly.split('/')) {
    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    } catch {
      return false
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes(String.fromCharCode(92))) return false
  }
  return true
}

function serviceUrl(): string {
  const url = process.env.HANDOVER_SERVICE_URL
  if (!url) throw new Error('[handover-service] HANDOVER_SERVICE_URL is not set (the handover leaf, e.g. http://handover-service:8080)')
  return url.replace(/\/+$/, '')
}

function secret(): string {
  const s = process.env.INTERNAL_HANDOVER_SECRET
  if (!s) throw new Error('[handover-service] INTERNAL_HANDOVER_SECRET is not set (the shared secret of the handover leaf)')
  return s
}

const logPath = (path: string): string => `${API_PREFIX}${path.split('?')[0]}`

function warnLeaf(what: string, method: string, path: string, attempt: number, extra = ''): void {
  console.warn(`[handover-service] leaf request ${what} method=${method} path=${logPath(path)} attempt=${attempt}${extra}`)
}

async function attemptOnce(
  fetchImpl: typeof globalThis.fetch,
  method: string,
  path: string,
  body: string | undefined,
  headers: Record<string, string>,
  attempt: number,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${serviceUrl()}${API_PREFIX}${path}`, { method, headers, body, signal: controller.signal })
    let parsed: unknown
    try {
      parsed = await res.json()
    } catch (err) {
      // The 5 s limit also covers the body: a stalled body is a timeout (retried for a GET), not an answer without envelope.
      // So is a connection that drops halfway through an answer; only text that is no JSON counts as an answer without envelope.
      if (controller.signal.aborted || (res.ok && !(err instanceof SyntaxError))) throw err
      parsed = undefined
    }
    const rec = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
    if (!res.ok) {
      const { success: _s, error, ...rest } = rec ?? {}
      throw new HandoverServiceError(res.status, typeof error === 'string' ? error : undefined, rest)
    }
    if (rec === undefined || rec.success !== true || !('data' in rec)) throw new HandoverServiceError(res.status, 'malformed_response')
    return rec.data
  } catch (err) {
    if (controller.signal.aborted) warnLeaf('timed out', method, path, attempt, ` timeoutMs=${REQUEST_TIMEOUT_MS}`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/** One call to the handover leaf for the person `actorId`, inside a tenant request. See the file header. */
export async function handoverFetch(path: string, init: HandoverFetchInit, actorId: string, opts: HandoverFetchOptions = {}): Promise<unknown> {
  checkPath(path)
  if (typeof actorId !== 'string' || actorId.trim() === '') throw new Error('[handover-service] a call needs the actor id of the person who acts')
  const tenant = getTenant()
  const method = (init.method ?? 'GET').toUpperCase()
  const body = init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body)
  const headers: Record<string, string> = {
    'x-internal-auth': secret(),
    'x-tenant-id': tenant.id,
    'x-tenant-slug': tenant.slug,
    'x-actor-id': actorId,
  }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  try {
    return await attemptOnce(fetchImpl, method, path, body, headers, 1)
  } catch (err) {
    const retryable = IDEMPOTENT.has(method) && (!(err instanceof HandoverServiceError) || err.status === 503)
    if (!retryable) throw err
    warnLeaf('retried', method, path, 1, ` reason="${err instanceof HandoverServiceError ? `status ${err.status}` : 'no answer'}"`)
    return attemptOnce(fetchImpl, method, path, body, headers, 2)
  }
}
