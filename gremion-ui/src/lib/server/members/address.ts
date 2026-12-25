// Who is told a person's e-mail address: the person themself and whoever administers them. An ordinary member is not, neither on a page
// nor in an answer of the server, so it is left out where the answer is made. The council and IT admins administer everybody; a
// committee's administrator administers that committee's people.
//
// A user name that IS an address counts as that address: it is no name and no handle for a reader who is not told the address. A user
// name that was only derived from one (an invited person's) is a user name like any other.
import { Role } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import type { Viewer } from '$lib/server/governance/visibility'
import { personMark } from './person-mark'

export const isAddress = (text: string): boolean => text.includes('@')

interface NameParts {
  readonly username?: string | null
  readonly firstName?: string | null
  readonly lastName?: string | null
}

/** First and last name, else the user name; a part that is an address is left out. Empty when nothing is left. */
export function nameWithoutAddress(u: NameParts): string {
  const full = [u.firstName, u.lastName]
    .map((part) => part?.trim() ?? '')
    .filter((part) => part !== '' && !isAddress(part))
    .join(' ')
  if (full !== '') return full
  const username = u.username?.trim() ?? ''
  return isAddress(username) ? '' : username
}

/** The same for a place that cannot leave a person out: the short mark of the account stands for a missing name. */
export function shownName(u: NameParts, subject: string): string {
  return nameWithoutAddress(u) || personMark(subject)
}

/** The name a reader sees. Who may read the person's address also sees a user name that is one. */
export function nameFor(u: NameParts, subject: string, mayReadAddress: boolean): string {
  if (!mayReadAddress) return shownName(u, subject)
  return [u.firstName, u.lastName].filter(Boolean).join(' ') || (u.username ?? '')
}

/**
 * Does the viewer administer the people of this committee? The right the add-member route asks. While the roster is kept in the app
 * there is no committee administrator, and the council and IT admins are the only ones.
 */
export function administersMembersOf(viewer: Viewer, unitId: string): Promise<boolean> {
  const who = { id: viewer.id, roles: [...viewer.roles] }
  return checkRight({}, who, { right: 'idt.membership.manage', scope: { unit: unitId }, legacy: Role.CouncilAdmin, site: 'gremion-ui/src/lib/server/members/address.ts#fn:administersMembersOf:1', module: 'kernel', mode: 'legacy-or-can' })
}
