// The per-module rights mode (user management, U5): `shadow` (the old check decides, can() runs beside it) or `decide` (can()
// decides). The flag is the rollout key `rights.mode.<module>` (rollout.ts); the module vocabulary is the one of the check map
// (`kernel`, `board`, `votes`, ...), so a module cannot be flipped under a name no check site carries.
import { CHECK_MAP } from '@gremion/rights'
import { getRollout, type RightsMode } from '$lib/server/rollout'

/** The modules a rights mode can be set for: the module names of the check map. */
export const RIGHTS_MODULES: readonly string[] = Object.freeze([...new Set(CHECK_MAP.map((c) => c.module))].sort())

export const isRightsModule = (m: unknown): m is string => typeof m === 'string' && RIGHTS_MODULES.includes(m)

/** The mode of one module for this customer (default `shadow`). Throws when the flag cannot be read. */
export async function rightsModeOf(module: string): Promise<RightsMode> {
  if (!isRightsModule(module)) throw new RangeError(`not a rights module: ${JSON.stringify(module)}`)
  return getRollout(`rights.mode.${module}`)
}
