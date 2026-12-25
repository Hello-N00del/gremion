// src/lib/server/brand.ts
// Server-side per-tenant brand resolution. Distinct from the client-bundled
// $lib/brand: this reads server config + the resolved TenantContext and FAILS
// CLOSED — an unresolved tenant throws rather than silently rendering one
// tenant's identity (P2.1a §3.4).
import type { Brand } from '$lib/brand'
import type { GremionConfig, ConfigTenant } from './config'
import { readConfig } from './config'
import { requireTenant } from '$lib/server/tenant/context'
import { resolvePaletteId } from '$lib/theme/instance-theme'
import { semesterLabel } from '$lib/semester'

/** Stands for the host of the page, whatever it is called: a value that resolves away from it names another one. */
const THIS_HOST = 'http://this-host.invalid'
let warnedLogo = false

/** The configured logo when the pages may load it (a path on their host, or data:), else null: the letter mark. */
function localLogo(value: string | null): string | null {
  if (!value) return null
  if (value.startsWith('data:')) return value
  // the URL parser reads the value as the browser does: `//host`, `/\host` and a tab between the slashes are other hosts
  if (URL.parse(value, THIS_HOST)?.origin === THIS_HOST) return value
  if (!warnedLogo) {
    warnedLogo = true
    console.warn('[config] brand.logo_url is not a path on this host, so the letter mark is shown')
  }
  return null
}

/** Map a (per-tenant) GremionConfig to the client-safe Brand model. Canonical
 *  mapping previously inlined in routes/+layout.server.ts loadBrand.
 *
 *  `term` is the COMPUTED semester label when the config carries the two start
 *  months (brand.term_months), else the static brand.term string exactly as
 *  before. `now` is the clock, injectable so tests fix the date; callers that
 *  keep a Brand across requests would keep a stale label past a semester
 *  boundary, so none does: requireBrand and the layout load run per request. */
export function brandFromConfig(cfg: GremionConfig, now: Date = new Date()): Brand {
  return {
    product: cfg.brand.product,
    logoLetter: cfg.brand.logo_letter,
    orgShort: cfg.brand.org_short,
    term: cfg.brand.term_months ? semesterLabel(now, cfg.brand.term_months) : cfg.brand.term,
    orgName: cfg.org.name || cfg.brand.org_short,
    domain: cfg.org.domain,
    version: cfg.brand.version,
    // gremion#22: per-tenant curated accent palette. `cfg.brand.palette` is a
    // structurally-validated string at this point (zod), NOT yet guaranteed to
    // be a curated id — resolvePaletteId is the runtime gate that makes the
    // client-facing Brand.palette id-only (a stray/hand-edited/legacy-shaped
    // value maps to `null` + a server warning rather than leaking a freeform
    // string to the client, same as the pre-#22 behaviour normalized `?? null`
    // for an absent field, now extended to also curate a present-but-invalid one).
    palette: resolvePaletteId(cfg.brand.palette),
    logoUrl: localLogo(cfg.brand.logo_url),
  }
}

/** The resolved per-tenant brand. Fail-closed via requireTenant(). */
export function requireBrand(tenant: ConfigTenant = requireTenant(), now: Date = new Date()): Brand {
  return brandFromConfig(readConfig(tenant), now)
}
