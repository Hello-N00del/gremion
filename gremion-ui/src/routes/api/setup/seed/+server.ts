import { json, error } from '@sveltejs/kit'
import { env } from '$env/dynamic/private'
import { listOrgUnits } from '$lib/server/governance/org-units-db'
import { runSeed } from '$lib/server/seed/seed'
import { resolveBlueprint } from '$lib/server/seed/blueprint-registry'
import { getTenant } from '$lib/server/tenant/context'
import { getTenantBySlug } from '$lib/server/tenant/registry'
import { constantTimeEqual } from '$lib/server/internal-fetch'
import { requireSetupRateLimit } from '$lib/server/rate-limit'
import { clientIpWithReason } from '$lib/server/client-ip'
import type { RequestHandler } from './$types'

/**
 * One-shot seed endpoint. Guarded by a static token AND an empty-database
 * check, so it is safe to leave deployed: it refuses on any seeded stack.
 *
 * P2.3 (#202): the seed runs in the REQUEST-scoped tenant context (resolved
 * from x-forwarded-host), so it feeds the CURRENT tenant ITS OWN blueprint —
 * resolved from the registry row's `blueprint_ref` — NOT a hardcoded StuRa one.
 * An existing tenant carrying `STURA_BLUEPRINT@1` still seeds StuRa -- the registry serves it
 * from verticals/stura data; the kernel default ref is the neutral `KERNEL_BLUEPRINT@1`.
 */
export const POST: RequestHandler = async (event) => {
  const { request } = event
  // #257-4: cap brute-force against this unauthenticated, static-token gate,
  // matching the other setup-token routes. Rate-limit BEFORE the token compare
  // so wrong-token attempts still count.
  const limited = requireSetupRateLimit(clientIpWithReason(event))
  if (limited) return limited
  const token = request.headers.get('x-seed-token')
  // #257-4: constant-time compare (the project standard — internal-fetch.ts,
  // setup-token.ts) instead of a variable-time `!==` on a bearer-style token.
  if (!env.SEED_TOKEN || !constantTimeEqual(token ?? '', env.SEED_TOKEN)) {
    throw error(403, 'invalid or missing seed token')
  }
  if ((await listOrgUnits()).length > 0) {
    throw error(409, 'database already seeded — org_units is not empty')
  }
  // Select the blueprint by the resolved tenant's registry ref (resolveBlueprint
  // THROWS on an unknown ref — never silently seeds StuRa into another tenant).
  const slug = getTenant().slug
  const tenant = await getTenantBySlug(slug)
  if (!tenant) {
    throw error(409, `seed: tenant "${slug}" not found in the registry`)
  }
  const blueprint = resolveBlueprint(tenant.blueprintRef)
  try {
    const report = await runSeed(blueprint)
    return json(report)
  } catch (err) {
    // kernel roster mode (user management): a customer whose kernel model is not ready for a roster (catalogue not synced, unit kinds missing)
    // is refused BEFORE any account is made. A conflict with a stable code, not a failure; the code names what is missing and nothing else.
    const refusal = err as { name?: unknown; code?: unknown } | null
    if (refusal !== null && typeof refusal === 'object' && refusal.name === 'RosterPreconditionError' && (refusal.code === 'catalogue_not_synced' || refusal.code === 'kinds_missing')) {
      throw error(409, `seed refused: the kernel model is not ready (${refusal.code}); nothing was written`)
    }
    console.error('[seed] runSeed failed:', err)
    throw error(500, 'seed failed — check the gremion-ui server logs for detail')
  }
}
