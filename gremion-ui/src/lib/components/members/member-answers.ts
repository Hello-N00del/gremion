// What a failed or partly failed member write says to a person (user management). Three shapes reach a page: the committee and account routes answer with
// a bare code in `error`, the rights routes with a stable `code` and their sentence in `error`, and a missing fresh login is
// `{ error: 'STEP_UP_REQUIRED', requiredLoa }`. A code is never shown: it becomes a sentence of the catalogue.
export type Translate = (key: string, params?: Record<string, string | number>) => string

export interface AnswerBody {
  success?: boolean
  ok?: boolean
  code?: unknown
  error?: unknown
  outcomeUnknown?: unknown
  warnings?: unknown
  data?: unknown
}

/** Codes with a sentence of their own: `members.admin.detail.answer.<code>`. */
const OWN_TEXT: ReadonlySet<string> = new Set([
  'voting_required',
  'basis_required',
  'term_end_past',
  'holder_not_member',
  'holder_not_elected',
  'election_unknown',
  'holder_not_replaceable',
  'same_day_restart',
  'self_grant',
  'last_council_admin',
  'reason_required',
  'no_granter_role',
  'voting_not_allowed',
  'membership_type_change_unsupported',
  'derived_grant',
  'not_open',
  'unknown_subject',
  'too_many_ids',
  'admin_role_inherited',
  'person_not_enableable',
  'org_unit_cycle',
  'parent_other_body',
  'parent_root_not_supported',
])

/** Codes that say the same thing to a person share one sentence. */
const SHARED_TEXT: Readonly<Record<string, string>> = {
  forbidden: 'not_allowed',
  unit_scope: 'not_allowed',
  admin_reach: 'not_allowed',
  conflict: 'conflict',
  constraint: 'conflict',
  roster_not_cut_over: 'conflict',
  kernel_unavailable: 'unavailable',
  kernel_unreachable: 'unavailable',
  kernel_timeout: 'unavailable',
  roster_unreadable: 'unavailable',
  rights_unreadable: 'unavailable',
  rollout_unreadable: 'unavailable',
  roster_frozen: 'unavailable',
  cutover_running: 'unavailable',
  keycloak_failed: 'upstream',
  logout_failed: 'upstream',
  mirror_write_failed: 'upstream',
  kernel_bad_response: 'upstream',
  person_state_failed: 'upstream',
}

const CODE = /^[a-z][a-z0-9_]*$/

export const isStepUp = (status: number, body: AnswerBody): boolean => status === 401 && body.error === 'STEP_UP_REQUIRED'

/** A deletion that asks the person to sign in again first (/auth/confirm). */
export const isSignInAgain = (status: number, body: AnswerBody): boolean => status === 403 && body.code === 'SIGN_IN_AGAIN'

/** What the person is just back from: true = the second factor, 'confirm' = signing in again. */
export type CameBack = boolean | 'confirm'

/** The sentence for an answer that is no success. `fallback` stands for a failure that carries neither a known code nor a text. */
export function answerText(status: number, body: AnswerBody, t: Translate, fallback: string): string {
  // first of all: a write that may have been done is never told as "nothing happened"
  if (body.outcomeUnknown === true) return t('members.admin.detail.outcome_unknown')
  if (isStepUp(status, body)) return t('members.admin.detail.step_up_needed')
  if (isSignInAgain(status, body)) return t('auth.signInAgainMessage')
  const code = typeof body.code === 'string' ? body.code : typeof body.error === 'string' && CODE.test(body.error) ? body.error : null
  if (code !== null) {
    const key = SHARED_TEXT[code] ?? (OWN_TEXT.has(code) ? code : null)
    if (key !== null) return t(`members.admin.detail.answer.${key}`)
  }
  if (typeof body.error === 'string' && !CODE.test(body.error)) return body.error
  if (status === 409) return t('members.admin.detail.answer.conflict')
  if (status === 502) return t('members.admin.detail.answer.upstream')
  if (status === 503) return t('members.admin.detail.answer.unavailable')
  return fallback
}

const WARNINGS: ReadonlySet<string> = new Set(['term_end_kept', 'projection_failed', 'audit_failed', 'bundle_not_set', 'list_truncated', 'group_move_failed'])

/**
 * The sentences for what a write that WAS done left to say: this layer's own where it has one, else the sentence the server sent with the code, else a
 * general one. A warning is never dropped.
 */
export function warningTexts(body: AnswerBody, t: Translate): string[] {
  if (!Array.isArray(body.warnings)) return []
  const texts = new Map<string, string>()
  for (const w of body.warnings) {
    const { code, error } = (w ?? {}) as { code?: unknown; error?: unknown }
    if (typeof code !== 'string') continue
    if (WARNINGS.has(code)) texts.set(code, t(`members.admin.detail.warning.${code}`))
    else if (typeof error === 'string' && !CODE.test(error)) texts.set(code, error)
    else if (!texts.has(code)) texts.set(code, t('members.admin.detail.warning.other'))
  }
  return [...new Set(texts.values())]
}

/** A request that sends JSON and reads the answer as JSON (an answer that is none reads as empty). Throws only when nothing came back. */
async function send(url: string, method: string, body?: unknown): Promise<{ status: number; ok: boolean; body: AnswerBody }> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  const answer = (await res.json().catch(() => ({}))) as AnswerBody
  return { status: res.status, ok: res.ok, body: answer ?? {} }
}

/** 16 px text and a 44 px target: the fields and buttons of the member administration. */
export const FIELD =
  'min-h-[var(--touch-target-min)] w-full rounded-md border border-border-strong bg-paper px-3 py-2 text-base focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent'
export const BUTTON = 'min-h-[var(--touch-target-min)] min-w-[var(--touch-target-min)]'

export type Outcome = { kind: 'done'; notices: string[] } | { kind: 'step_up'; via?: 'confirm' } | { kind: 'error'; text: string }

/**
 * One write from a member panel: done (with what it still has to say), a fresh login that is missing, or a sentence about what went wrong. `cameBack`
 * says what the person is just back from: a demand for that same trip is said and not followed, so the page never goes a second time by itself.
 */
export async function attempt(url: string, method: string, body: unknown, t: Translate, cameBack: CameBack): Promise<Outcome> {
  let res: Awaited<ReturnType<typeof send>>
  try {
    res = await send(url, method, body)
  } catch {
    return { kind: 'error', text: t('members.admin.detail.connection') }
  }
  if (res.ok && res.body.success !== false) return { kind: 'done', notices: warningTexts(res.body, t) }
  if (isStepUp(res.status, res.body)) return cameBack === true ? { kind: 'error', text: t('members.admin.detail.step_up_unconfirmed') } : { kind: 'step_up' }
  if (isSignInAgain(res.status, res.body) && cameBack !== 'confirm') return { kind: 'step_up', via: 'confirm' }
  return { kind: 'error', text: answerText(res.status, res.body, t, t('settings.errorWithStatus', { status: res.status })) }
}
