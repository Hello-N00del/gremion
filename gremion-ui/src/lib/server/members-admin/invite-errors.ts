// The codes of the invite routes (user management, U20a): a stable code, a status, and a text of the message catalogue (`api.invite.<code>`).
// A code the rights routes already have (forbidden, unit_scope, self_grant, basis_required, ...) answers through their layer (errors.ts), so one
// code reads the same everywhere.
import { json } from '@sveltejs/kit'
import { m } from '$lib/i18n/paraglide/messages.js'
import { failedWrite, failure, stepUpRequired, textOf } from './errors'

const TEXT = {
  resend_available: () => m['api.invite.resend_available'](),
  invite_open: () => m['api.invite.invite_open'](),
  invite_in_progress: () => m['api.invite.invite_in_progress'](),
  invite_not_open: () => m['api.invite.invite_not_open'](),
  invite_accepted: () => m['api.invite.invite_accepted'](),
  resend_limit: () => m['api.invite.resend_limit'](),
  account_disabled: () => m['api.invite.account_disabled'](),
  account_disabled_after_revoke: () => m['api.invite.account_disabled_after_revoke'](),
  account_gone: () => m['api.invite.account_gone'](),
  ambiguous_email: () => m['api.invite.ambiguous_email'](),
  email_conflict: () => m['api.invite.email_conflict'](),
  username_taken: () => m['api.invite.username_taken'](),
  directory_failed: () => m['api.invite.directory_failed'](),
  invalid_email: () => m['api.invite.invalid_email'](),
  invalid_name: () => m['api.invite.invalid_name'](),
  standing_required: () => m['api.invite.standing_required'](),
  unit_required: () => m['api.invite.unit_required'](),
  unit_unavailable: () => m['api.invite.unit_unavailable'](),
  office_unknown: () => m['api.invite.office_unknown'](),
  office_retired: () => m['api.invite.office_retired'](),
  office_held: () => m['api.invite.office_held'](),
  office_unavailable: () => m['api.invite.office_unavailable'](),
  role_unavailable: () => m['api.invite.role_unavailable'](),
  role_not_grantable: () => m['api.invite.role_not_grantable'](),
  no_tenant_host: () => m['api.invite.no_tenant_host'](),
  mail_failed: () => m['api.invite.mail_failed'](),
  mail_outcome_unknown: () => m['api.invite.mail_outcome_unknown'](),
  rate_limited: () => m['api.invite.rate_limited'](),
} as const


/** The text of any code an invite answer can carry, in the language of the request. */
export function inviteText(code: string): string {
  const fn = (TEXT as Record<string, (() => string) | undefined>)[code]
  return fn ? fn() : textOf(code)
}

/** A refusal of the invite flow. `inviteId` is set where the page may act on that invitation. */
export class InviteRefusal extends Error {
  override name = 'InviteRefusal'
  constructor(
    readonly code: string,
    readonly status: number,
    readonly inviteId?: string,
  ) {
    super(code)
  }
}

/** The action needs a fresh second factor: nothing was done. */
export class InviteStepUp extends Error {
  override name = 'InviteStepUp'
}

/** The person has to sign in again before this is carried out: nothing was done, `response` is that answer. */
export class InviteSignInAgain extends Error {
  override name = 'InviteSignInAgain'
  constructor(readonly response: Response) {
    super('sign in again')
  }
}

/** The answer for whatever the flow threw; null for an error that is none of the known ones (the route rethrows it). */
export function inviteErrorResponse(err: unknown): Response | null {
  if (err instanceof InviteStepUp) return stepUpRequired()
  if (err instanceof InviteSignInAgain) return err.response
  if (err instanceof InviteRefusal) {
    if (!(err.code in TEXT)) return failure(err.code, err.status)
    return json({ success: false, code: err.code, error: inviteText(err.code), ...(err.inviteId ? { inviteId: err.inviteId } : {}) }, { status: err.status })
  }
  return failedWrite(err)?.response ?? null
}
