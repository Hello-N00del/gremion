// @vitest-environment node
// The vault tree: which kernel org units belong to the council tree, and the chain from a unit up to the
// council root. Pure functions, no database.
import { describe, it, expect } from 'vitest'
import type { OrgUnit } from '$lib/server/governance/org-units-db'
import chainVector from './vectors/chain.json'
import { buildCouncilTree, chainOf, ChainTooDeepError, MAX_CHAIN_IDS, type TreeUnit } from './tree'

const id = (n: number): string => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`

function orgUnit(n: number, parent: number | null, kind: string, createdAt = '2024-01-01T00:00:00Z', name = `Unit ${n}`): OrgUnit {
  return {
    id: id(n),
    parent_id: parent === null ? null : id(parent),
    kind,
    name,
    description: null,
    child_term: null,
    kind_label: null,
    authority: 'deciding',
    visibility: 'all_members',
    wants_matrix_room: false,
    wants_nextcloud_folder: false,
    created_at: new Date(createdAt),
  }
}

describe('chainOf', () => {
  it('reproduces the frozen chain vector', () => {
    expect(chainOf(chainVector.tree as TreeUnit[], chainVector.unitId)).toEqual(chainVector.chain)
    // the literals the plan freezes, spelled out so a silent edit of the JSON file cannot move both sides
    expect(chainVector.tree).toEqual([
      { id: '00000000-0000-7000-8000-000000000002', parentId: '00000000-0000-7000-8000-000000000001', kind: 'committee' },
      { id: '00000000-0000-7000-8000-000000000001', parentId: null, kind: 'council' },
    ])
    expect(chainVector.chain).toEqual(['00000000-0000-7000-8000-000000000002', '00000000-0000-7000-8000-000000000001'])
  })

  it('the council root is its own one-element chain', () => {
    expect(chainOf(chainVector.tree as TreeUnit[], id(1))).toEqual([id(1)])
  })

  it('a unit outside the council tree gives null', () => {
    const tree: TreeUnit[] = [
      { id: id(1), parentId: null, kind: 'council' },
      { id: id(2), parentId: id(1), kind: 'committee' },
    ]
    expect(chainOf(tree, id(99))).toBeNull()
  })

  it('a chain that does not end on a council root gives null', () => {
    const tree: TreeUnit[] = [
      { id: id(5), parentId: null, kind: 'group' },
      { id: id(6), parentId: id(5), kind: 'group' },
    ]
    expect(chainOf(tree, id(6))).toBeNull()
    // a dangling parent pointer is outside the tree too
    expect(chainOf([{ id: id(7), parentId: id(404), kind: 'committee' }], id(7))).toBeNull()
  })

  it('a parent cycle is outside the tree, never an endless walk', () => {
    const tree: TreeUnit[] = [
      { id: id(2), parentId: id(3), kind: 'committee' },
      { id: id(3), parentId: id(2), kind: 'committee' },
    ]
    expect(chainOf(tree, id(2))).toBeNull()
  })

  it('a chain of 32 ids is fine and a chain of 33 throws ChainTooDeepError', () => {
    const line = (depth: number): TreeUnit[] =>
      Array.from({ length: depth }, (_, i) => ({ id: id(i + 1), parentId: i === 0 ? null : id(i), kind: i === 0 ? 'council' : 'committee' }))
    expect(MAX_CHAIN_IDS).toBe(32)
    const ok = line(32)
    expect(chainOf(ok, id(32))).toHaveLength(32)
    const tooDeep = line(33)
    expect(() => chainOf(tooDeep, id(33))).toThrow(ChainTooDeepError)
    // the shallower units of the same tree are still fine
    expect(chainOf(tooDeep, id(32))).toHaveLength(32)
  })

  it('ignores input order and names', () => {
    const a: Array<TreeUnit & { name: string }> = [
      { id: id(3), parentId: id(2), kind: 'group', name: 'Zeta' },
      { id: id(1), parentId: null, kind: 'council', name: 'Alpha' },
      { id: id(2), parentId: id(1), kind: 'committee', name: 'Beta' },
    ]
    const b: Array<TreeUnit & { name: string }> = [a[1], a[2], a[0]].map((u) => ({ ...u, name: 'renamed' }))
    expect(chainOf(a, id(3))).toEqual([id(3), id(2), id(1)])
    expect(chainOf(b, id(3))).toEqual([id(3), id(2), id(1)])
  })
})

describe('buildCouncilTree', () => {
  it('a forest with a council root and a free group yields only the council subtree', () => {
    const units = [
      orgUnit(10, null, 'group'), // free-standing root group
      orgUnit(11, 10, 'group'),
      orgUnit(2, 1, 'committee'),
      orgUnit(1, null, 'council'),
      orgUnit(3, 2, 'group'),
    ]
    const tree = buildCouncilTree(units)
    expect(tree.councilRootId).toBe(id(1))
    expect(tree.reason).toBeNull()
    expect(tree.units.map((u) => u.id).toSorted()).toEqual([id(1), id(2), id(3)])
    expect(tree.units.find((u) => u.id === id(1))).toEqual({ id: id(1), parentId: null, kind: 'council' })
    expect(tree.units.find((u) => u.id === id(3))).toEqual({ id: id(3), parentId: id(2), kind: 'group' })
    expect(chainOf(tree.units, id(3))).toEqual([id(3), id(2), id(1)])
    expect(chainOf(tree.units, id(11))).toBeNull()
  })

  it('carries ids, parents and kinds only, never a name', () => {
    const tree = buildCouncilTree([orgUnit(1, null, 'council', undefined, 'Name Must Not Leak'), orgUnit(2, 1, 'committee')])
    for (const u of tree.units) expect(Object.keys(u).toSorted()).toEqual(['id', 'kind', 'parentId'])
  })

  it('a free-standing root group has no council: councilRootId null and reason no_council', () => {
    const tree = buildCouncilTree([orgUnit(10, null, 'group'), orgUnit(11, 10, 'group')])
    expect(tree).toEqual({ councilRootId: null, units: [], reason: 'no_council' })
  })

  it('an empty forest has no council either', () => {
    expect(buildCouncilTree([])).toEqual({ councilRootId: null, units: [], reason: 'no_council' })
  })

  it('a council that is not a root does not count as a council root', () => {
    const tree = buildCouncilTree([orgUnit(1, null, 'group'), orgUnit(2, 1, 'council')])
    expect(tree.councilRootId).toBeNull()
    expect(tree.reason).toBe('no_council')
  })

  it('two council roots take the older created_at and report multiple_councils', () => {
    const units = [
      orgUnit(20, null, 'council', '2025-06-01T00:00:00Z'),
      orgUnit(21, 20, 'committee'),
      orgUnit(1, null, 'council', '2024-01-01T00:00:00Z'),
      orgUnit(2, 1, 'committee'),
    ]
    const tree = buildCouncilTree(units)
    expect(tree.councilRootId).toBe(id(1))
    expect(tree.reason).toBe('multiple_councils')
    expect(tree.units.map((u) => u.id).toSorted()).toEqual([id(1), id(2)])
    // input order must not decide
    expect(buildCouncilTree([...units].reverse()).councilRootId).toBe(id(1))
  })

  it('two council roots created at the same instant: the lower id wins, whatever the input order', () => {
    const units = [orgUnit(30, null, 'council'), orgUnit(31, null, 'council')]
    expect(buildCouncilTree(units).councilRootId).toBe(id(30))
    expect(buildCouncilTree([...units].reverse()).councilRootId).toBe(id(30))
  })

  it('a parent cycle below the root does not loop and is not part of the tree', () => {
    const units = [orgUnit(1, null, 'council'), orgUnit(2, 3, 'committee'), orgUnit(3, 2, 'committee')]
    const tree = buildCouncilTree(units)
    expect(tree.units.map((u) => u.id)).toEqual([id(1)])
  })
})
