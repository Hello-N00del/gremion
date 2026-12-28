import { describe, it, expect } from 'vitest'
import { unitKindLabel } from './unit-kind-label'
import { inLocale } from '$lib/i18n/in-locale.testkit'
import { GREMION_ORG_SCHEMA } from '$lib/server/governance/org-schema'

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

describe.each([
  ['de', ['Gremium', 'Referat', 'Gruppe']],
  ['en', ['Committee', 'Department', 'Group']],
] as const)('unitKindLabel and the catalogue, in the language %s', (locale, words) => {
  const word = (unit: { kind: string; kind_label?: string | null }, catalog: string) =>
    inLocale(locale, () => unitKindLabel(unit, catalog))

  it('shows the translated word where the catalogue holds the shipped label of the kind', async () => {
    const shipped = ['council', 'committee', 'group'].map((kind) => word({ kind }, GREMION_ORG_SCHEMA.kinds[kind]!.label))
    expect(await Promise.all(shipped)).toEqual(words)
  })

  it('keeps a label the customer chose, in the catalogue or on the unit', async () => {
    expect(await word({ kind: 'committee' }, 'Kommission')).toBe('Kommission')
    expect(await word({ kind: 'council' }, 'Gemeinderat')).toBe('Gemeinderat')
    // the shipped word of ANOTHER kind is a choice of the customer's too
    expect(await word({ kind: 'committee' }, 'Gremium')).toBe('Gremium')
    expect(await word({ kind: 'custom-kind' }, 'Referat')).toBe('Referat')
    expect(await word({ kind: 'committee', kind_label: 'Referat' }, 'Referat')).toBe('Referat')
  })
})
