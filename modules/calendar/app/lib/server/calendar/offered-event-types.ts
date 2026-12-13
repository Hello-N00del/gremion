// Which event types the calendar offers. The system type "Wahl" belongs to the elections module: while that module
// is not served to the customer, the type is not offered (an event of that type would lead to no election). The
// question "is elections served" is the module gate's (level 1, the platform enablement, and level 2, the
// customer's own switch), the same one the votes page asks; the calendar keeps no flag of its own.
import { moduleStateForCurrentTenant } from '$lib/server/module-gate'

interface OfferableType {
  id: string
  name: string
  isSystem: boolean
}

/** True when the elections module is served to the current request. Fails closed: an unreadable gate is "not served". */
export async function electionsServed(locals: object): Promise<boolean> {
  try {
    return (await moduleStateForCurrentTenant('elections', locals)).served
  } catch {
    return false
  }
}

/**
 * The types to offer. Only the seeded system type "Wahl" is held back (a custom type that happens to carry the name
 * stays). `keepId` is the type the event being edited already has: the form must still show it.
 */
export function offeredEventTypes<T extends OfferableType>(types: readonly T[], served: boolean, keepId?: string | null): T[] {
  if (served) return [...types]
  // "Wahl" is the seeded system type of election events (migration 001); the Helios automation finds it by this name too.
  return types.filter((t) => !(t.isSystem && t.name === 'Wahl') || t.id === keepId)
}
