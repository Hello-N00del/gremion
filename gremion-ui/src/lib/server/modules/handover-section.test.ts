// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { HANDOVER_SECTION_ITEM_CAP, type HandoverSectionItem } from './runtime-registry'
import { capHandoverSection, emptyHandoverSection } from './handover-section'

const item = (id: string, title: string, dueDate: string | null): HandoverSectionItem => ({
  id, title, detail: null, dueDate, assignee: null,
})

describe('capHandoverSection', () => {
  it('orders by due date, items without one last, then by title', () => {
    const r = capHandoverSection('board', 'open_cards', [
      item('1', 'Zebra', null),
      item('2', 'Beta', '2027-01-02'),
      item('3', 'Alpha', '2027-01-02'),
      item('4', 'Omega', '2026-12-31'),
      item('5', 'Äpfel', null),
    ])
    expect(r.items.map((i) => i.id)).toEqual(['4', '3', '2', '5', '1'])
    expect(r).toMatchObject({ moduleId: 'board', sectionType: 'open_cards', totalCount: 5, truncated: false, link: null })
  })

  it('keeps the first 200 and the real count when there are more', () => {
    const many = Array.from({ length: 250 }, (_, i) => item(String(i), `Karte ${String(i).padStart(3, '0')}`, null))
    const r = capHandoverSection('board', 'open_cards', many)
    expect(HANDOVER_SECTION_ITEM_CAP).toBe(200)
    expect(r.items).toHaveLength(200)
    expect(r.totalCount).toBe(250)
    expect(r.truncated).toBe(true)
    expect(r.items[0]!.title).toBe('Karte 000')
    expect(r.items[199]!.title).toBe('Karte 199')
  })

  it('is not truncated exactly at the cap, and does not mutate its input', () => {
    const exact = Array.from({ length: 200 }, (_, i) => item(String(i), `K${i}`, null))
    const copy = [...exact]
    expect(capHandoverSection('files', 'unit_folder', exact).truncated).toBe(false)
    expect(exact).toEqual(copy)
  })
})

describe('emptyHandoverSection', () => {
  it('has no items and a zero count', () => {
    expect(emptyHandoverSection('minutes', 'open_action_items')).toEqual({
      moduleId: 'minutes', sectionType: 'open_action_items', items: [], totalCount: 0, truncated: false, link: null,
    })
  })
})
