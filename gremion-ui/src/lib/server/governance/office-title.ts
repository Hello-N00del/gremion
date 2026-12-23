// Who may give an office a title that carries module groups (user management). A module's role-group resolver maps an office title to flat
// Keycloak groups, and those groups hold for the whole customer, whichever committee the office belongs to. So once the roster is in the kernel
// model (where a committee's own admins manage its offices), creating an office with such a title, or renaming one to it, asks for the right to
// manage roles for the whole customer. This function holds that rule: call it before writing an office title that a person entered, outside any
// transaction, as the office create route of the committee API and the create and rename flows of the rights API do.
// In `app` mode nothing changes: the offices are managed there by the same people as before.
import { getDb } from '$lib/server/db'
import { resolveRoleGroupGrants } from '$lib/server/modules/runtime-registry'
import { getRolloutFresh } from '../rollout'
import type { SqlRunner } from '../db/tx'
import { RosterPortError } from '../roster/write-fence'

/**
 * Throws RosterPortError('office_title_reserved', 422) when `title` carries module groups, the roster is in the kernel model and the caller is not
 * `isCustomerWide` (holds `idt.role.manage` for the whole customer). A roster source that cannot be read is thrown as it is: no title passes on it.
 */
export async function assertOfficeTitleAllowed(title: string, isCustomerWide: boolean): Promise<void> {
  if (isCustomerWide) return
  // as it will be stored (the roster port trims and cuts a title), and as it was given
  if (resolveRoleGroupGrants(title.trim().slice(0, 200)).length === 0 && resolveRoleGroupGrants(title).length === 0) return
  if ((await getRolloutFresh('roster.source', getDb() as unknown as SqlRunner)) !== 'kernel') return
  throw new RosterPortError('office_title_reserved')
}
