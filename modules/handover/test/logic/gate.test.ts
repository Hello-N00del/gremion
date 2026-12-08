import { describe, it, expect } from 'vitest'
import { buildGateItems, gateBlocking, type GateItem } from '../../src/logic/gate.js'

const S_CONTACTS = { id: 's1', sourceKind: 'guided' as const, moduleId: null, sectionType: 'contacts', required: true, body: 'Alice, alice@example.org' }
const S_LESSONS = { id: 's2', sourceKind: 'guided' as const, moduleId: null, sectionType: 'lessons_learned', required: true, body: '  ' }
const S_OPTIONAL = { id: 's3', sourceKind: 'free' as const, moduleId: null, sectionType: 'custom', required: false, body: '' }
const S_BOARD = { id: 's4', sourceKind: 'module' as const, moduleId: 'board', sectionType: 'open_cards', required: true, body: null }

const byId = (items: GateItem[], id: string) => items.find((i) => i.id === id)

describe('buildGateItems: sections', () => {
  it('derives filled/open from the body and keeps optional items non-required', () => {
    const items = buildGateItems({
      sections: [S_CONTACTS, S_LESSONS, S_OPTIONAL],
      steps: [],
      gaps: [],
      contributions: [],
    })
    expect(items).toEqual([
      { id: 's1', kind: 'section', state: 'filled', required: true },
      { id: 's2', kind: 'section', state: 'open', required: true },
      { id: 's3', kind: 'section', state: 'open', required: false },
    ])
    expect(gateBlocking(items)).toEqual(['s2'])
  })

  it('a documented gap turns an open required section into gap and unblocks it', () => {
    const items = buildGateItems({
      sections: [S_LESSONS],
      steps: [],
      gaps: [{ sectionId: 's2', stepKey: null }],
      contributions: [],
    })
    expect(items).toEqual([{ id: 's2', kind: 'section', state: 'gap', required: true }])
    expect(gateBlocking(items)).toEqual([])
  })

  it('content wins over a stale gap', () => {
    const items = buildGateItems({
      sections: [S_CONTACTS],
      steps: [],
      gaps: [{ sectionId: 's1', stepKey: null }],
      contributions: [],
    })
    expect(byId(items, 's1')?.state).toBe('filled')
  })
})

describe('buildGateItems: module steps', () => {
  const steps = [
    { moduleId: 'board', stepId: 'cards_reviewed', required: true, completedAt: '2027-03-01T10:00:00Z' },
    { moduleId: 'board', stepId: 'archive_checked', required: true, completedAt: null },
    { moduleId: 'board', stepId: 'nice_to_have', required: false, completedAt: null },
  ]

  it('a completed step is filled, an uncompleted required step blocks', () => {
    const items = buildGateItems({ sections: [], steps, gaps: [], contributions: [] })
    expect(items).toEqual([
      { id: 'step:board:cards_reviewed', kind: 'step', state: 'filled', required: true },
      { id: 'step:board:archive_checked', kind: 'step', state: 'open', required: true },
      { id: 'step:board:nice_to_have', kind: 'step', state: 'open', required: false },
    ])
    expect(gateBlocking(items)).toEqual(['step:board:archive_checked'])
  })

  it('step gaps match by the module:step key', () => {
    const items = buildGateItems({
      sections: [],
      steps,
      gaps: [{ sectionId: null, stepKey: 'board:archive_checked' }],
      contributions: [],
    })
    expect(byId(items, 'step:board:archive_checked')?.state).toBe('gap')
    expect(gateBlocking(items)).toEqual([])
  })
})

describe('buildGateItems: contributions', () => {
  it('an unavailable contribution for a required module section is open until a gap is recorded', () => {
    const contributions = [{ moduleId: 'board', sectionType: 'open_cards', status: 'unavailable' as const }]
    const open = buildGateItems({ sections: [S_BOARD], steps: [], gaps: [], contributions })
    expect(open).toEqual([{ id: 's4', kind: 'contribution', state: 'open', required: true }])
    expect(gateBlocking(open)).toEqual(['s4'])

    const gapped = buildGateItems({
      sections: [S_BOARD],
      steps: [],
      gaps: [{ sectionId: 's4', stepKey: null }],
      contributions,
    })
    expect(gapped).toEqual([{ id: 's4', kind: 'contribution', state: 'gap', required: true }])
    expect(gateBlocking(gapped)).toEqual([])
  })

  it('an answered contribution is filled', () => {
    const items = buildGateItems({
      sections: [S_BOARD],
      steps: [],
      gaps: [],
      contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'ok' }],
    })
    expect(items).toEqual([{ id: 's4', kind: 'contribution', state: 'filled', required: true }])
  })

  it('an inactive module is shown as not active and never blocks, even for a required section', () => {
    const items = buildGateItems({
      sections: [S_BOARD],
      steps: [],
      gaps: [],
      contributions: [{ moduleId: 'board', sectionType: 'open_cards', status: 'inactive' }],
    })
    expect(items).toEqual([{ id: 's4', kind: 'contribution', state: 'open', required: false, inactive: true }])
    expect(gateBlocking(items)).toEqual([])
  })

  it('a required module section the provider has not answered yet blocks', () => {
    const items = buildGateItems({ sections: [S_BOARD], steps: [], gaps: [], contributions: [] })
    expect(items).toEqual([{ id: 's4', kind: 'contribution', state: 'open', required: true }])
  })

  it('a stored contribution without a playbook section is listed but never required', () => {
    const items = buildGateItems({
      sections: [],
      steps: [],
      gaps: [],
      contributions: [{ moduleId: 'calendar', sectionType: 'upcoming_events', status: 'unavailable' }],
    })
    expect(items).toEqual([
      { id: 'contribution:calendar:upcoming_events', kind: 'contribution', state: 'open', required: false },
    ])
    expect(gateBlocking(items)).toEqual([])
  })

  it('lists sections, then steps, then contribution-only items', () => {
    const items = buildGateItems({
      sections: [S_CONTACTS, S_BOARD],
      steps: [{ moduleId: 'board', stepId: 'x', required: true, completedAt: null }],
      gaps: [],
      contributions: [
        { moduleId: 'files', sectionType: 'unit_folder', status: 'ok' },
        { moduleId: 'board', sectionType: 'open_cards', status: 'ok' },
      ],
    })
    expect(items.map((i) => i.id)).toEqual(['s1', 's4', 'step:board:x', 'contribution:files:unit_folder'])
  })
})
