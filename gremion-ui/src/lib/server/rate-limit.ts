import { json } from '@sveltejs/kit'
import { m } from '$lib/i18n/paraglide/messages.js'
import type { ClientAddress } from '$lib/server/client-ip'
import { currentTenantId } from '$lib/server/tenant/context'

/**
 * Simple in-memory rate limiter. Not shared across processes — sufficient
 * for single-instance deployments. Keyed by arbitrary string (typically user id).
 */
const buckets = new Map<string, { count: number; resetAt: number }>()

const ONE_HOUR_MS = 60 * 60 * 1000
const ONE_MINUTE_MS = 60 * 1000

// #262 D3: the Map only overwrote a bucket when the SAME key returned after
// expiry, so a key that never recurs (e.g. a one-shot scanner IP on the public
// unsubscribe endpoint) leaked its entry forever — monotonic memory growth. We
// now run an occasional full sweep that deletes every bucket whose window has
// already elapsed. The sweep is amortised: it runs at most once per
// SWEEP_INTERVAL_MS of wall-clock progression (driven by the same `now` the
// limiter already receives), so the hot path stays O(1) and the limit-check
// semantics are untouched — only entries that can no longer deny a request are
// removed.
const SWEEP_INTERVAL_MS = 5 * 60 * 1000
let lastSweepAt = 0

function sweepExpired(now: number): void {
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return
  lastSweepAt = now
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key)
  }
}

/**
 * Per-tier limits — see wiki page Rate-limits <https://github.com/Hello-N00del/gremion/wiki/Rate-limits> for the policy table.
 *
 * Exposed as named constants so tests and handlers stay in lockstep when a
 * limit is tuned: there is exactly one source of truth.
 *
 * gremion#22 finding 3: the finance-mutation tier (and its
 * `requireFinanceRateLimit` helper + the `financeRateLimitGuard` hook that
 * called it) were removed here. Finance is a leaf microservice, not part of
 * this governance kernel — the kernel ships no `/api/finance/**` route for
 * the guard to protect, so the tier was carve residue, not an active gate.
 * A finance vertical re-attaching that surface should add its own rate limit
 * at the leaf (or a new tier here, scoped to whatever route it actually owns).
 */
export const RATE_LIMITS = {
  /** `/api/setup/{config,admins}` — IP-keyed, 5/hour. */
  setup: { limit: 5, windowMs: ONE_HOUR_MS },
  /**
   * The setup budget for callers with NO resolvable address — ONE shared,
   * separately-bounded bucket (T04 round 3).
   *
   * Round 2 refused these outright. That is fail-closed and it also refused a
   * documented deploy step: gremion-ui runs with `ADDRESS_HEADER=x-forwarded-for`,
   * so a host-local `wget http://127.0.0.1:3000/api/setup/seed` — the netcup
   * runbook's own Step-37 invocation, and the shape of the container's
   * healthcheck — makes adapter-node throw and the address is null. The
   * operator saw "Rate limit exceeded" on the first attempt of a fresh deploy.
   *
   * The ORIGINAL defect is still fixed. What was wrong with `'unknown'` was
   * that it was used as if it were an address, so un-addressable callers spent
   * the SAME 5/hour a real client's key gets. This bucket is keyed on a name no
   * address can produce, so it can only ever spend itself.
   */
  setupNoAddress: { limit: 5, windowMs: ONE_HOUR_MS },
  /** `/api/newsletter/unsubscribe` — IP-keyed, 10/hour. */
  unsubscribe: { limit: 10, windowMs: ONE_HOUR_MS },
  /** The unsubscribe twin of `setupNoAddress`. */
  unsubscribeNoAddress: { limit: 10, windowMs: ONE_HOUR_MS },
  /** `/api/newsletter/[id]/send-now` — user-id-keyed, 3/hour. */
  newsletterSendNow: { limit: 3, windowMs: ONE_HOUR_MS },
  /** `/api/search` (the command palette) — user-id-keyed, 60/minute. */
  search: { limit: 60, windowMs: ONE_MINUTE_MS },
  /** `/api/members/invite` (invite, resend, revoke) — user-id-keyed, 60/hour. */
  invite: { limit: 60, windowMs: ONE_HOUR_MS },
} as const

/**
 * Check whether `key` is under `limit` requests in the rolling `windowMs`
 * window, and atomically increment the counter. Returns true when the call
 * is allowed, false when the limit is exhausted.
 *
 * `now` defaults to the wall clock but can be injected so callers (notably
 * tests) can drive window expiry with explicit timestamps instead of sleeping.
 */
export function checkAndIncrement(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): boolean {
  sweepExpired(now)
  const bucket = buckets.get(key)
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs })
    return true
  }
  if (bucket.count >= limit) return false
  bucket.count += 1
  return true
}

/**
 * Build a uniform 429 response for handlers that hit a rate-limit ceiling.
 *
 * Matches the JSON envelope used by existing handlers (`{ success: false, error }`)
 * so consumers see a consistent shape. `Retry-After` is a conservative fixed
 * hint — we deliberately do not leak the bucket reset time per-key.
 */
function tooManyRequests(retryAfterSec = 60, message = 'Rate limit exceeded'): Response {
  return json(
    { success: false, error: message },
    {
      status: 429,
      headers: { 'Retry-After': String(retryAfterSec) },
    },
  )
}

