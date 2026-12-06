// @vitest-environment node
// The validator for the `handover` block a module may declare on its manifest: the section types it
// contributes to a handover, the steps it requires, the personal-data categories it hands over and the
// retention profile that covers them. Minutes is kernel code with no module.json, so the declaration lives on
// the TypeScript manifest for every module, and this test is the one place that checks them all.
import { describe, expect, it } from 'vitest'
import { MODULE_MANIFESTS } from './registry'

const declared = MODULE_MANIFESTS.flatMap((m) => (m.handover ? [{ id: m.id, handover: m.handover }] : []))

describe('handover declarations', () => {
  it('are made by board, calendar, files and the governance kernel (minutes)', () => {
    expect(declared.map((d) => d.id).toSorted()).toEqual(['board', 'calendar', 'files', 'governance'])
  })

  it.each(declared.map((d) => [d.id, d.handover] as const))('%s declares what it hands over and under which retention profile', (_id, h) => {
    expect(h.dataCategories.length).toBeGreaterThan(0)
    for (const category of h.dataCategories) expect(category.trim()).not.toBe('')
    expect(h.retentionProfile).toMatch(/^rp-[a-z]+-[a-z0-9-]+$/)
    expect(h.sectionTypes.length).toBeGreaterThan(0)
    for (const type of h.sectionTypes) expect(type).toMatch(/^[a-z][a-z0-9_]*$/)
    expect(new Set(h.sectionTypes).size).toBe(h.sectionTypes.length)
    for (const step of h.requiredSteps) {
      expect(step.id).toMatch(/^[a-z][a-z0-9_.-]*$/)
      expect(step.labelKey).toMatch(/^handover\./)
    }
  })

  it('claim distinct section types across modules', () => {
    const owner = new Map<string, string>()
    for (const { id, handover } of declared) {
      for (const type of handover.sectionTypes) {
        expect(owner.get(type), `section type '${type}' of '${id}' is also claimed by '${owner.get(type)}'`).toBeUndefined()
        owner.set(type, id)
      }
    }
  })

  it('claim no section type the handover module itself offers for guided or free sections', () => {
    const own = ['contacts', 'recurring_obligations', 'open_threads', 'where_things_live', 'access_credentials', 'lessons_learned', 'custom']
    for (const { handover } of declared) for (const type of handover.sectionTypes) expect(own).not.toContain(type)
  })
})
