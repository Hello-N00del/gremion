import type { Handle, RequestEvent } from '@sveltejs/kit'
import { sameOriginPath } from '$lib/safe-redirect'

/**
 * A sign-in callback that fails because of the visitor's own browser state (the state / PKCE
 * check cookie is missing, expired, already used or unreadable on return, the provider sent the
 * visitor back with an error, or the one-time code was already redeemed) must restart the
 * sign-in. Auth.js answers every such error with a redirect to its own error page, and that
 * page is HTTP 500.
 *
 * Two parts, wired in auth.ts and hooks.server.ts:
 *  - authCallbackLogger: the Auth.js logger of one request. It is the only place that still
 *    sees the real error kind (the redirect only says "Configuration"). It logs the kind once,
 *    with the reason the library wrapped (never a token, code or cookie value; for the two kinds
 *    that wrap an arbitrary failure the library's record including the wrapped root cause
 *    follows), and marks the request when the kind is one a fresh sign-in is offered for.
 *  - withCallbackRecovery: wraps the Auth.js handle and, for a marked callback, answers with
 *    a redirect to /auth/login?error=callback and the check cookies cleared.
 */

/** Kinds a fresh sign-in is offered for. A refusal by the provider (AccessDenied) is not one:
 *  starting over would only repeat it. */
export const RECOVERABLE_CALLBACK_ERRORS: ReadonlySet<string> = new Set([
  'InvalidCheck',
  'OAuthCallbackError',
  'CallbackRouteError',
])

/** Of those, the kinds that wrap an arbitrary failure (a rejected code exchange, a throw from a
 *  callback of ours): the visitor still gets the restart, but the log keeps the library's own
 *  record (kind, message, wrapped root cause and stack), so a server-side fault stays visible.
 *  InvalidCheck has a fixed outer text; the reason it hides (cookie missing, cookie unreadable,
 *  created for another provider, expired) sits in its cause and goes on the one warn line. */
const WRAPS_ARBITRARY_FAILURE: ReadonlySet<string> = new Set(['OAuthCallbackError', 'CallbackRouteError'])

/** Auth.js check cookies (state, PKCE verifier, nonce), each in its plain and __Secure- form. */
const CHECK_COOKIES = ['state', 'pkce.code_verifier', 'nonce'].flatMap((n) => [`authjs.${n}`, `__Secure-authjs.${n}`])
const CALLBACK_URL_COOKIES = ['authjs.callback-url', '__Secure-authjs.callback-url']

const CALLBACK_PREFIX = '/auth/callback/'

/** Requests whose callback failed in a recoverable way; keyed by the request object. */
const marked = new WeakSet<Request>()

function callbackPath(event: RequestEvent): string {
  return (event.locals as { decodedPath?: string }).decodedPath ?? event.url.pathname
}

function isCallback(event: RequestEvent): boolean {
  return callbackPath(event).startsWith(CALLBACK_PREFIX)
}

/** The reason an InvalidCheck wraps ("state cookie was missing", a token decode failure, ...). It
 *  tells a cookie that did not come back (attributes, age, host) from one that came back but
 *  cannot be read (secrets that differ between instances). The library's wording holds no
 *  request value; it is still reduced to one bounded line. */
function causeText(error: Error): string {
  const cause: unknown = error.cause
  if (!(cause instanceof Error)) return ''
  return cause.message.replace(/\s+/g, ' ').trim().slice(0, 120)
}

function errorKind(error: unknown): string {
  if (error instanceof Error) {
    const type = (error as { type?: unknown }).type
    return typeof type === 'string' && type !== '' ? type : error.name
  }
  return 'UnknownError'
}

/** Config `logger` for Auth.js, one per request (buildAuthConfig runs per request). */
export function authCallbackLogger(event: RequestEvent): { error: (error: Error) => void } {
  return {
    error(error) {
      const kind = errorKind(error)
      if (isCallback(event) && RECOVERABLE_CALLBACK_ERRORS.has(kind)) {
        marked.add(event.request)
        const tenant = (event.locals as { tenant?: { id?: string } }).tenant
        const reason = WRAPS_ARBITRARY_FAILURE.has(kind) ? '' : causeText(error)
        console.warn(
          `[auth] sign-in callback failed, restarting sign-in tenant=${String(tenant?.id ?? '').slice(0, 64)} kind=${kind}` +
            (reason === '' ? '' : ` cause=${JSON.stringify(reason)}`),
        )
        if (!WRAPS_ARBITRARY_FAILURE.has(kind)) return
      }
      logLikeLibrary(kind, error)
    },
  }
}

/** The library's own error log (@auth/core lib/utils/logger.js), without colour codes: kind and
 *  message, then the wrapped root cause with its stack and details when there is one (the
 *  message of a wrapped failure is only a pointer to the library docs), else the stack. */
function logLikeLibrary(kind: string, error: Error): void {
  console.error(`[auth][error] ${kind}: ${error.message}`)
  const cause: unknown = error.cause
  if (cause && typeof cause === 'object' && 'err' in cause && cause.err instanceof Error) {
    const { err, ...details } = cause
    console.error('[auth][cause]:', err.stack)
    let text = ''
    try {
      text = JSON.stringify(details, null, 2)
    } catch {
      text = '(not serialisable)'
    }
    console.error('[auth][details]:', text)
  } else if (error.stack) {
    console.error(error.stack.replace(/.*/, '').substring(1))
  }
}

function cookieValue(header: string | null, names: readonly string[]): string | null {
  if (!header) return null
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (!names.includes(part.slice(0, eq).trim())) continue
    const raw = part.slice(eq + 1).trim()
    try {
      return decodeURIComponent(raw)
    } catch {
      return null
    }
  }
  return null
}

/** The page the visitor wanted, as a same-origin path ('/' when unknown or foreign). */
function wantedPath(event: RequestEvent): string {
  const stored = cookieValue(event.request.headers.get('cookie'), CALLBACK_URL_COOKIES)
  if (!stored) return '/'
  let candidate = stored
  if (!stored.startsWith('/')) {
    try {
      const url = new URL(stored)
      if (url.origin !== event.url.origin) return '/'
      candidate = url.pathname + url.search + url.hash
    } catch {
      return '/'
    }
  }
  return sameOriginPath(candidate)
}

function clearCookieLine(name: string, secure: boolean): string {
  return `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure || name.startsWith('__Secure-') ? '; Secure' : ''}`
}

function restartSignIn(event: RequestEvent): Response {
  const target = new URLSearchParams({ error: 'callback' })
  const wanted = wantedPath(event)
  if (wanted !== '/') target.set('callbackUrl', wanted)
  const headers = new Headers({
    location: `/auth/login?${target}`,
    'cache-control': 'no-store',
  })
  const secure = event.url.protocol === 'https:'
  for (const name of CHECK_COOKIES) headers.append('set-cookie', clearCookieLine(name, secure))
  return new Response(null, { status: 302, headers })
}

export function withCallbackRecovery(inner: Handle): Handle {
  return async ({ event, resolve }) => {
    const response = await inner({ event, resolve })
    if (isCallback(event) && marked.has(event.request)) return restartSignIn(event)
    return response
  }
}
