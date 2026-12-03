/**
 * The word for a unit in running text ("Gruppe löschen", "Referat löschen"). A unit may carry a label
 * of its own (Fachschaft, AG, ...); otherwise the three standard kinds are named; a kind the customer
 * added to its catalogue and left without a label is called a unit.
 */
const STANDARD_KINDS: Readonly<Record<string, string>> = {
  council: 'Gremium',
  committee: 'Referat',
  group: 'Gruppe',
}

export function unitKindLabel(unit: { kind?: string | null; kind_label?: string | null }): string {
  const own = unit.kind_label?.trim()
  if (own) return own
  const kind = unit.kind ?? ''
  return Object.hasOwn(STANDARD_KINDS, kind) ? (STANDARD_KINDS[kind] as string) : 'Einheit'
}
