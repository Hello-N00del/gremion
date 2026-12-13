// modules/vault/src/http/errors.ts
//
// The error a handler throws to answer with a status and a code: { success: false, error: <code> }.
// The route kit (api.ts) is the one place that turns it into a response.

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
    this.name = 'HttpError'
  }
}
