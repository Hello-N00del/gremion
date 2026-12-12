// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import type { OrgUnit } from '$lib/server/governance/org-units-db'
import { resolveVaultScope, TooManyUnitsError, MAX_SCOPE_UNITS, type VaultScopeDeps } from './scope'

const id = (n: number): string => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`

function orgUnit(n: number, parent: number | null, kind: string, createdAt = '2024-01-01T00:00:00Z'): OrgUnit {
  return {
    id: id(n),
    parent_id: parent === null ? null : id(parent),
    kind,
    name: `Unit ${n}`,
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

/** council 1 > committee 2 > group 3, committee 4 under the council; a free group 10 with a child 11 beside. */
const FOREST: readonly OrgUnit[] = [
  orgUnit(1, null, 'council'),
  orgUnit(2, 1, 'committee'),
  orgUnit(3, 2, 'group'),
  orgUnit(4, 1, 'committee'),
  orgUnit(10, null, 'group'),
  orgUnit(11, 10, 'group'),
]

function deps(memberships: readonly string[], forest: readonly OrgUnit[] = FOREST): VaultScopeDeps & { mine: ReturnType<typeof vi.fn> } {
  const mine = vi.fn(async (_userId: string) => memberships)
  return { listOrgUnits: async () => forest, myOrgUnitIds: mine, mine }
}

describe('resolveVaultScope', () => {
  it('it-admin without membership has no unit', async () => {
    const d = deps([])
    const scope = await resolveVaultScope({ userId: 'admin', roles: ['it-admin'] }, d)
    expect(scope.units).toEqual([])
    // the council tree itself is still described: it names no person and no unit of anyone
    expect(scope.councilRootId).toBe(id(1))
  })

  it('it-admin gets exactly the units they are a member of, nothing more', async () => {
    const scope = await resolveVaultScope({ userId: 'admin', roles: ['it-admin'] }, deps([id(4)]))
    expect(scope.units).toEqual([id(4)])
  })

  it('a member of two units gets exactly those two', async () => {
    const d = deps([id(3), id(2)])
    const scope = await resolveVaultScope({ userId: 'alice', roles: ['member'] }, d)
    expect([...scope.units].toSorted()).toEqual([id(2), id(3)])
    expect(d.mine).toHaveBeenCalledWith('alice')
    expect(scope.councilRootId).toBe(id(1))
    expect(scope.tree.map((u) => u.id).toSorted()).toEqual([id(1), id(2), id(3), id(4)])
    expect(scope.reason).toBeNull()
  })

  it('memberships outside the council tree are dropped', async () => {
    const scope = await resolveVaultScope({ userId: 'alice', roles: [] }, deps([id(2), id(10), id(11), id(999)]))
    expect(scope.units).toEqual([id(2)])
  })

  it('a duplicate membership row counts once', async () => {
    const scope = await resolveVaultScope({ userId: 'alice', roles: [] }, deps([id(2), id(2)]))
    expect(scope.units).toEqual([id(2)])
  })

  it('101 memberships inside the tree throw TooManyUnitsError, 100 do not', async () => {
    const many = (count: number): { forest: OrgUnit[]; ids: string[] } => {
      const forest: OrgUnit[] = [orgUnit(1, null, 'council')]
      for (let n = 2; n <= count + 1; n++) forest.push(orgUnit(n, 1, 'committee'))
      return { forest, ids: forest.slice(1).map((u) => u.id) }
    }
    expect(MAX_SCOPE_UNITS).toBe(100)
    const hundred = many(100)
    const ok = await resolveVaultScope({ userId: 'u', roles: [] }, deps(hundred.ids, hundred.forest))
    expect(ok.units).toHaveLength(100)
    const over = many(101)
    await expect(resolveVaultScope({ userId: 'u', roles: [] }, deps(over.ids, over.forest))).rejects.toBeInstanceOf(TooManyUnitsError)
  })

  it('memberships outside the tree do not count towards the cap', async () => {
    const outside = Array.from({ length: 150 }, (_, i) => orgUnit(1000 + i, 10, 'group'))
    const forest = [...FOREST, ...outside]
    const scope = await resolveVaultScope({ userId: 'u', roles: [] }, deps([id(2), ...outside.map((u) => u.id)], forest))
    expect(scope.units).toEqual([id(2)])
  })

  it("a leaver's unit is gone on the next call", async () => {
    let memberships: readonly string[] = [id(2), id(3)]
    const live: VaultScopeDeps = { listOrgUnits: async () => FOREST, myOrgUnitIds: async () => memberships }
    const before = await resolveVaultScope({ userId: 'alice', roles: [] }, live)
    expect([...before.units].toSorted()).toEqual([id(2), id(3)])
    memberships = [id(3)]
    const after = await resolveVaultScope({ userId: 'alice', roles: [] }, live)
    expect(after.units).toEqual([id(3)])
  })

  it('a customer without a council has no unit and says why', async () => {
    const scope = await resolveVaultScope({ userId: 'u', roles: [] }, deps([id(10), id(11)], [orgUnit(10, null, 'group'), orgUnit(11, 10, 'group')]))
    expect(scope).toEqual({ units: [], tree: [], councilRootId: null, reason: 'no_council' })
  })

  it('a failed kernel read is passed on, never read as an empty scope', async () => {
    const failing: VaultScopeDeps = {
      listOrgUnits: async () => {
        throw new Error('kernel unavailable')
      },
      myOrgUnitIds: async () => [id(2)],
    }
    await expect(resolveVaultScope({ userId: 'u', roles: [] }, failing)).rejects.toThrow('kernel unavailable')
  })
})
