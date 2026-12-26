// services/newsletter/src/http/guard.ts
// Internal-only request guard for the newsletter leaf. Every route EXCEPT the
// health probe requires:
//   1. a correct `x-internal-auth` shared secret (constant-time compare via
//      timingSafeEqual — mirrors gremion-ui/src/routes/api/internal/push/+server.ts;
//      env var INTERNAL_NEWSLETTER_SECRET) → else 403, and
//   2. `x-tenant-id` (a canonical lowercase UUID) + a grammar-valid `x-tenant-slug` (the store's canonical
//      slug rule, copied exactly from ../tenant-store.ts; keep the two in sync) → else 400.
// Order matters: the secret is checked FIRST so an unauthenticated caller never
// learns anything about the tenant-header validation (no 400-vs-403 oracle).
import { timingSafeEqual } from 'node:crypto'

/**
 * The store's canonical slug rule (SLUG_PATTERN in ../tenant-store.ts, copied
 * exactly): 1-30 lowercase alphanumerics and hyphens, never a leading or trailing
 * hyphen. The guard refuses anything the store would refuse, so a non-canonical
 * slug gets a 400 here before any store call.
 */
export const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,28}[a-z0-9])?$/

/**
 * A canonical lowercase RFC 9562 uuid (version 1-8, variant 10xx). StuRaOS
 * tenant ids are gen_random_uuid() v4 and the kernel's are v7; Postgres renders a
 * uuid in exactly this form. The id keys the tenant's pool and is bound to the
 * slug by the store's catalog, so anything else is refused here, before any store
 * access (same pattern as the board leaf's guard).
 */
export const TENANT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** A person's id as the app records it (audit_log.user_id): a lowercase uuid. */
const ACTOR_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export interface TenantHeaders {
  id: string
  slug: string
}

export type GuardResult =
  | { ok: true; tenant: TenantHeaders; actor: string | null }
  | { ok: false; status: 400 | 403; message: string }

export interface GuardInput {
  path: string
  headers: Record<string, string | undefined>
  secret: string | undefined
}

/** /healthz and its subpaths skip the tenant-header guard (a liveness probe has no
 *  tenant context); server.ts asks for the internal secret on /healthz/tenants. Exact `/healthz` or a `/healthz/<sub>` segment only —
 *  `/healthzzz` is NOT exempt. */
export function isHealthzPath(path: string): boolean {
  return path === '/healthz' || path.startsWith('/healthz/')
}

/** Constant-time secret compare. Returns false on any length/format mismatch
 *  without leaking length via early return (pads to equal length first). */
function secretMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  const len = Math.max(a.length, b.length)
  const pa = Buffer.alloc(len)
  const pb = Buffer.alloc(len)
  a.copy(pa)
  b.copy(pb)
  return timingSafeEqual(pa, pb) && a.length === b.length
}

/** True iff the request carries the internal shared secret (fail-closed when the
 *  server has none configured). /healthz/tenants uses this: the plain /healthz probe
 *  stays open, the per-tenant probe needs the same secret as every other route. */
export function hasInternalSecret(headers: Record<string, string | undefined>, secret: string | undefined): boolean {
  const provided = headers['x-internal-auth']
  return !!secret && !!provided && secretMatches(provided, secret)
}

export function checkGuard(input: GuardInput): GuardResult {
  const { headers, secret } = input

  // 1. Shared secret (fail-closed if the server has none configured).
  const provided = headers['x-internal-auth']
  if (!secret || !provided || !secretMatches(provided, secret)) {
    return { ok: false, status: 403, message: 'forbidden' }
  }

  // 2. Tenant identity headers.
  const id = headers['x-tenant-id']
  if (!id) return { ok: false, status: 400, message: 'missing x-tenant-id header' }
  if (!TENANT_ID_PATTERN.test(id)) {
    return { ok: false, status: 400, message: 'x-tenant-id must be a canonical lowercase UUID' }
  }
  const slug = headers['x-tenant-slug']
  if (!slug) return { ok: false, status: 400, message: 'missing x-tenant-slug header' }
  if (!SLUG_PATTERN.test(slug)) {
    return { ok: false, status: 400, message: 'x-tenant-slug must be 1-30 lowercase alphanumerics or hyphens, not starting or ending with a hyphen' }
  }

  // Tenancy D1 HARDENING-3: there is deliberately no host header to validate
  // here. `x-tenant-host` was the kernel telling this leaf a tenant's registered
  // hostname so its own callbacks could carry one back; the kernel now selects a
  // callback's tenant from `x-tenant-id` under the same shared secret checked
  // above, so the leaf holds no hostname and reads none. The two identity
  // headers are the whole tenant contract.
  // x-actor-sub: whom the app says the request is for, to record with a change. It grants nothing, and a missing or
  // unreadable value means nobody is known, never a refusal. A person's id: it goes into no log line and no answer.
  // Nothing in this service reads `actor` yet: what it queues for the audit log is about a send, and that takes its
  // actor from the send itself (dispatch.ts). The guard reads the header as the calendar and content guards do.
  const sub = headers['x-actor-sub']
  const actor = sub && ACTOR_PATTERN.test(sub) ? sub : null

  return { ok: true, tenant: { id, slug }, actor }
}
