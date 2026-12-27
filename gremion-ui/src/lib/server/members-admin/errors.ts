// The answers of the rights routes (user management, U17): one JSON shape, stable CODES, and a page text that comes from the message catalogue.
//
//   success   { success: true, data, warnings? }        warnings: [{ code }] for a write that stands but left something to retry
//   failure   { success: false, code, error, problem?, outcomeUnknown? }
//   step-up   { error: 'STEP_UP_REQUIRED', requiredLoa: 2 }, status 401 (the shape of the settings routes)
//
// `code` is the stable string a page branches on. `problem` is present when the KERNEL refused and names its problem type 1:1 (self_grant,
// admin_reach, ...). `error` is the text of `api.rights.<code>` in the language of the request: NOTHING of what the kernel said travels
// through (a kernel message can carry a name; only its code does). `outcomeUnknown: true` says the write may have been done: the page
// looks before it tries again, the server never repeats it.
import { json } from '@sveltejs/kit'
import { LOA } from '$lib/auth/step-up'
import { m } from '$lib/i18n/paraglide/messages.js'
import { RosterLockError } from '$lib/server/roster/cutover-lock'
import { KernelWriteError } from '$lib/server/roster/kernel-writes'
import { RosterPortError } from '$lib/server/roster/write-fence'

/** The codes of this layer. The kernel's own problem codes pass through with the same names. */
const TEXT = {
  forbidden: () => m['api.rights.forbidden'](),
  unit_scope: () => m['api.rights.unit_scope'](),
  roster_not_cut_over: () => m['api.rights.roster_not_cut_over'](),
  roster_unreadable: () => m['api.rights.roster_unreadable'](),
  bad_request: () => m['api.rights.bad_request'](),
  self_grant: () => m['api.rights.self_grant'](),
  admin_reach: () => m['api.rights.admin_reach'](),
  last_council_admin: () => m['api.rights.last_council_admin'](),
  statute_bound_refused: () => m['api.rights.statute_bound_refused'](),
  role_owner_scope: () => m['api.rights.role_owner_scope'](),
  role_vendor_immutable: () => m['api.rights.role_vendor_immutable'](),
  role_in_use: () => m['api.rights.role_in_use'](),
  seat_bundle_invalid: () => m['api.rights.seat_bundle_invalid'](),
  basis_required: () => m['api.rights.basis_required'](),
  voting_not_allowed: () => m['api.rights.voting_not_allowed'](),
  unknown_subject: () => m['api.rights.unknown_subject'](),
  unknown_key: () => m['api.rights.unknown_key'](),
  module_not_enabled: () => m['api.rights.module_not_enabled'](),
  role_scope: () => m['api.rights.role_scope'](),
  not_open: () => m['api.rights.not_open'](),
  derived_grant: () => m['api.rights.derived_grant'](),
  granter_role_mismatch: () => m['api.rights.granter_role_mismatch'](),
  same_day_restart: () => m['api.rights.same_day_restart'](),
  unit_member_role_invalid: () => m['api.rights.unit_member_role_invalid'](),
  constraint: () => m['api.rights.constraint'](),
  conflict: () => m['api.rights.conflict'](),
  platform_level: () => m['api.rights.platform_level'](),
  kernel_unavailable: () => m['api.rights.kernel_unavailable'](),
  outcome_unknown: () => m['api.rights.outcome_unknown'](),
  cutover_running: () => m['api.rights.cutover_running'](),
  roster_frozen: () => m['api.rights.roster_frozen'](),
  too_many_ids: () => m['api.rights.too_many_ids'](),
  initiative_lead_not_offered: () => m['api.rights.initiative_lead_not_offered'](),
  admin_window_unsupported: () => m['api.rights.admin_window_unsupported'](),
  list_truncated: () => m['api.rights.list_truncated'](),
  not_a_group: () => m['api.rights.not_a_group'](),
  member_role_invalid: () => m['api.rights.member_role_invalid'](),
  person_unknown: () => m['api.rights.person_unknown'](),
  office_retired: () => m['api.rights.office_retired'](),
  unit_not_in_kernel: () => m['api.rights.unit_not_in_kernel'](),
  unit_required: () => m['api.rights.unit_required'](),
  no_granter_role: () => m['api.rights.no_granter_role'](),
  audit_failed: () => m['api.rights.audit_failed'](),
  projection_failed: () => m['api.rights.projection_failed'](),
  bundle_not_set: () => m['api.rights.bundle_not_set'](),
  answer_incomplete: () => m['api.rights.answer_incomplete'](),
  after_write_failed: () => m['api.rights.after_write_failed'](),
  handles_incomplete: () => m['api.rights.handles_incomplete'](),
  office_title_reserved: () => m['api.rights.office_title_reserved'](),
  groups_not_reconciled: () => m['api.rights.groups_not_reconciled'](),
  standing_kept: () => m['api.rights.standing_kept'](),
  provisioning_incomplete: () => m['api.rights.provisioning_incomplete'](),
  provisioning_not_recorded: () => m['api.rights.provisioning_not_recorded'](),
  unauthorized: () => m['api.rights.unauthorized'](),
  not_found: () => m['api.rights.not_found'](),
  no_person: () => m['api.rights.no_person'](),
  validation_failed: () => m['api.rights.validation_failed'](),
  failed: () => m['api.rights.failed'](),
} as const


