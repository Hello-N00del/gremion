// What a person may be given in a bundle or as a per-person right (user management, U17): `listAssignableRights(actor, scope)`.
//
//   * the rights of ENABLED modules only (a disabled module's rights are inert and hidden),
//   * statute-bound rights removed (the vote, quorum, office and portfolio are roster facts, never part of a bundle),
//   * the rights only a customer-wide administrator may put into a bundle (`customerOnlyBundle`: the finance rights, the retained readers) absent for a
//     committee admin and present for a council admin; customer-level rights (`c`) are offered at customer scope only,
//   * `notYetActive` while the module's rights mode is `shadow`: a custom role, an office bundle or a per-person grant starts to confer rights in a module
//     only once the module has flipped. When the mode cannot be read the answer is `notYetActive: true` and the failure is reported.
import { RIGHTS, type Facts, type RightKey, type Scope } from '@gremion/rights'
import { loadFacts } from '$lib/rights/load'
import { rightsModeOf, RIGHTS_MODULES } from '$lib/rights/mode'
import { reportOnce } from '$lib/rights/shadow'
import { customerRoleKeys } from '$lib/rights/standing'
import { success } from './errors'
import { deny, type Entered } from './flow'
import { authoriseAny, locateUnit } from './scope'

type Ev = Parameters<typeof authoriseAny>[0]

export interface AssignableRight {
  key: RightKey
  labelDe: string
  labelEn: string
  privileged: boolean
  notYetActive: boolean
  /** the module of the right ('kernel' for the committee-management rights) */
  module: string
}

/** The module name of the rights modes for a catalogue right: the kernel rights belong to `kernel`, the others carry the catalogue module key. */
const modeModuleOf = (moduleKey: string | null): string => moduleKey ?? 'kernel'

export interface AssignableDeps {
  /** the mode of a module; throws when it cannot be read or the name is no module of the check map */
  modeOf?: (module: string) => Promise<'shadow' | 'decide'>
  /** the facts of the actor (default: loadFacts, memoised for the request) */
  facts?: (actor: { id: string }) => Promise<Facts>
}

export async function listAssignableRights(actor: { id: string }, scope: Scope, deps: AssignableDeps = {}): Promise<AssignableRight[]> {
  const facts = await (deps.facts ?? loadFacts)(actor)
  const customerWide = (() => {
    const held = customerRoleKeys(facts, true)
    // the kernel's `isCustomerWideAdmin`: a live customer-wide council_admin or it_admin grant
    return held.has('council_admin') || held.has('it_admin')
  })()
  const modeOf = deps.modeOf ?? rightsModeOf
  const modes = new Map<string, boolean>()
  const notYetActive = async (module: string): Promise<boolean> => {
    const hit = modes.get(module)
    if (hit !== undefined) return hit
    let value: boolean
    try {
      value = (await modeOf(module)) === 'shadow'
    } catch (err) {
      reportOnce(`assignable:${module}`, `the rights mode of ${module} could not be read, its rights are listed as not yet active`, err)
      value = true
    }
    modes.set(module, value)
    return value
  }
  const out: AssignableRight[] = []
  for (const r of RIGHTS) {
    if (r.statuteBound) continue
    if (r.moduleKey !== null && facts.disabledModules.has(r.moduleKey)) continue
    if (r.customerOnlyBundle && !customerWide) continue
    if (scope !== 'customer' && r.level === 'c') continue
    const module = modeModuleOf(r.moduleKey)
    out.push({ key: r.key, labelDe: r.labelDe, labelEn: r.labelEn, privileged: r.privileged, notYetActive: await notYetActive(module), module })
  }
  return out
}

/** The module names the catalogue modules map to must be modules of the check map, else the mode cannot be read (reported, `notYetActive`): pinned by the test. */
export const MODE_MODULES: readonly string[] = RIGHTS_MODULES

/** GET assignable `?unitId=` (none = customer scope). Needs the right to edit a role or to give a grant for that scope. */
export async function assignableFlow(site: string, e: Entered, event: Ev, unitId: string | null): Promise<Response> {
  let scope: Scope | null
  let denied
  if (unitId === null) {
    scope = 'customer'
    denied = await authoriseAny(event, e.user, ['idt.role.manage', 'idt.grant.manage', 'idt.structure.manage'], scope, site)
  } else {
    const u = await locateUnit(unitId)
    scope = u.scope
    denied = await authoriseAny(event, e.user, ['idt.role.manage', 'idt.grant.manage', 'idt.structure.manage'], scope, site)
  }
  if (denied !== null || scope === null) return deny(denied ?? { code: 'forbidden' })
  return success(await listAssignableRights(e.user, scope))
}
