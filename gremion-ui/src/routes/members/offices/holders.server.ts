// Who holds an office. An office confers its own role, so its holders are the people of the grants that follow a tenure of that
// role, as the rights API lists them for the committee. A person who may not read the grants sees filled or vacant only.
import type { OfficeOut } from '$lib/server/members-admin/offices'
import type { GrantOut } from '$lib/server/members-admin/grants'
import { readApi } from '../roles/rights-load.server'

export type OfficeWithHolders = OfficeOut & { holderNames: string[] }

export async function withHolders(fetch: typeof globalThis.fetch, unitId: string, offices: OfficeOut[]): Promise<OfficeWithHolders[]> {
  let grants: GrantOut[] = []
  if (offices.some((o) => o.holders > 0)) {
    const read = await readApi<GrantOut[]>(fetch, `/api/rights/grants?unitId=${encodeURIComponent(unitId)}`)
    if (read.ok) grants = read.data
  }
  const now = Date.now()
  return offices.map((o) => {
    // a grant that follows an office, running now (a planned one is not held yet)
    const held = o.holders > 0 ? grants.filter((g) => g.derived && g.kind === 'role' && g.key === o.roleKey && Date.parse(g.validFrom) <= now) : []
    return { ...o, holderNames: held.flatMap((g) => (g.person.displayName ? [g.person.displayName] : [])) }
  })
}
