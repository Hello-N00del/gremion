import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { Role } from '$lib/auth/types'
import { getDb } from '$lib/server/db'
import { checkRight, rightDenied } from '$lib/rights/check'

// User management (U5): what the shadow check found. GET /api/settings/rights-shadow?since=<timestamp> returns the number of
// disagreements per (module, site, right, old, new, tag) since `since` (all of them without it). The caller reads it before a
// module is flipped from the old check to the new one: the module is clean when no row disagrees outside the pinned intended
// differences (Shared definitions of the plan, "Clean"). Rows older than the customer's roster flip compare against an empty
// roster, so the caller passes the flip time. It-admin only; ids and keys, never a name.
const SITE = 'gremion-ui/src/routes/api/settings/rights-shadow/+server.ts#GET:GET:1'

export const GET: RequestHandler = async (event) => {
  const user = event.locals.user
  if (!user || !(await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: SITE, module: 'kernel' }))) {
    return rightDenied()
  }
  const raw = event.url.searchParams.get('since')
  let since: Date | null = null
  if (raw !== null) {
    since = new Date(raw)
    if (Number.isNaN(since.getTime())) return json({ success: false, code: 'BAD_INPUT', error: 'since must be a timestamp' }, { status: 400 })
  }
  const rows = (await getDb()`
    SELECT module, site, right_key, old_allow, new_allow, tag, count(*)::int AS n
      FROM rights_shadow_log
     WHERE (${since}::timestamptz IS NULL OR at >= ${since}::timestamptz)
     GROUP BY module, site, right_key, old_allow, new_allow, tag
     ORDER BY module, site, right_key, old_allow, new_allow, tag`) as unknown as { module: string; site: string; right_key: string; old_allow: boolean; new_allow: boolean; tag: string; n: number }[]
  return json({
    success: true,
    since: since?.toISOString() ?? null,
    counts: rows.map((r) => ({ module: r.module, site: r.site, right: r.right_key, old: r.old_allow, new: r.new_allow, tag: r.tag, count: r.n })),
  })
}