/** The text of a code in the language of the request; a code this layer has no text for reads as the generic failure. */
export function textOf(code: string): string {
  const fn = (TEXT as Record<string, (() => string) | undefined>)[code]
  return (fn ?? TEXT.failed)()
}

export interface Warning {
  code: 'audit_failed' | 'projection_failed' | 'bundle_not_set' | 'list_truncated' | 'answer_incomplete' | 'after_write_failed' | 'handles_incomplete' | 'groups_not_reconciled' | 'standing_kept' | 'provisioning_incomplete'
  /** a detail that is a code, never a message: `sessions_not_ended`, `keycloak_failed`, ... */
  detail?: string
}

/** A failure answer. `problem` names the kernel's problem type when the kernel refused. */
export function failure(code: string, status: number, extra: { problem?: string | null; outcomeUnknown?: boolean; retryable?: boolean } = {}): Response {
  return json(
    {
      success: false,
      code,
      error: textOf(code),
      ...(extra.problem ? { problem: extra.problem } : {}),
      ...(extra.outcomeUnknown ? { outcomeUnknown: true } : {}),
      ...(extra.retryable ? { retryable: true } : {}),
    },
    { status },
  )
}

/** The text of a warning: an automatic repeat is promised only where one is recorded. */
const warningText = (w: Warning): string => textOf(w.code === 'provisioning_incomplete' && w.detail === 'repeat_not_recorded' ? 'provisioning_not_recorded' : w.code)

export function success(data: unknown, warnings: Warning[] = [], status = 200): Response {
  return json({ success: true, data, ...(warnings.length > 0 ? { warnings: warnings.map((w) => ({ code: w.code, error: warningText(w), ...(w.detail ? { detail: w.detail } : {}) })) } : {}) }, { status })
}

/** The step-up answer: 401, nothing written. */
export function stepUpRequired(): Response {
  return json({ error: 'STEP_UP_REQUIRED', requiredLoa: LOA.STEP_UP }, { status: 401 })
}

/** What a failed write is, as this layer tells it. `audit`: how to record it (null for a step-up, which is an interrupted attempt, not a refusal). */
export interface Failed {
  response: Response
  /** the code the audit entry carries */
  code: string
  outcomeUnknown: boolean
  stepUp: boolean
}

/**
 * Turns whatever a roster write threw into the answer. Null for an error that is none of the known ones: the caller rethrows it (a 500 with an
 * error id, as everywhere else) and no success is ever claimed for it.
 */
export function failedWrite(err: unknown): Failed | null {
  if (err instanceof KernelWriteError) {
    // an interrupted attempt like a step-up: nothing was decided, the page signs the person in again and repeats. A write done in part is told below.
    if (err.code === 'sign_in_again' && !err.outcomeUnknown) return { response: json({ success: false, code: 'SIGN_IN_AGAIN', error: m['auth.signInAgainMessage']() }, { status: 403 }), code: err.code, outcomeUnknown: false, stepUp: true }
    if (err.stepUp) return { response: stepUpRequired(), code: 'STEP_UP_REQUIRED', outcomeUnknown: false, stepUp: true }
    const code = err.outcomeUnknown ? 'outcome_unknown' : err.code
    // the problem type goes out only when the kernel refused with one (a failure to get an answer has none)
    const problem = err.problem !== null && !err.outcomeUnknown ? err.code : null
    return { response: failure(code === 'outcome_unknown' ? 'outcome_unknown' : knownOrFailed(err.code), err.outcomeUnknown ? 502 : err.status, { problem, outcomeUnknown: err.outcomeUnknown }), code, outcomeUnknown: err.outcomeUnknown, stepUp: false }
  }
  if (err instanceof RosterLockError) return fromPort(new RosterPortError('cutover_running'))
  if (err instanceof RosterPortError) return fromPort(err)
  return null
}

function fromPort(err: RosterPortError): Failed {
  const unknown = err.code === 'outcome_unknown'
  return { response: failure(knownOrFailed(err.code), err.status, { outcomeUnknown: unknown, retryable: err.retryable }), code: err.code, outcomeUnknown: unknown, stepUp: false }
}

/** A code with a text of its own keeps its name; any other kernel code answers as the generic failure but is audited under its own name. */
function knownOrFailed(code: string): string {
  return code in TEXT ? code : 'failed'
}
