import { redirect } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import type { SessionUser } from '$lib/auth'
import { encodeAddress } from '$lib/server/files/unit-folders'
import { lookupCurrentAddress } from '$lib/server/files/stale-address'

export const load: PageServerLoad = async ({ locals, params, url }) => {
  // An address from before the folder was named by the unit id (a bookmark, a mail) carries the mount point
  // with the customer's key: it leads to the current address. A lookup that fails leaves the page as it is
  // (and is logged).
  const current = await lookupCurrentAddress(params.path ?? '')
  if (current) throw redirect(302, '/files/' + encodeAddress(current) + url.search)

  const session = await locals.auth()
  return {
    user: session?.user as SessionUser | undefined
  }
}
