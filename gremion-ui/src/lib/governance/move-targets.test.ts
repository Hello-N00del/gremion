// Which units a committee can be moved under: the choices the page offers. The server checks every move again.
import { describe, it, expect } from 'vitest'
import { moveTargets } from './move-targets'

const unit = (id: string, parent_id: string | null, kind = 'committee') => ({ id, parent_id, kind, name: id })

const schema = {
  kinds: {
    council: { allowedParentKinds: [] },
    committee: { allowedParentKinds: ['council', 'committee'] },
    group: { allowedParentKinds: ['council', 'committee', 'group'] },
  },
}

// top ─ a ─ a1 ─ a11
//     └ b ─ g (group)
// other ─ o1
const units = [
  unit('top', null, 'council'),
  unit('a', 'top'),
  unit('a1', 'a'),
  unit('a11', 'a1'),
  unit('b', 'top'),
  unit('g', 'b', 'group'),
  unit('other', null, 'group'),
  unit('o1', 'other'),
]
const ids = (id: string, from = units) => moveTargets(from, schema, id).map((u) => u.id)

describe('moveTargets', () => {
  it('offers nothing for a unit without a parent, and nothing for an unknown unit', () => {
    expect(ids('top')).toEqual([])
    expect(ids('other')).toEqual([])
    expect(ids('nobody')).toEqual([])
  })

  it('leaves out the unit itself and everything below it, and keeps the parent it has', () => {
    expect(ids('a')).toEqual(['top', 'b'])
    expect(ids('a1')).toEqual(['top', 'a', 'b'])
  })

  it('stays under the same top unit', () => {
    expect(ids('o1')).toEqual([]) // only its own top unit remains, and that is a group
    expect(ids('b')).not.toContain('o1')
    expect(ids('b')).not.toContain('other')
  })

  it('offers only the kinds the placement rules allow', () => {
    // a committee may not sit under a group, a group may
    expect(ids('a1')).not.toContain('g')
    expect(ids('g')).toEqual(['top', 'a', 'a1', 'a11', 'b'])
  })

  it('offers nothing for a kind the catalogue does not know', () => {
    expect(ids('x', [...units, unit('x', 'top', 'unknown')])).toEqual([])
  })

  it('ends on a tree that loops', () => {
    const loop = [unit('p', 'q'), unit('q', 'p'), unit('c', 'p')]
    expect(moveTargets(loop, schema, 'c')).toEqual([])
    expect(moveTargets(loop, schema, 'p')).toEqual([])
  })
})
