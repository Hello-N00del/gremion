// The skeleton every rights route follows (user management, U17), in the order of the plan:
//
//   1. signed in                      no person: 403 (as the neighbours answer)
//   2. roster.source, read FRESH      `app`: 409 roster_not_cut_over (a customer fact, before any rights question); unreadable: 503
//   3. the id of the request -> its committee, then the right for THAT committee (scope.ts), no old gate
//   4. validation                     400 bad_request; nothing is audited for a request that was not well formed
//   5. the kernel, through the fence  `rosterWrite`: the shared roster lock, `roster.source` read again under it, no retry, outcomeUnknown passed on
//   6. what follows the write, OUTSIDE any transaction (realm roles), then the audit entry; a failure there is a warning, never "failed"
//
// A refusal (a denied right, or a refusal of the kernel) is audited ONCE as `<field>.refused` with its code. A step-up is not a refusal: nothing was
// decided, the page asks for the fresh login and repeats, so no entry is written for it and nothing is left behind.
import { parseJsonBody } from '$lib/server/parse-json-body'
import { getDb } from '$lib/server/db'
import type { SqlRunner } from '$lib/server/db/tx'
import { getRolloutFresh } from '$lib/server/rollout'
import { rosterWrite, RosterPortError } from '$lib/server/roster/write-fence'
import { kernelRightsWrites, type KernelRightsWrites } from '$lib/server/roster/kernel-rights-writes'
import type { KernelWrites } from '$lib/server/roster/kernel-writes'
import type { RightCheckUser } from '$lib/rights/check'
import { audit, ScopeUnreadableError } from './audit'
import { failedWrite, failure, type Warning } from './errors'
import type { Denied } from './scope'

export interface Entered {
  user: RightCheckUser & { loa: number; authTime: number }
  /** the Keycloak subject of the signed-in person: the actor of every audit entry */
  actor: string
}

/** Steps 1 and 2. A Response is the answer; otherwise the caller goes on. */
export async function enter(event: { locals: { user?: unknown } }): Promise<Entered | Response> {
  const user = event.locals.user as (RightCheckUser & { loa?: number; authTime?: number }) | null | undefined
  if (!user || typeof user.id !== 'string' || user.id === '') return failure('forbidden', 403)
  let source: 'app' | 'kernel'
  try {
    source = await getRolloutFresh('roster.source', getDb() as unknown as SqlRunner)
  } catch {
    console.error('[members-admin] roster.source could not be read (code roster_unreadable)')
    return failure('roster_unreadable', 503)
  }
  if (source === 'app') return failure('roster_not_cut_over', 409)
  return { user: { ...user, loa: user.loa ?? 0, authTime: user.authTime ?? 0 }, actor: user.id }
}

/** The JSON object of the request, or a 400. */
export async function objectBody(request: Request): Promise<Record<string, unknown> | Response> {
  const body = await parseJsonBody(request)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return failure('bad_request', 400)
  return body as Record<string, unknown>
}

/** Runs a flow of a rights route. A scope that cannot be read is answered 503: nothing was written, the request can be repeated. */
export async function answering(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof ScopeUnreadableError) return failure('roster_unreadable', 503, { retryable: true })
    throw err
  }
}

/** A denied READ: the 403, no audit entry (a read is not one of the guarded acts). */
export function deny(denied: { code: string; scopeId?: string }): Response {
  return failure(denied.code, 403)
}

/**
 * A denied right: audited once as `<field>.refused`, answered 403. A request that is not well formed (`wellFormed` false) is answered the same 403 and NOT
 * audited: the entry is for the guarded act of a request that could have been carried out.
 */
export async function refuse(e: Entered, field: string, denied: Denied | { code: string; scopeId: string }, parts: readonly string[] = [], wellFormed = true): Promise<Response> {
  if (!wellFormed) return failure(denied.code, 403)
  await audit({ actor: e.actor, field: `${field}.refused`, scopeId: denied.scopeId, parts, result: denied.code })
  return failure(denied.code, 403)
}

