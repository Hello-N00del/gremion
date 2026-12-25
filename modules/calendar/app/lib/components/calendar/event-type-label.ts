// The built-in event types are seeded rows, stored under their German names. Only the display is translated:
// the stored name (the key here) is what the API and the automations go by.
const BUILT_IN_TYPES: Record<string, string> = {
  Treffen: 'calendar.typeName.meeting',
  Frist: 'calendar.typeName.deadline',
  Wahl: 'calendar.typeName.election',
  Soziales: 'calendar.typeName.social',
  Feiertag: 'calendar.typeName.holiday',
}

/**
 * The name to show for an event type. A customer's own type is shown as stored, and so is a type that is known
 * not to be a system type (`isSystem: false`), even when it is named like a built-in one.
 */
export function eventTypeLabel(type: { name: string; isSystem?: boolean }, translate: (key: string) => string): string {
  if (type.isSystem === false || !Object.hasOwn(BUILT_IN_TYPES, type.name)) return type.name
  return translate(BUILT_IN_TYPES[type.name])
}
