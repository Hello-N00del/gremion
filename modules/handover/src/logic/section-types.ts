export type SectionSourceKind = 'module' | 'guided' | 'free'

export const GUIDED_SECTION_TYPES = [
  'contacts',
  'recurring_obligations',
  'open_threads',
  'where_things_live',
  'access_credentials', // where access is kept and who holds it, never a secret itself
  'lessons_learned',
] as const

export const FREE_SECTION_TYPE = 'custom'

export function isValidGuidedType(t: string): boolean {
  return (GUIDED_SECTION_TYPES as readonly string[]).includes(t)
}

export function assertSectionShape(input: {
  sourceKind: SectionSourceKind
  sectionType: string
  moduleId: string | null
}): void {
  const { sourceKind, sectionType, moduleId } = input
  if (sourceKind === 'module') {
    if (!moduleId) throw new Error('module section requires moduleId')
    return
  }
  if (moduleId) throw new Error('free/guided section must not carry moduleId')
  if (sourceKind === 'guided' && !isValidGuidedType(sectionType)) {
    throw new Error(`unknown guided section type: ${sectionType}`)
  }
  if (sourceKind === 'free' && sectionType !== FREE_SECTION_TYPE) {
    throw new Error(`free section must use type '${FREE_SECTION_TYPE}'`)
  }
}