/** A refusal the app decides itself, for a well formed request of a caller who holds the right: audited once as `<field>.refused`, as a refusal of the kernel is. */
export async function appRefusal(e: Entered, field: string, code: string, status: number, scopeId: string, parts: readonly string[] = []): Promise<Response> {
  await audit({ actor: e.actor, field: `${field}.refused`, scopeId, parts, result: code })
  return failure(code, status)
}

export interface CommitArgs<T> {
  actor: string
  field: string
  /** the scope of the entry: a committee (app id) or the administration body */
  scopeId: string
  /** ids that name the act in a refusal entry */
  refusedParts: readonly string[]
  /** the kernel calls, behind the fence. `kw` is the roster client, `rights()` the rights client of the same request. */
  write: (kw: KernelWrites, rights: () => KernelRightsWrites) => Promise<T>
  /** the write is made by a roster PORT function that has its own fence (the office of the legacy route): it replaces `write`, nothing else changes */
  via?: () => Promise<T>
  /** after the write, outside the fence: the realm roles. Returns the result code for the entry (default `ok`) and the warnings. */
  after?: (value: T) => Promise<{ result?: string; warnings?: Warning[] }>
  /** when the outcome of the write is unknown (it may have been made): a follow-up that is safe to run either way, the projection of the realm roles */
  onUnknown?: () => Promise<unknown>
  /** the ids the entry names, after the write */
  parts: (value: T) => readonly string[]
  /** several entries instead of one (a bulk act: one per thing changed); each names its own scope and, when it differs from the act's, its own field */
  entries?: (value: T) => readonly { field?: string; scopeId: string; parts: readonly string[] }[]
}

export type Committed<T> = { ok: true; value: T; warnings: Warning[] } | { ok: false; response: Response; /** the code of the failure (`STEP_UP_REQUIRED` included) */ code: string }

/**
 * Step 5 and 6. A thrown error that is none of the known failures of a roster write is rethrown (a 500 with an error id): it never turns into a success.
 * The audit entry of a success is written after `after`, so one entry carries the result of the whole act.
 */
export async function commit<T>(a: CommitArgs<T>): Promise<Committed<T>> {
  let value: T
  try {
    value = a.via
      ? await a.via()
      : await rosterWrite<T, undefined>(undefined, {
          app: async () => {
            throw new RosterPortError('roster_not_cut_over')
          },
          kernel: async (kw) => a.write(kw, () => kernelRightsWrites()),
        })
  } catch (err) {
    const failed = failedWrite(err)
    if (failed === null) throw err
    if (failed.outcomeUnknown && a.onUnknown) await a.onUnknown().catch(() => console.error(`[members-admin] a follow-up of ${a.field} failed (code after_write_failed)`))
    if (!failed.stepUp) {
      // an unknown outcome stands as the act itself: the kernel may have done it
      await audit({ actor: a.actor, field: failed.outcomeUnknown ? a.field : `${a.field}.refused`, scopeId: a.scopeId, parts: a.refusedParts, result: failed.code })
    }
    return { ok: false, response: failed.response, code: failed.code }
  }
  const warnings: Warning[] = []
  let result = 'ok'
  if (a.after) {
    try {
      const r = await a.after(value)
      if (r.result) result = r.result
      warnings.push(...(r.warnings ?? []))
    } catch {
      console.error(`[members-admin] a follow-up of ${a.field} failed (code after_write_failed); the write stands`)
      result = 'after_write_failed'
      warnings.push({ code: 'after_write_failed' })
    }
  }
  const entries: ReturnType<NonNullable<CommitArgs<T>['entries']>> = a.entries ? a.entries(value) : [{ scopeId: a.scopeId, parts: a.parts(value) }]
  let allWritten = true
  for (const en of entries) if (!(await audit({ actor: a.actor, field: en.field ?? a.field, scopeId: en.scopeId, parts: en.parts, result }))) allWritten = false
  if (!allWritten) warnings.push({ code: 'audit_failed' })
  return { ok: true, value, warnings }
}

/** The text of a code, for a page that shows a warning. */
