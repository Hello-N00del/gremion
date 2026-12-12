// Which customer hosts and modules this install knows, read from the panel's own environment (the app compose file
// passes PILOT_TENANT_HOST, SECONDARY_TENANT_HOSTS and SECONDARY_TENANT_MODULES in, like the "Neuer Mandant" form
// shows them). The host-side create and enable decide for real, from state.env; the panel reads the same keys so that
// it can say, before a request is queued, what the host would refuse.
//
// The environment is a parameter (the callers pass `$env/dynamic/private`), so this file stays testable and imports
// nothing.

type Env = Readonly<Record<string, string | undefined>>

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/

/**
 * The modules a secondary-host customer may have by opt-in: a FIXED set, as the host-side create knows it. It is a copy
 * of SECONDARY_TENANT_MODULES_SET in infra/host/lib/common.sh; scripts/check-panel-optin-list.test.mjs pins the two to
 * each other, so change both together.
 */
export const SECONDARY_OPT_IN: readonly string[] = ['files', 'votes', 'messaging', 'content', 'publishing', 'handover']

/**
 * The modules a secondary-host customer may have with no opt-in (the core modules). A copy of SECONDARY_HOST_MODULES in
 * infra/host/lib/common.sh, pinned by the same script.
 */
export const SECONDARY_CORE: readonly string[] = ['board', 'calendar']

/**
 * The customer host this install is built for (PILOT_TENANT_HOST), lower-cased. Null when it is unset or still the
 * operator placeholder.
 */
export function expectedHost(env: Env): string | null {
  const v = (env.PILOT_TENANT_HOST ?? '').trim().toLowerCase()
  return HOST.test(v) ? v : null
}

/**
 * The further customer hosts this install allows (SECONDARY_TENANT_HOSTS), each for a core-only customer. Entries are
 * lower-cased; one that is not a host name, a repeat and the customer host itself are left out. Empty when unset.
 */
export function secondaryHosts(env: Env): string[] {
  const own = expectedHost(env)
  const out: string[] = []
  for (const part of (env.SECONDARY_TENANT_HOSTS ?? '').split(',')) {
    const h = part.trim().toLowerCase()
    if (!HOST.test(h) || h === own || out.includes(h)) continue
    out.push(h)
  }
  return out
}

/**
 * The modules the install opts in for customers on a secondary host (SECONDARY_TENANT_MODULES, space-separated). An id
 * outside the fixed set and a repeat are left out; empty when unset.
 */
export function secondaryModules(env: Env): string[] {
  const out: string[] = []
  for (const part of (env.SECONDARY_TENANT_MODULES ?? '').split(/\s+/)) {
    if (SECONDARY_OPT_IN.includes(part) && !out.includes(part)) out.push(part)
  }
  return out
}

/**
 * The module ids a customer may have, when its host makes it a core-only customer of a secondary host; null when it is
 * not one (the install allows no secondary host, or the customer sits on the install's own host). The same rule as the
 * host-side guard (secondary_host_module_guard): with a secondary host configured, a customer whose host is not the
 * install's customer host, an unknown host included, has the core modules and the opted-in ones. The answer feeds
 * moduleUnavailability (module-availability.ts).
 */
export function secondaryHostModulesFor(env: Env, customerHost: string | null | undefined): readonly string[] | null {
  const host = (customerHost ?? '').trim().toLowerCase()
  if (secondaryHosts(env).length === 0) return null
  if (host !== '' && host === expectedHost(env)) return null
  return [...SECONDARY_CORE, ...secondaryModules(env)]
}
