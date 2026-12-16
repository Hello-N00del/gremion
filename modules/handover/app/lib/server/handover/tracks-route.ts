// modules/handover/app/lib/server/handover/tracks-route.ts
//
// What every track route shares (routes/api/handover/tracks/**): the gate on the person, reading a JSON body,
// and turning a refusal into a JSON answer { error: <code>, ...details } with the right status.
//
//   not signed in / not a member      403 forbidden, the handler never runs
//   TracksServiceError                its status, code and details (403, 404, 422)
//   HandoverServiceError (the leaf)   a refusal about the person's request (404, 409, 413, 422, or 503 with a
//                                     code) is passed on as it is: the status, the code and the extra fields
//                                     (looks_like_secret keeps its reason). Anything else is OUR fault, not the
//                                     person's, and is a logged 502 handover_unavailable: a 403 or 401 (the
//                                     internal secret is wrong or missing), a 400 (the guard or the scope headers
//                                     were refused), a 5xx, an answer without envelope
//   the leaf is not reached           503 handover_unavailable (timeout, refused connection)
//   EventsServiceError                the event routes' own refusals: its status, code and details (401 STEP_UP_REQUIRED
//                                     with requiredLoa, 403, 404 not_found, 422, 502 audit_pending)
// Every other error is a bug and is not swallowed. The module gate (config.modules.handover) is applied before
// a route runs, by the page-access hook.
import { json } from '@sveltejs/kit'
import { Role } from '$lib/auth'
import type { SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights'
import { EventsServiceError } from './backend/events-client'
import { HandoverServiceError } from './backend/http'
import { TracksServiceError, type TracksUser } from './tracks-service'

const UNAVAILABLE = 'handover_unavailable'
// The leaf's 4xx that are about what the person asked. The others (400, 401, 403: the guard or the scope of OUR
// call was refused) are faults of the install and must not be told to the person as their own refusal.
const PASSED_ON: ReadonlySet<number> = new Set([404, 409, 413, 422])

const reply = (status: number, error: string, details: Readonly<Record<string, unknown>> = {}): Response => json({ ...details, error }, { status })

/** The error of a call that did not reach the leaf at all (timeout, refused or reset connection). */
function isUnreachable(err: unknown): boolean {
  // undici: TypeError('fetch failed', { cause }), or 'terminated' when the connection drops while the answer is read; any other TypeError is a bug of ours and is not hidden as an outage
  if (err instanceof TypeError && (err.message.startsWith('fetch failed') || err.message === 'terminated')) return true
  const name = (err as { name?: unknown } | null)?.name
  return name === 'AbortError' || name === 'TimeoutError'
}

/** The answer for an error a track route or a screen load turns into a refusal, or null when it is a bug of ours. */
export function failure(err: unknown): Response | null {
  if (err instanceof TracksServiceError) return reply(err.status, err.code, err.details)
  // the event routes' own refusals (events-client.ts): 401 STEP_UP_REQUIRED with the level, 403, 404 not_found, 422, 502 audit_pending
  if (err instanceof EventsServiceError) return reply(err.status, err.code, err.details)
  if (err instanceof HandoverServiceError) {
    const refusal = err.code !== undefined && (PASSED_ON.has(err.status) || err.status === 503)
    if (refusal) return reply(err.status, err.code!, err.details)
    console.warn(`[handover] the leaf answered ${err.status}${err.code ? ` ${err.code}` : ''}`)
    return reply(502, UNAVAILABLE)
  }
  if (isUnreachable(err)) {
    console.warn('[handover] the leaf could not be reached')
    return reply(503, UNAVAILABLE)
  }
  return null
}

/**
 * Runs a track route for the signed-in member in `locals`. `run` gets the person (id and realm roles, nothing
 * else of the session) and returns the response; a refusal it throws is answered here.
 */
export async function tracksRoute(locals: App.Locals, run: (user: TracksUser) => Promise<Response>): Promise<Response> {
  return guarded(locals, (user) => run({ id: user.id, roles: user.roles }))
}

/** What the signing route needs of the session: the person and the step-up facts (no name, no mail, no tokens). */
export interface SigningSession {
  id: string
  roles: readonly string[]
  /** Level of assurance of the login. */
  loa: number
  /** auth_time, epoch seconds. */
  authTime: number
}

/** `tracksRoute` for the one route that needs the step-up facts of the session (signing). */
export async function signingRoute(locals: App.Locals, run: (session: SigningSession) => Promise<Response>): Promise<Response> {
  return guarded(locals, (user) => run({ id: user.id, roles: user.roles, loa: user.loa, authTime: user.authTime }))
}

async function guarded(locals: App.Locals, run: (user: SessionUser) => Promise<Response>): Promise<Response> {
  const session = await locals.auth()
  const user = session?.user as SessionUser
  const allowed =
    !!user &&
    (await checkRight({ locals }, user, {
      right: 'handover.use',
      scope: 'customer',
      legacy: Role.Member,
      site: 'modules/handover/app/lib/server/handover/tracks-route.ts#fn:guarded:1',
      module: 'handover',
    }))
  if (!allowed) return reply(403, 'forbidden')
  try {
    return await run(user)
  } catch (err) {
    const answer = failure(err)
    if (answer) return answer
    throw err
  }
}

/** The JSON body of a request, or undefined when there is none or it is no JSON (the service answers that 422). */
export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json()
  } catch {
    return undefined
  }
}
