// The browser side of the invite API, shared by the invite form and the list of open invitations: one request, its outcome,
// and what each step of an invitation amounts to. It decides nothing: the server answers, the page shows.
//
// Outcomes:
//   ok       the run is answered; `data` says what was done (it may be `partial`)
//   step_up  the server wants a fresh second factor; the same request with the new login completes it
//   unknown  it may have happened (no answer, or the server says so): look before repeating
//   refused  nothing to show but the reason; `message` is the server's catalogue text where it sent one
import { m } from '$lib/i18n/paraglide/messages.js'
import type { Warning } from '../../../routes/members/roles/rights-client'

interface InviteSteps {
  account: 'ok' | 'failed' | 'skipped'
  mail: 'ok' | 'failed' | 'skipped'
  placement: 'ok' | 'failed' | 'skipped'
  roles: 'ok' | 'failed' | 'skipped'
}

export interface InviteData {
  result: 'created' | 'existing_placed' | 'resent' | 'partial'
  inviteId: string | null
  steps: InviteSteps
  code?: string
  message?: string
  /** set when this run sent the mail: when its link stops working */
  linkEndsAt?: string
  skipped: { key: string; code: string }[]
}

export type InviteReply<T> =
  | { kind: 'ok'; data: T; warnings: Warning[] }
  | { kind: 'step_up' }
  | { kind: 'unknown' }
  | { kind: 'refused'; code: string | null; message: string | null; inviteId: string | null }

interface Body {
  success?: boolean
  data?: unknown
  warnings?: Warning[]
  code?: unknown
  error?: unknown
  inviteId?: unknown
  outcomeUnknown?: boolean
}

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

/** One POST of the invite API. What was typed travels in the body only, never in the address. */
export async function postInvite<T>(url: string, body?: unknown): Promise<InviteReply<T>> {
  let res: Response
  try {
    res = await fetch(url, { method: 'POST', ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
  } catch {
    return { kind: 'unknown' }
  }
  const answer = (await res.json().catch(() => null)) as Body | null
  if (res.status === 401 && answer?.error === 'STEP_UP_REQUIRED') return { kind: 'step_up' }
  // taking back an invitation asks to sign in again first: nothing was done
  if (res.status === 403 && answer?.code === 'SIGN_IN_AGAIN') return { kind: 'refused', code: 'SIGN_IN_AGAIN', message: m['auth.signInAgainMessage'](), inviteId: null }
  if (answer?.outcomeUnknown === true) return { kind: 'unknown' }
  if (res.ok && answer?.success === true) return { kind: 'ok', data: answer.data as T, warnings: answer.warnings ?? [] }
  // an answer that is not the API's own (a gateway, an unexpected error), after a request that may have reached the server
  if (answer?.success !== false && (res.ok || res.status >= 500)) return { kind: 'unknown' }
  const own = answer?.success === false
  // the rate limit answers with a text and no code
  return { kind: 'refused', code: own ? text(answer.code) : null, message: own ? text(answer.error) : null, inviteId: own ? text(answer.inviteId) : null }
}

/** What was asked for: it tells a step that had nothing to do from one that was not reached. */
export interface Chosen {
  unit: boolean
  /** the number of roles asked for, the committee admin among them */
  roles: number
}

export type StepTone = 'done' | 'neutral' | 'open' | 'failed'
export interface StepLine {
  /** the last part of the catalogue key `members.admin.invite.step.<key>` */
  key: string
  tone: StepTone
}

/** Plain words for the four steps of a run, in the order they happen. */
export function stepLines(data: InviteData, chosen: Chosen): StepLine[] {
  const { steps, code } = data
  const unclear = code === 'outcome_unknown'
  const done = (key: string): StepLine => ({ key, tone: 'done' })
  const neutral = (key: string): StepLine => ({ key, tone: 'neutral' })

  const account: StepLine =
    steps.account === 'ok' ? done('account.done') : steps.account === 'failed' ? { key: 'account.failed', tone: 'failed' } : neutral('account.present')

  let placement: StepLine
  if (steps.placement === 'ok') placement = done('placement.done')
  else if (steps.placement === 'failed') {
    if (code === 'projection_failed') placement = { key: 'placement.signIn', tone: 'open' }
    else placement = unclear ? { key: 'placement.unclear', tone: 'open' } : { key: 'placement.failed', tone: 'failed' }
  } else placement = neutral(chosen.unit ? 'placement.present' : 'placement.none')

  let roles: StepLine
  const gone = data.skipped.filter((s) => s.key !== 'office').length
  if (steps.roles === 'failed') roles = unclear ? { key: 'roles.unclear', tone: 'open' } : { key: 'roles.failed', tone: 'failed' }
  else if (chosen.roles === 0) roles = neutral('roles.none')
  else if (steps.placement === 'failed' && code !== 'projection_failed') roles = { key: 'roles.notReached', tone: 'open' }
  else if (gone >= chosen.roles) roles = { key: 'roles.notGiven', tone: 'failed' }
  else roles = steps.roles === 'ok' ? done('roles.done') : neutral('roles.present')

  let mail: StepLine
  if (steps.mail === 'ok') mail = done('mail.done')
  else if (code === 'mail_outcome_unknown') mail = { key: 'mail.unclear', tone: 'open' }
  else if (steps.mail === 'failed') mail = { key: 'mail.failed', tone: 'failed' }
  // no invitation row means a direct placement, which never sends a mail
  else mail = data.result === 'partial' && data.inviteId !== null ? { key: 'mail.held', tone: 'open' } : neutral('mail.none')

  return [account, placement, roles, mail]
}

/** The headline of a run: the last part of `members.admin.invite.result.<key>`. */
export function headline(data: InviteData, chosen: Chosen): string {
  if (data.result !== 'existing_placed') return data.result
  if (data.inviteId !== null) return 'stillOpen'
  return chosen.unit || chosen.roles > 0 ? 'placed' : 'hasAccount'
}

/** What to do after a partial run: the last part of `members.admin.invite.next.<key>`. `listed`: asked from the open invitations. */
export function nextStep(data: InviteData, listed: boolean): string | null {
  if (data.result !== 'partial') return null
  if (data.code === 'mail_outcome_unknown') return 'askThenResend'
  if (data.code === 'mail_failed' && data.inviteId !== null) return 'resend'
  return listed ? 'repeatListed' : 'repeat'
}
