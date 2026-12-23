// The audit reader of the members section (user management, U17; design 7.8): the entries of the scopes a caller may see.
//
// By convention an entry's `new_value` starts with `<scope uuid>:` (the committee, or the administration body). `readAuditScoped` asks for exactly that, with
// the expression of the index of app migration 0069 (`left(new_value, 36)`), so the read does not scan the log:
//
//   WHERE left(new_value, 36) = ANY($1::text[])
//
// The scope ids are validated as uuids and lower-cased BEFORE the query (a malformed id is an error, never a pattern), the page size is bounded (at most
// 200) and the cursor is the entry id. An entry whose value does not start with a uuid can never match, so it is never shown to a committee admin.
//
// WHO SEES WHAT. A customer-wide reader (`idt.audit.read` at scope customer: a council admin, an IT admin) sees every committee and the administration body.
// A committee admin sees the committees in which a LIVE grant restricted to that committee carries `idt.audit.read` (an office or a committee admin
// grant), never what a plain membership gives and never the customer-level entries. User ids go out as the opaque handle of the members API; a value that
// holds an address is replaced (nothing written by this feature does, a foreign writer might).
import type { AuditRecord } from '$lib/server/audit-db'
import { getDb } from '$lib/server/db'
import { loadFacts } from '$lib/rights/load'
import { customerScopeId } from './audit'
import { rosterRead } from '$lib/server/roster/ids'
import { handlesOfSubjects, handleWarnings, noGaps, type HandleGaps } from './people'
import { authorise, isUuid, locateUnit, reachOf } from './scope'
import { deny, type Entered } from './flow'
import { failure, success } from './errors'

type Ev = Parameters<typeof authorise>[0]

export const MAX_AUDIT_LIMIT = 200
export const DEFAULT_AUDIT_LIMIT = 50

/** The entries of these scopes, newest first. `before` is an entry id (keyset). */
export async function readAuditScoped(scopeIds: readonly string[], opts: { limit: number; before?: number }): Promise<AuditRecord[]> {
  const ids = [...new Set(scopeIds.map((s) => (typeof s === 'string' ? s.toLowerCase() : s)))]
  for (const s of ids) if (!isUuid(s)) throw new RangeError('readAuditScoped: a scope id is not a uuid')
  if (ids.length === 0) return []
  if (!Number.isInteger(opts.limit) || opts.limit < 1) throw new RangeError('readAuditScoped: the limit is a positive integer')
  const limit = Math.min(opts.limit, MAX_AUDIT_LIMIT)
  if (opts.before !== undefined && (!Number.isInteger(opts.before) || opts.before < 1)) throw new RangeError('readAuditScoped: before is an entry id')
  const before = opts.before ?? null
  return getDb()<AuditRecord[]>`
    SELECT id, created_at AS "createdAt", user_id AS "userId", field, old_value AS "oldValue", new_value AS "newValue"
      FROM audit_log
     WHERE left(new_value, 36) = ANY(${ids}::text[]) AND (${before}::bigint IS NULL OR id < ${before}::bigint)
     ORDER BY id DESC LIMIT ${limit}`
}

export interface AuditOut {
  id: number
  at: string
  field: string
  /** the handle of the actor, or null */
  actor: string | null
  value: string
}

const parseLimit = (v: string | null): number => {
  const n = v === null ? DEFAULT_AUDIT_LIMIT : Number(v)
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_AUDIT_LIMIT) : DEFAULT_AUDIT_LIMIT
}

/**
 * The older writers (the legacy committee routes, the removal reconcile) name a person by the KEYCLOAK id in their entries. Such an id never goes out: every
 * uuid after the scope that is the Keycloak id of a person of the kernel model is replaced by that person's handle, or by `person` when no handle can be had.
 * (The kernel model decides which ids are persons; any other id is returned as it is.)
 */
async function subjectTokens(values: readonly string[], gaps: HandleGaps): Promise<Map<string, string>> {
  const tokens = [...new Set(values.flatMap((v) => v.split(':').slice(1).filter(isUuid).map((t) => t.toLowerCase())))]
  if (tokens.length === 0) return new Map()
  const known = (await rosterRead({}, async (tx) =>
    (await tx`SELECT idp_subject FROM idt.person WHERE idp_subject = ANY(${tokens}::text[])`) as unknown as { idp_subject: string }[],
  )).map((r) => r.idp_subject.toLowerCase())
  const handles = await handlesOfSubjects(known, gaps)
  return new Map(known.map((s) => [s, handles.get(s) ?? 'person']))
}

function maskSubjects(value: string, subjects: ReadonlyMap<string, string>): string {
  if (subjects.size === 0) return value
  const [scope, ...rest] = value.split(':')
  return [scope, ...rest.map((t) => subjects.get(t.toLowerCase()) ?? t)].join(':')
}

/** GET audit `?unitId=&limit=&before=`. */
export async function listAudit(site: string, e: Entered, event: Ev, q: { unitId: string | null; limit: string | null; before: string | null }): Promise<Response> {
  let scopeIds: string[]
  if (q.unitId !== null) {
    const u = await locateUnit(q.unitId)
    const denied = await authorise(event, e.user, 'idt.audit.read', u.scope, site)
    if (denied !== null || u.row === null) return deny(denied ?? { code: 'forbidden' })
    scopeIds = [u.row.appUnitId]
  } else {
    const facts = await loadFacts(e.user)
    const reach = reachOf(facts, 'idt.audit.read')
    if (!reach.customerWide && reach.units.length === 0) return deny({ code: 'forbidden' })
    scopeIds = reach.customerWide ? [...facts.unitBody.keys(), await customerScopeId()] : reach.units
  }
  const before = q.before === null ? undefined : Number(q.before)
  if (before !== undefined && (!Number.isInteger(before) || before < 1)) return failure('bad_request', 400)
  const rows = await readAuditScoped(scopeIds, { limit: parseLimit(q.limit), ...(before !== undefined ? { before } : {}) })
  const gaps = noGaps()
  const handles = await handlesOfSubjects(rows.map((r) => r.userId), gaps)
  const subjects = await subjectTokens(rows.map((r) => r.newValue), gaps)
  const out: AuditOut[] = rows.map((r) => ({
    id: Number(r.id),
    at: new Date(r.createdAt).toISOString(),
    field: r.field,
    actor: handles.get(r.userId) ?? null,
    value: r.newValue.includes('@') ? `${r.newValue.slice(0, 36)}:redacted` : maskSubjects(r.newValue, subjects),
  }))
  return success(out, handleWarnings(gaps))
}
