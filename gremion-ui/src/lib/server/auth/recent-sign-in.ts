// The check a handler runs before it deletes something on the strength of a managing right: the person has signed in again just now (or holds a
// fresh second factor). Call it after the right check and before any write; delete-confirm.guard.test.ts looks for the call.
import { json } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { evaluateRecentSignIn } from '$lib/auth/step-up'
import { m } from '$lib/i18n/paraglide/messages.js'

// Must not exceed the kernel's STEPUP_MAX_AGE_SECONDS (300, services/kernel-api/src/authz/stepup.ts): a larger value is read as 300.
const MAX_FRESHNESS_SECONDS = 300
/** The app refuses a little before the kernel would, so that the window does not run out between this check and the kernel's. */
const MARGIN_SECONDS = 30
/** The margin never takes the window below this. */
const MIN_FRESHNESS_SECONDS = 30

function freshnessSeconds(): number {
  const n = Number(env.STEPUP_FRESHNESS_SECONDS ?? MAX_FRESHNESS_SECONDS)
  const configured = Number.isFinite(n) && n > 0 ? Math.min(n, MAX_FRESHNESS_SECONDS) : MAX_FRESHNESS_SECONDS
  return Math.max(configured - MARGIN_SECONDS, MIN_FRESHNESS_SECONDS)
}

/** `null` to go on, otherwise the answer to return. */
export function requireRecentSignIn(locals: App.Locals, now: () => number = Date.now): Response | null {
  const user = locals.user
  if (!user) return json({ success: false, error: 'Unauthenticated' }, { status: 401 })
  const decision = evaluateRecentSignIn(user, { nowMs: now(), freshnessSeconds: freshnessSeconds() })
  if (decision.ok) return null
  return json({ code: 'SIGN_IN_AGAIN', message: m['auth.signInAgainMessage']() }, { status: 403 })
}
