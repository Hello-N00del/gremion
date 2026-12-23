// What the cutover may LOG and STORE about a failure (user management, U7). A database or Keycloak message can carry a name or an address (the
// DETAIL of a constraint violation, the body of a Keycloak answer), so the message text is never used: only fields whose shape is a code are taken
// over, each one checked against that shape. The cause is followed, because the wrappers of the roster (ProjectionError, KernelRosterUnavailableError)
// carry the database or Keycloak error there.

export interface FailureDiagnostics {
  /** the error class */
  name: string
  /** a code of our own (`catalogue_not_synced`, `keycloak_failed`) or of the connection (`econnrefused`) */
  code?: string
  /** the SQLSTATE of a database error */
  sqlstate?: string
  /** the constraint a database error names */
  constraint?: string
  /** the HTTP status Keycloak answered */
  httpStatus?: number
}

const CAUSES_MAX = 4

export function diagnose(err: unknown): FailureDiagnostics {
  const out: FailureDiagnostics = { name: err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(err.name) ? err.name : 'Error' }
  let at: unknown = err
  for (let depth = 0; depth < CAUSES_MAX && typeof at === 'object' && at !== null; depth++) {
    const e = at as { name?: unknown; code?: unknown; constraint_name?: unknown; status?: unknown; cause?: unknown }
    if (typeof e.code === 'string') {
      if (e.name === 'PostgresError' && /^[0-9A-Z]{5}$/.test(e.code)) out.sqlstate ??= e.code
      else if (/^[A-Za-z][A-Za-z0-9_]{2,40}$/.test(e.code)) out.code ??= e.code.toLowerCase()
    }
    if (typeof e.constraint_name === 'string' && /^[a-z0-9_]{1,63}$/.test(e.constraint_name)) out.constraint ??= e.constraint_name
    if (typeof e.status === 'number' && Number.isInteger(e.status) && e.status >= 100 && e.status <= 599) out.httpStatus ??= e.status
    at = e.cause
  }
  return out
}

/** The diagnostics as one word for an audit entry: `db_23505`, `keycloak_503`, a code of our own, else `error`. */
export function failureToken(d: FailureDiagnostics): string {
  if (d.sqlstate) return `db_${d.sqlstate.toLowerCase()}`
  if (d.httpStatus) return `keycloak_${d.httpStatus}`
  return d.code ?? 'error'
}

/** One log line: what was being done and the diagnostics, never the message. */
export function logFailure(what: string, err: unknown): FailureDiagnostics {
  const d = diagnose(err)
  console.error(`[roster-cutover] ${what}:`, JSON.stringify(d))
  return d
}
