// The catalogue text of a failed roster write (user management, U10b item 11): one sentence in the language of the request for each kind of failure a
// person can meet, never the code, an id or a name. The members page for creating a committee returns it in `fail()`. The codes are the stable
// ones of roster/write-fence.ts (rosterWriteFailure); an unknown code reads as the generic sentence.
import { m } from '$lib/i18n/paraglide/messages.js'
import type { RosterWriteFailure } from '../roster/write-fence'

const NOT_ALLOWED = new Set(['forbidden', 'unit_scope', 'self_grant', 'admin_reach', 'statute_bound_refused', 'role_owner_scope', 'role_vendor_immutable', 'platform_level', 'granter_role_mismatch', 'unauthorized', 'no_person'])
const UNAVAILABLE = new Set(['kernel_unavailable', 'kernel_unreachable', 'kernel_timeout', 'kernel_not_configured', 'no_tenant_host', 'kernel_bad_response', 'roster_frozen', 'cutover_running', 'no_request_context'])
const CONFLICT = new Set(['conflict', 'constraint', 'unit_not_in_kernel', 'committee_id_unknown', 'committee_exists', 'committee_mismatch', 'org_unit_cycle', 'parent_other_body', 'parent_root_not_supported', 'roster_not_cut_over'])
const INVALID = new Set(['validation_failed', 'bad_request', 'unit_required', 'unknown_key'])

/** The sentence for a failure of the create-a-committee act. `outcomeUnknown` comes first: whatever the code, a write that may have been done is never "nothing happened". */
export function rosterFailureText(failure: RosterWriteFailure): string {
  const body = failure.body
  if (body.error === 'STEP_UP_REQUIRED') return m['roster.error.stepUp']()
  if (body.outcomeUnknown === true) return m['roster.error.outcomeUnknown']()
  const code = typeof body.code === 'string' ? body.code : ''
  if (code === 'office_title_reserved') return m['roster.error.officeTitleReserved']()
  if (NOT_ALLOWED.has(code) || failure.status === 403) return m['roster.error.notAllowed']()
  if (UNAVAILABLE.has(code)) return m['roster.error.unavailable']()
  if (CONFLICT.has(code)) return m['roster.error.conflict']()
  if (INVALID.has(code)) return m['roster.error.invalid']()
  return m['roster.error.generic']()
}
