import { describe, it, expect } from 'vitest'
import { GUIDED_SECTION_TYPES, FREE_SECTION_TYPE, assertSectionShape } from '../../src/logic/section-types.js'

describe('handover section vocabulary', () => {
  it('accepts a known guided section with no module id', () => {
    expect(() => assertSectionShape({ sourceKind: 'guided', sectionType: 'contacts', moduleId: null })).not.toThrow()
  })
  it('rejects an unknown guided section type (capped vocabulary)', () => {
    expect(() => assertSectionShape({ sourceKind: 'guided', sectionType: 'random_note', moduleId: null })).toThrow(
      /unknown guided section type/,
    )
  })
  it('requires a module id for a module section', () => {
    expect(() => assertSectionShape({ sourceKind: 'module', sectionType: 'open_cards', moduleId: null })).toThrow(
      /module section requires moduleId/,
    )
  })
  it('accepts a module section that carries its module id', () => {
    expect(() => assertSectionShape({ sourceKind: 'module', sectionType: 'open_cards', moduleId: 'board' })).not.toThrow()
  })
  it('rejects a module id on a free section', () => {
    expect(() => assertSectionShape({ sourceKind: 'free', sectionType: 'custom', moduleId: 'board' })).toThrow(
      /free\/guided section must not carry moduleId/,
    )
  })
  it('free sections must use the custom type', () => {
    expect(FREE_SECTION_TYPE).toBe('custom')
    expect(() => assertSectionShape({ sourceKind: 'free', sectionType: 'contacts', moduleId: null })).toThrow(/custom/)
    expect(() => assertSectionShape({ sourceKind: 'free', sectionType: 'custom', moduleId: null })).not.toThrow()
  })
  it('exposes exactly the six guided types, in order', () => {
    expect([...GUIDED_SECTION_TYPES]).toEqual([
      'contacts',
      'recurring_obligations',
      'open_threads',
      'where_things_live',
      'access_credentials',
      'lessons_learned',
    ])
  })
})
