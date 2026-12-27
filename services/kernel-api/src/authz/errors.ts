// services/kernel-api/src/authz/errors.ts — typed refusals of the grant service.
// `status` is the HTTP status the route maps it to; `code` is the problem+json
// detail key. A refusal always means ZERO rows were written (one transaction).
export type GrantErrorCode =
  | 'bad_request'
  | 'insufficient_user_authentication'
  | 'sign_in_again'
  | 'granter_role_mismatch'
  | 'self_grant'
  | 'forbidden'
  | 'platform_level'
  | 'unknown_subject'
  | 'unknown_body'
  | 'unknown_key'
  | 'module_not_enabled'
  | 'role_scope'
  | 'not_open'
  | 'derived_grant'
  | 'last_council_admin'
  | 'admin_reach'
  | 'unit_scope'
  | 'statute_bound_refused'
  | 'role_owner_scope'
  | 'role_vendor_immutable'
  | 'role_in_use'
  | 'seat_bundle_invalid'
  | 'unit_member_role_invalid'
  | 'basis_required'
  | 'same_day_restart'
  | 'voting_not_allowed'
  | 'unit_required'
  | 'constraint'

const STATUS: Record<GrantErrorCode, number> = {
  bad_request: 400,
  insufficient_user_authentication: 401,
  // a deletion that needs a recent sign-in: no level is asked, so it is not the step-up answer
  sign_in_again: 403,
  granter_role_mismatch: 403,
  self_grant: 403,
  forbidden: 403,
  platform_level: 403,
  unknown_subject: 422,
  unknown_body: 422,
  unknown_key: 422,
  module_not_enabled: 409,
  role_scope: 422,
  not_open: 409,
  derived_grant: 409,
  last_council_admin: 409,
  // the guardrails of the rights model (usermgmt U4): the stable problem types of the plan
  admin_reach: 403,
  unit_scope: 403,
  statute_bound_refused: 422,
  role_owner_scope: 422,
  role_vendor_immutable: 403,
  role_in_use: 409,
  seat_bundle_invalid: 422,
  unit_member_role_invalid: 422,
  // the roster routes (usermgmt U8)
  basis_required: 422,
  same_day_restart: 409,
  voting_not_allowed: 422,
  unit_required: 422,
  constraint: 422,
}

export class GrantError extends Error {
  override name = 'GrantError'
  readonly status: number
  constructor(
    readonly code: GrantErrorCode,
    message?: string,
  ) {
    super(message ?? code)
    this.status = STATUS[code]
  }
}
