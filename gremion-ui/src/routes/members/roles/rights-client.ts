// The browser side of the rights API, shared by the roles and offices pages: one request, its outcome, and the draft that
// survives the round trip to the second sign-in. It decides nothing: the server answers, the page shows.
//
// Outcomes:
//   ok       the write stands; `warnings` name what was left to retry
//   step_up  the server wants a fresh second factor; nothing was written
//   unknown  it may have been written (no answer, or the server says so): look before repeating, never send a create again
//   failed   refused or broken; `message` is the server's own catalogue text when it sent a code, else null

export interface Warning {
  code: string
  error?: string
  detail?: string
}

export type Outcome<T> =
  | { kind: 'ok'; data: T; warnings: Warning[] }
  | { kind: 'step_up' }
  | { kind: 'unknown' }
  | { kind: 'failed'; code: string | null; message: string | null }

interface Body {
  success?: boolean
  data?: unknown
  warnings?: Warning[]
  code?: unknown
  error?: unknown
  problem?: unknown
  outcomeUnknown?: boolean
}

export async function send<T>(method: 'POST' | 'PATCH', url: string, body?: unknown): Promise<Outcome<T>> {
  let res: Response
  try {
    res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
  } catch {
    return { kind: 'unknown' }
  }
  const answer = (await res.json().catch(() => null)) as Body | null
  if (res.status === 401 && answer?.error === 'STEP_UP_REQUIRED') return { kind: 'step_up' }
  // a removal that asks to sign in again first: nothing was done
  if (res.status === 403 && answer?.code === 'SIGN_IN_AGAIN') return { kind: 'failed', code: 'SIGN_IN_AGAIN', message: null }
  if (answer?.outcomeUnknown === true) return { kind: 'unknown' }
  if (res.ok && answer?.success === true) return { kind: 'ok', data: answer.data as T, warnings: answer.warnings ?? [] }
  // an answer that is not the API's own (a gateway, an unexpected error), after a request that may have reached the server
  if (answer?.success !== false && (res.ok || res.status >= 500)) return { kind: 'unknown' }
  const code = answer?.success === false && typeof answer.code === 'string' ? answer.code : null
  // a code the app has no text for answers as the generic failure and names the kernel's type as `problem`
  const named = answer?.problem === 'office_title_reserved' ? 'office_title_reserved' : code
  return { kind: 'failed', code: named, message: code !== null && typeof answer?.error === 'string' ? answer.error : null }
}

const PREFIX = 'gremion.members-admin.draft.'
const DRAFT_MAX_AGE_MS = 15 * 60_000

/** Keeps what was typed for the way back. `afterStepUp` false: a draft handed on to another page, not a sign-in round trip. */
export function keepDraft(name: string, value: unknown, afterStepUp = true): void {
  try {
    sessionStorage.setItem(PREFIX + name, JSON.stringify({ at: Date.now(), afterStepUp, value }))
  } catch {
    // no tab storage: the person types it again
  }
}

/** The kept draft, once: it is removed as it is read, and an old or broken one is dropped. */
export function takeDraft<T>(name: string): { value: T; afterStepUp: boolean } | null {
  try {
    const left = sessionStorage.getItem(PREFIX + name)
    if (left === null) return null
    sessionStorage.removeItem(PREFIX + name)
    const kept = JSON.parse(left) as { at: number; afterStepUp: boolean; value: T }
    const age = Date.now() - kept.at
    return Number.isFinite(age) && age >= 0 && age <= DRAFT_MAX_AGE_MS && kept.value !== null && typeof kept.value === 'object' ? kept : null
  } catch {
    return null
  }
}

export function leaveForStepUp(returnTo: string): void {
  window.location.assign(`/auth/step-up?returnTo=${encodeURIComponent(returnTo)}`)
}

/** Two bundles hold the same rights, in any order. */
export function sameRights(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((k) => b.includes(k))
}

/** The text of a failed request: the page's own for the reserved title, else the server's catalogue text, else the general one. */
export function failureText(o: { code: string | null; message: string | null }, t: (key: string) => string): string {
  if (o.code === 'office_title_reserved') return t('members.admin.offices.titleReserved')
  return o.message ?? t('members.admin.roles.failed')
}

/** The texts of the warnings of a write that stands. */
export function warningTexts(warnings: readonly Warning[], t: (key: string) => string): string[] {
  return warnings.map((w) => w.error ?? t('members.admin.roles.failed'))
}
