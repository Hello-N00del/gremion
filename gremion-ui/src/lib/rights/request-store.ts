// The per-request store of the rights core (user management, U5): hooks.server.ts opens it around every request with
// `runWithRequestStore`, so the facts of a person are loaded once per request and the Bearer client (U10a) can read the
// caller's access token without it travelling through `(tx, data)` signatures.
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
}

const als = new AsyncLocalStorage<RequestStore>()

/** Runs `fn` with a fresh store. `locals` is the request's locals: the token is read from it when asked for. */
export function runWithRequestStore<T>(locals: { accessToken?: string | null }, fn: () => T): T {
  const store: RequestStore = {
    memo: new Map(),
    get accessToken() {
      return locals.accessToken ?? null
    },
  }
  return als.run(store, fn)
}

/** The store of the current request, or undefined outside one (a worker, a job, a script). */
export function getRequestStore(): RequestStore | undefined {
  return als.getStore()
}
