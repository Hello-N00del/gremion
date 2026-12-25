// Whom a person without a committee can turn to: the names of the council admins, for the dashboard card. The holders are
// read from the kernel model (live, customer-wide `council_admin` grants of active persons), the names from the directory.
// Names only. It never fails the page: null leaves the card without that line, `unread` makes it say that the names
// could not be read. A failure is logged by its class, never its message.
import { readAdministrationBodyId } from '$lib/rights/load'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { nameWithoutAddress } from '$lib/server/members/address'
import { getRollout } from '$lib/server/rollout'
import { errorToken } from '$lib/server/roster/error-token'
import { rosterRead } from '$lib/server/roster/ids'

/** The most names the card holds. */
const CONTACT_LIMIT = 10

/** The accounts of the council admins, in one short read. */
function councilAdminSubjects(): Promise<string[]> {
  return rosterRead({}, async (tx) => {
    const body = await readAdministrationBodyId(tx)
    if (body === null) return []
    const rows = (await tx`
      SELECT DISTINCT p.idp_subject
        FROM idt.authz_grant g
        JOIN idt.person p ON p.person_id = g.subject_person_id
        JOIN idt.role r ON r.role_key = g.role_key
       WHERE g.grant_kind = 'role' AND g.role_key = 'council_admin' AND r.state = 'active'
         AND g.body_id = ${body}::uuid AND g.resource_id IS NULL
         AND g.state IN ('scheduled', 'active') AND g.valid_from <= now() AND (g.valid_until IS NULL OR g.valid_until > now())
         AND p.account_state = 'active' AND p.idp_subject IS NOT NULL
       ORDER BY p.idp_subject
       LIMIT ${CONTACT_LIMIT}`) as unknown as { idp_subject: string }[]
    return rows.map((r) => r.idp_subject)
  })
}

const unreadable = (err: unknown) => console.error(`[dashboard] the council admins could not be read (code contacts_unreadable, ${errorToken(err)})`)

/**
 * The names of the council admins, sorted; empty when there is none. `unread` when the roster is in the kernel and the names
 * cannot be read. Null before that (nothing is read then), and when the flag that says so cannot be read.
 */
export async function councilAdminNames(): Promise<string[] | 'unread' | null> {
  try {
    if ((await getRollout('roster.source')) !== 'kernel') return null
  } catch (err) {
    unreadable(err)
    return null
  }
  try {
    const subjects = await councilAdminSubjects()
    const kc = getKeycloakAdminClientForCurrentTenant()
    const failed: string[] = []
    const names = await Promise.all(
      subjects.map(async (id) => {
        try {
          const u = await kc.getUser(id)
          // first and last name only: an account without them is not named, so its user name is not passed on
          return u.enabled ? nameWithoutAddress({ firstName: u.firstName, lastName: u.lastName }) : ''
        } catch (err) {
          if (!(err instanceof Error && err.message === 'User not found')) failed.push(errorToken(err))
          return ''
        }
      }),
    )
    const found = names.filter((n) => n !== '').sort((a, b) => a.localeCompare(b, 'de'))
    if (failed.length > 0) console.error(`[dashboard] a council admin name could not be read from the directory (code contacts_lookup_failed, ${[...new Set(failed)].join(', ')})`)
    // "nobody" is only said when every account could be asked about
    return found.length === 0 && failed.length > 0 ? 'unread' : found
  } catch (err) {
    unreadable(err)
    return 'unread'
  }
}
