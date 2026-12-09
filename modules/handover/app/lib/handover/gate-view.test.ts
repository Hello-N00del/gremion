import { describe, expect, it } from 'vitest'
import { gapTargetOf, isErasedUserId, openItems } from './gate-view'

const SECTION = '0192F0C4-0000-7000-8000-0000000000B1'

describe('gapTargetOf', () => {
  it('a section id (a written or a module section) is a section target, in lower case', () => {
    expect(gapTargetOf(SECTION)).toEqual({ sectionId: SECTION.toLowerCase() })
  })
  it("a step item is a step target: the key after 'step:'", () => {
    expect(gapTargetOf('step:board:cards_checked')).toEqual({ stepKey: 'board:cards_checked' })
  })
  it('an answer no section asks for has no gap: it clears by asking the module again', () => {
    expect(gapTargetOf('contribution:board:open_cards')).toBeNull()
  })
  it('anything else names nothing', () => {
    for (const v of ['', 'step:', 'x', 'section']) expect(gapTargetOf(v), v).toBeNull()
  })
})

describe('openItems', () => {
  it('keeps the required items that are open, not the filled, gapped or optional ones', () => {
    const items = [
      { id: 'a', kind: 'section', state: 'open', required: true },
      { id: 'b', kind: 'section', state: 'gap', required: true },
      { id: 'c', kind: 'section', state: 'filled', required: true },
      { id: 'd', kind: 'section', state: 'open', required: false },
    ] as const
    expect(openItems(items).map((i) => i.id)).toEqual(['a'])
  })
})

describe('isErasedUserId', () => {
  it('is true for the pseudonym of an erased person only', () => {
    expect(isErasedUserId('erased-0123456789abcdef')).toBe(true)
    expect(isErasedUserId('alice')).toBe(false)
  })
})
