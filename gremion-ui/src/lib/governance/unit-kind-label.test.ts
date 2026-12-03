import { describe, it, expect } from 'vitest'
import { unitKindLabel } from './unit-kind-label'

describe('unitKindLabel', () => {
  it('prefers the label the unit carries itself', () => {
    expect(unitKindLabel({ kind: 'group', kind_label: 'AG' })).toBe('AG')
    expect(unitKindLabel({ kind: 'council', kind_label: '  Fachschaft ' })).toBe('Fachschaft')
  })

  it('names the three standard kinds', () => {
    expect(unitKindLabel({ kind: 'council', kind_label: null })).toBe('Gremium')
    expect(unitKindLabel({ kind: 'committee', kind_label: null })).toBe('Referat')
    expect(unitKindLabel({ kind: 'group', kind_label: '' })).toBe('Gruppe')
  })

  it('calls a unit of an unknown kind a unit', () => {
    expect(unitKindLabel({ kind: 'custom-kind' })).toBe('Einheit')
    expect(unitKindLabel({})).toBe('Einheit')
  })

  it('uses the tenant catalogue label of the kind before the standard name', () => {
    expect(unitKindLabel({ kind: 'committee' }, 'Fachbereich')).toBe('Fachbereich')
    expect(unitKindLabel({ kind: 'custom-kind' }, 'Arbeitskreis')).toBe('Arbeitskreis')
    expect(unitKindLabel({ kind: 'group', kind_label: 'AG' }, 'Fachbereich')).toBe('AG')
    expect(unitKindLabel({ kind: 'group' }, '  ')).toBe('Gruppe')
    expect(unitKindLabel({ kind: 'group' }, null)).toBe('Gruppe')
  })
})
