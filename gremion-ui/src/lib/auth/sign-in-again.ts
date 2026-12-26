// Browser side of requireRecentSignIn: an answer SIGN_IN_AGAIN sends the person to /auth/confirm, which signs them in again and brings them back to the
// page they were on. The deletion is not repeated by itself: they delete once more.
import { writable } from 'svelte/store'

export async function needsSignInAgain(res: Response): Promise<boolean> {
  // a request that went through ends the way back: a later demand is a new one
  if (res.ok) signInAgainDone()
  if (res.status !== 403) return false
  try {
    // a clone, so the caller can still read the body
    const body = (await res.clone().json()) as { code?: unknown } | null
    return body?.code === 'SIGN_IN_AGAIN'
  } catch {
    return false
  }
}

const MARK = 'gremion.sign-in-again'
/**
 * How long after leaving, a second demand on the same page is read as "the trip did not do its work". It lies inside the default window in which a
 * sign-in counts (270 s in the app). STEPUP_FRESHNESS_SECONDS can make the window shorter, and the browser does not know it: a sign-in can then run
 * out within this time, and the page shows the notice, whose button leaves all the same.
 */
const JUST_BACK_MS = 4 * 60_000

/** True while the page says to sign in again instead of leaving; lib/components/SignInAgainNotice.svelte shows it. */
export const signInAgainNotice = writable(false)

/** What the page wanted kept when the notice was shown instead of leaving. */
let keptForTheButton: (() => void) | undefined

const thisPage = (): string => location.pathname + location.search

/** Forgets the trip: for a guarded request that went through, and for signing out. */
export function signInAgainDone(): void {
  keptForTheButton = undefined
  try {
    sessionStorage.removeItem(MARK)
  } catch {
    // no tab storage: nothing was kept
  }
}

/** Is the person just back from the trip that started on this page? The mark is used once: the demand after that leaves again. */
function justBack(page: string): boolean {
  try {
    const raw = sessionStorage.getItem(MARK)
    sessionStorage.removeItem(MARK)
    if (raw === null) return false
    const mark = JSON.parse(raw) as { at?: unknown; page?: unknown }
    const age = Date.now() - Number(mark.at)
    return mark.page === page && age >= 0 && age <= JUST_BACK_MS
  } catch {
    return false
  }
}

function leave(beforeLeaving?: () => void): void {
  try {
    sessionStorage.setItem(MARK, JSON.stringify({ at: Date.now(), page: thisPage() }))
  } catch {
    // no tab storage: the person is sent on each time
  }
  signInAgainNotice.set(false)
  keptForTheButton = undefined
  beforeLeaving?.()
  location.assign(`/auth/confirm?returnTo=${encodeURIComponent(thisPage())}`)
}

/**
 * Leaves for /auth/confirm and returns true. Just back from there on this page, it stays, shows the message and returns false: the person decides
 * whether to go once more. `beforeLeaving` keeps what the page needs on the way back.
 */
export function goToSignInAgain(beforeLeaving?: () => void): boolean {
  if (justBack(thisPage())) {
    keptForTheButton = beforeLeaving
    signInAgainNotice.set(true)
    return false
  }
  leave(beforeLeaving)
  return true
}

/** The notice's button: the person asks to sign in again, so this leaves even when they are just back. */
export function signInAgainNow(): void {
  leave(keptForTheButton)
}

/** `fetch` with DELETE. `null` means the answer asked to sign in again and was dealt with here (the trip, or the notice): nothing is left to do. */
export async function deleteRequest(url: string, init: RequestInit = {}): Promise<Response | null> {
  const res = await fetch(url, { ...init, method: 'DELETE' })
  if (!(await needsSignInAgain(res))) return res
  goToSignInAgain()
  return null
}
