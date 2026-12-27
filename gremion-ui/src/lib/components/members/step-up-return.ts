// The trip to the second factor and back (the pattern of the module switch, routes/settings/tabs/TabModules.svelte). The server keeps nothing of a refused
// write, so the page keeps what was typed in the tab, goes to /auth/step-up and, when it is back, opens the same dialog filled in again. Nothing is sent
// by itself: the person confirms once more, so a return without the second factor never leads to a second trip on its own.
const PREFIX = 'gremion.members.step-up.'
/** An older mark is from a trip that was given up. */
const KEPT_MAX_AGE_MS = 15 * 60_000

export const toUrl = (url: string): void => window.location.assign(url)

/** The two trips: the second factor, or signing in again before something is deleted (the page reads `viaConfirm` off what it kept). */
export type Trip = 'step-up' | 'confirm'

export function leaveForStepUp(name: string, kept: object, returnTo: string, navigate: (url: string) => void = toUrl, trip: Trip = 'step-up'): void {
  try {
    sessionStorage.setItem(PREFIX + name, JSON.stringify({ at: Date.now(), kept: trip === 'confirm' ? { ...kept, viaConfirm: true } : kept }))
  } catch {
    // no tab storage: the input is typed again after the second factor
  }
  navigate(`/auth/${trip}?returnTo=${encodeURIComponent(returnTo)}`)
}

/** What was kept under `name`, once: the mark is removed as it is read, and a stale or malformed one is dropped. */
export function takeKept<T>(name: string): T | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + name)
    if (raw === null) return null
    sessionStorage.removeItem(PREFIX + name)
    const mark = JSON.parse(raw) as { at?: unknown; kept?: unknown }
    const age = Date.now() - Number(mark.at)
    return Number.isFinite(age) && age >= 0 && age <= KEPT_MAX_AGE_MS && typeof mark.kept === 'object' && mark.kept !== null ? (mark.kept as T) : null
  } catch {
    return null
  }
}
