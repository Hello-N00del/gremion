// The per-request store of the rights core (user management, U5): hooks.server.ts opens it around every request with
// `runWithRequestStore`, so the facts of a person are loaded once per request and the Bearer client (U10a) can read the
// caller's access token without it travelling through `(tx, data)` signatures. It also gives the subject to record with
// a change, which the service clients and internalFetch pass on.
//
// NOT a cache across requests: the store lives and dies with one request, and nothing in this module is module-level state
// that outlives it. A grant or a term that ends changes the very next request's answer.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Facts } from './facts'

export interface RequestStore {
  /** person id (the session user id) -> the facts of that person, as the promise of the first load */
  readonly memo: Map<string, Promise<Facts>>
  /** The caller's access token; filled in by the auth guard, so it is read at the time of use, not when the store opens. */
  readonly accessToken: string | null
  /**
   * Who the request is for, to record with a change: the signed-in user's subject, or the one the auth guard took from
   * an internal call where nobody is signed in. Never a ground for a right. Null when no person is known.
   */
  readonly subject: string | null
}

/** The fields of the request's locals the store reads. */
export interface RequestLocals {
  accessToken?: string | null
  user?: { id?: string } | null
  forwardedSubject?: string | null
}

/** A lowercase uuid, the only form a person is recorded in (audit_log.user_id, migration 0061). */
const SUBJECT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const als = new AsyncLocalStorage<RequestStore>()

/** Runs `fn` with a fresh store. `locals` is the request's locals: the token is read from it when asked for. */
export function runWithRequestStore<T>(locals: RequestLocals, fn: () => T): T {
  const store: RequestStore = {
    memo: new Map(),
    get accessToken() {
      return locals.accessToken ?? null
    },
    get subject() {
      // A signed-in user is never replaced by a forwarded value, also not by one that reads better.
      const value = locals.user ? locals.user.id : locals.forwardedSubject
      return typeof value === 'string' && SUBJECT.test(value) ? value : null
    },
  }
  return als.run(store, fn)
}

/** The store of the current request, or undefined outside one (a worker, a job, a script). */
export function getRequestStore(): RequestStore | undefined {
  return als.getStore()
}

/** The header that carries the subject to a service of this deployment; empty when no person is known. */
export function actorHeaders(): Record<string, string> {
  const subject = getRequestStore()?.subject
  return subject ? { 'x-actor-sub': subject } : {}
}
