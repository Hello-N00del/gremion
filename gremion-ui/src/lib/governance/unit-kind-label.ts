/**
 * The word for a unit in running text ("Gruppe löschen", "Referat löschen"). A unit may carry a label
 * of its own (Fachschaft, AG, ...); otherwise the label the customer's kind catalogue gives the kind;
 * otherwise the three standard kinds are named; any other kind is called a unit.
 */
import { m } from '$lib/i18n/paraglide/messages.js'

const STANDARD_KINDS: Readonly<Record<string, () => string>> = {
  council: () => m['governance.kindCouncil'](),
  committee: () => m['governance.kindDepartment'](),
  group: () => m['governance.kindGroup'](),
}

export function unitKindLabel(
  unit: { kind?: string | null; kind_label?: string | null },
  catalogLabel?: string | null,
): string {
  const own = unit.kind_label?.trim()
  if (own) return own
  const catalog = catalogLabel?.trim()
  if (catalog) return catalog
  const kind = unit.kind ?? ''
  return Object.hasOwn(STANDARD_KINDS, kind) ? (STANDARD_KINDS[kind] as () => string)() : m['governance.kindUnit']()
}
