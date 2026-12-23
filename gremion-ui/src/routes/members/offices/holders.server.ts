// Who holds an office. An office confers its own role, so its holders are the people of the grants that follow a tenure of that
// role, as the rights API lists them for the committee. A person who may not read the grants sees filled or vacant only; a read
// that fails otherwise, or a list that was cut, comes back as a warning for the page.
import type { OfficeOut } from '$lib/server/members-admin/offices'
import type { GrantOut } from '$lib/server/members-admin/grants'
import { m } from '$lib/i18n/paraglide/messages.js'
import { readApi } from '../roles/rights-load.server'

export type OfficeWithHolders = OfficeOut & { holderNames: string[] }

export interface Held {
  offices: OfficeWithHolders[]
  warnings: { code: string; error?: string }[]
}

export async function withHolders(fetch: typeof globalThis.fetch, unitId: string, offices: OfficeOut[]): Promise<Held> {
  let grants: GrantOut[] = []
  let warnings: Held['warnings'] = []
  if (offices.some((o) => o.holders > 0)) {
    const read = await readApi<GrantOut[]>(fetch, `/api/rights/grants?unitId=${encodeURIComponent(unitId)}`)
    if (read.ok) {
      grants = read.data
      warnings = read.warnings
    } else if (read.status !== 403) {
      console.error(`[members/offices] the holders could not be read (status ${read.status}, code ${read.code ?? 'none'})`)
      warnings = [{ code: 'holders_unread', error: m['members.admin.offices.holdersUnread']() }]
    }
  }
  const now = Date.now()
  const named = offices.map((o) => {
    // a grant that follows an office, running now (a planned one is not held yet)
    const held = o.holders > 0 ? grants.filter((g) => g.derived && g.kind === 'role' && g.key === o.roleKey && Date.parse(g.validFrom) <= now) : []
    return { ...o, holderNames: held.flatMap((g) => (g.person.displayName ? [g.person.displayName] : [])) }
  })
  return { offices: named, warnings }
}