/**
 * Setup config/admins gate — keyed on the requesting IP.
 *
 * Setup endpoints are only reachable with a fresh setup token, but the token
 * itself is bearer-style and brute-forceable. The IP-keyed limiter caps the
 * blast radius. Call BEFORE token validation so wrong-token attempts still
 * count.
 *
 * `message` is the text of the refusal, for a route that shows it to a person; without one it is the
 * general English text.
 */
export function requireSetupRateLimit(client: ClientAddress, message?: string): Response | null {
  // T04 round 3 — a DEDICATED bounded bucket, not an unconditional refusal.
  //
  // Round 2's `if (ip === null) return tooManyRequests()` was fail-closed and
  // undiagnosable, and it refused the runbook's own seed step (see
  // RATE_LIMITS.setupNoAddress). The key below cannot collide with any address,
  // so an un-addressable caller still cannot spend a real client's allowance —
  // which is the property the round-2 change existed to establish.
  if (client.ip === null) {
    console.warn(
      `[rate-limit] setup request with no resolvable client address (reason=${client.reason}); ` +
        'using the shared no-address bucket. If this is a host-local call, send ' +
        'X-Forwarded-For so it gets its own budget.',
    )
    const { limit, windowMs } = RATE_LIMITS.setupNoAddress
    return checkAndIncrement(`${currentTenantId()}|setup:no-client-address`, limit, windowMs)
      ? null
      : tooManyRequests(60, message)
  }
  const { limit, windowMs } = RATE_LIMITS.setup
  if (!checkAndIncrement(`${currentTenantId()}|setup:${client.ip}`, limit, windowMs)) {
    return tooManyRequests(60, message)
  }
  return null
}

/**
 * Public unsubscribe gate — keyed on the requesting IP.
 *
 * The endpoint is unauthenticated by design (one-click email links), so the
 * IP is the only stable identity available. Call BEFORE the token lookup
 * so failed token attempts still count.
 */
// PUBLIC pre-auth path: tenantResolveHandle (sequence element 0) MUST run before
// any rate-limit guard so currentTenantId() is set even here (spec §7.2).
export function requireUnsubscribeRateLimit(client: ClientAddress): Response | null {
  // Same shape as requireSetupRateLimit, and deliberately identical to it: the
  // two endpoints share one threat model and must not drift into different
  // answers for the same question.
  if (client.ip === null) {
    console.warn(
      `[rate-limit] unsubscribe request with no resolvable client address (reason=${client.reason}); ` +
        'using the shared no-address bucket.',
    )
    const { limit, windowMs } = RATE_LIMITS.unsubscribeNoAddress
    return checkAndIncrement(`${currentTenantId()}|unsubscribe:no-client-address`, limit, windowMs)
      ? null
      : tooManyRequests()
  }
  const { limit, windowMs } = RATE_LIMITS.unsubscribe
  if (!checkAndIncrement(`${currentTenantId()}|unsubscribe:${client.ip}`, limit, windowMs)) {
    return tooManyRequests()
  }
  return null
}

/**
 * Newsletter send-now gate — keyed on the authenticated user's id.
 *
 * Even with admin role, runaway send-now triggers can flood subscribers; the
 * 3/hour ceiling forces a deliberate sending rhythm. Call AFTER the role
 * gate so the bucket only tracks real admins.
 */
export function requireNewsletterSendNowRateLimit(userId: string): Response | null {
  const { limit, windowMs } = RATE_LIMITS.newsletterSendNow
  if (!checkAndIncrement(`${currentTenantId()}|newsletter:send:${userId}`, limit, windowMs)) {
    // The newsletter page shows this text as it is.
    return tooManyRequests(60, m['content.tooManyAttemptsPlease']())
  }
  return null
}

/** What the palette search answers when a person has used up their searches for the minute. */
export const searchRateLimitMessage = (): string => m['api.searchRateLimited']()

/**
 * Command-palette search gate — keyed on the tenant and the authenticated user's id.
 *
 * Each search reads every minutes body and asks the directory for pages of people, so one person's
 * budget is 60 a minute. The palette sends a request after each short pause in typing (and cancels the one
 * before), so steady searching spends the budget faster than reading alone; tune the number or the palette's
 * pause together. Call AFTER the sign-in check so the bucket only tracks signed-in people. The tenant id is
 * passed in (the endpoint has it in `locals.tenant`) rather than read from the async context.
 */
export function requireSearchRateLimit(tenantId: string, userId: string): Response | null {
  const { limit, windowMs } = RATE_LIMITS.search
  if (!checkAndIncrement(`${tenantId}|search:${userId}`, limit, windowMs)) {
    return tooManyRequests(60, searchRateLimitMessage())
  }
  return null
}

/**
 * Invitation gate — keyed on the tenant and the authenticated user's id; one budget for invite, resend and revoke. An invitation
 * makes an account and sends a mail, so a script or a stuck page is stopped; a term's turnover of a whole committee fits.
 * Call AFTER the sign-in check so the bucket only tracks signed-in people.
 */
export function requireInviteRateLimit(userId: string): Response | null {
  const { limit, windowMs } = RATE_LIMITS.invite
  if (!checkAndIncrement(`${currentTenantId()}|invite:${userId}`, limit, windowMs)) {
    return tooManyRequests(60, m['api.invite.rate_limited']())
  }
  return null
}

/** Test-only helper to clear all buckets. */
export function __resetRateLimits(): void {
  buckets.clear()
  lastSweepAt = 0
}
