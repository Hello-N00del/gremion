// The kind word under a unit in the tree: the seeded default vocabulary is shown in the language of the request;
// a word the customer chose (a unit's own label or an edited catalogue label) is the organisation's own and stays.
import { describe, expect, it, vi } from 'vitest'
import { inLocale } from '$lib/i18n/in-locale.testkit'
import type { OrgTreeNode } from '$lib/server/governance/org-units-db'

const { mockBuildOrgTree } = vi.hoisted(() => ({ mockBuildOrgTree: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ buildOrgTree: mockBuildOrgTree }))
vi.mock('$lib/server/modules/runtime-registry', () => ({ getDataProvider: () => undefined }))

import { load } from './+page.server'

const node = (id: string, kind: string, kindLabel: string | null, friendly: string): OrgTreeNode =>
  ({
    ou: { id, name: `Einheit ${id}`, description: null, kind, kind_label: kindLabel, authority: 'deciding', wants_matrix_room: false, wants_nextcloud_folder: false },
    kind_friendly: friendly,
    child_term: null,
    member_count: 0,
    rollup_count: 0,
    children: [],
  }) as unknown as OrgTreeNode

async function kinds(locale: 'de' | 'en'): Promise<string[]> {
  mockBuildOrgTree.mockResolvedValue([
    node('a', 'council', null, 'Gremium'),
    node('b', 'committee', null, 'Referat'),
    node('c', 'group', null, 'Gruppe'),
    node('d', 'committee', 'Fachschaft', 'Fachschaft'),
    node('e', 'council', null, 'Gemeinderat'),
  ])
  const out = (await inLocale(locale, () => load({ locals: { user: { roles: [] } } } as never))) as { tree: Array<{ kind_friendly: string }> }
  return out.tree.map((n) => n.kind_friendly)
}

describe('the kind word in the committees tree', () => {
  it('stays the seeded German vocabulary in German', async () => {
    expect(await kinds('de')).toEqual(['Gremium', 'Referat', 'Gruppe', 'Fachschaft', 'Gemeinderat'])
  })
  it('reads the seeded default vocabulary in English and keeps the words the organisation chose', async () => {
    expect(await kinds('en')).toEqual(['Committee', 'Department', 'Group', 'Fachschaft', 'Gemeinderat'])
  })
})
