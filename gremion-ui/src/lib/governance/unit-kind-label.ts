/**
 * The word for a unit's kind ("Gruppe löschen", "Delete Group"). A unit may carry a label of its own
 * (Fachschaft, AG, ...); otherwise the label the customer's kind catalogue gives the kind; otherwise the
 * three standard kinds are named; any other kind is called a unit.
 *
 * A catalogue starts with the German word of the standard kinds. Where it still holds that word, the kind
 * is named in the person's language; any other label is the customer's choice and stays as written.
 */
import { m } from '$lib/i18n/paraglide/messages.js'

// Each message's German text is the label a catalogue starts with for that kind (a test holds the two together).
const STANDARD_KINDS: Readonly<Record<string, typeof m['governance.kindGroup']>> = {
  council: m['governance.kindCouncil'],
  committee: m['governance.kindDepartment'],
  group: m['governance.kindGroup'],
}

export function unitKindLabel(
  unit: { kind?: string | null; kind_label?: string | null },
  catalogLabel?: string | null,
): string {
  const own = unit.kind_label?.trim()
  if (own) return own
  const kind = unit.kind ?? ''
  const standard = Object.hasOwn(STANDARD_KINDS, kind) ? STANDARD_KINDS[kind] : undefined
  const catalog = catalogLabel?.trim()
  if (catalog && catalog !== standard?.({}, { locale: 'de' })) return catalog
  return standard ? standard() : m['governance.kindUnit']()
}
