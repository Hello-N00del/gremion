// src/lib/server/module-switch/platform-held.ts
// The modules the PLATFORM currently holds off for a tenant, as the reconciler last saw it: a platform disable
// of a module the council cannot switch (e.g. the board), and a council-switchable module whose platform row is
// not enabled. The reconciler writes it. Two readers: the direct settings writes (PATCH /api/settings, the
// settings reset), so a tenant admin cannot turn such a module back on while the platform still says disabled,
// and readConfig (config.ts), which keeps these modules off when the config file is missing or cannot be read.
//
// Kept in its own small module so the settings routes do not pull in the reconciler and its database
// access. Process-local, like the reconciler's own state: it is rebuilt by the first alignment pass (holds are published as soon as the platform state is read, even when the alignment is then blocked; a release waits for the completed alignment).
import { getTenant } from '$lib/server/tenant/context'

const held = new Map<string, Set<string>>()
/** Council-switchable modules whose platform row is not enabled: replaced whole at every read of the platform state. */
const notEnabledRows = new Map<string, Set<string>>()

/** Record, for one tenant, whether the platform holds a module (manifest id) off. */
export function rememberPlatformHeld(tenantId: string, manifestId: string, heldOff: boolean): void {
  let set = held.get(tenantId)
  if (!set) {
    set = new Set()
    held.set(tenantId, set)
  }
  if (heldOff) set.add(manifestId)
  else set.delete(manifestId)
}

/**
 * Record, for one tenant, the council-switchable modules (manifest ids) whose platform row is not enabled, as the
 * platform state read just now says. Replaces the previous answer: a module the platform enabled since drops out.
 */
export function rememberPlatformNotEnabled(tenantId: string, manifestIds: readonly string[]): void {
  notEnabledRows.set(tenantId, new Set(manifestIds))
}

/** The manifest ids the platform holds off for this tenant. */
export function platformHeldOffModules(tenantId: string): string[] {
  return [...new Set([...(held.get(tenantId) ?? []), ...(notEnabledRows.get(tenantId) ?? [])])]
}

/** getTenant()'s own error for "no active tenant context" (tenant/context.ts); nothing else counts as "no tenant". */
const isNoTenantContext = (err: unknown): boolean => err instanceof Error && err.message.startsWith('No tenant context:')

/**
 * The same for the tenant of the current request. Outside a tenant scope nothing is held (the settings
 * routes cannot run there anyway: reading the config needs the tenant). Only that case answers empty; any
 * other failure is logged and rethrown, so a broken lookup never reads as "the platform holds nothing".
 */
export function platformHeldOffForCurrentTenant(): string[] {
  try {
    return platformHeldOffModules(getTenant().id)
  } catch (err) {
    if (isNoTenantContext(err)) return []
    console.error('[module-switch] platform-held: reading the modules the platform holds off for the current tenant failed:', err instanceof Error ? err.message : String(err))
    throw err
  }
}

/** Test-only. */
export function _clearPlatformHeldForTests(): void {
  held.clear()
  notEnabledRows.clear()
}
