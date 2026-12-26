// @vitest-environment node
// committee-namesakes.test.ts -- two people with the same name on the committee page: the roster rows, the office holders and the choice of who
// gets an office all show the same short mark (members/person-mark.ts), the one the person search of this committee shows too.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { personMark } from '$lib/server/members/person-mark'

const h = vi.hoisted(() => ({
  kernel: true,
  members: [] as { id: string; user_keycloak_id: string }[],
  holder: null as string | null,
  directory: {} as Record<string, { firstName?: string; lastName?: string; username: string }>,
}))

vi.mock('$lib/server/governance/org-schema', () => ({ loadOrgSchema: async () => ({ kinds: {} }) }))
vi.mock('$lib/server/protocols/protocol-db', () => ({ countPublishedProtocols: async () => 0 }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnitMembers: async () => h.members, isMemberOf: async () => true }))
vi.mock('$lib/server/governance/governance-db', () => ({
  listRoles: async () => [{ id: 'r-1', name: 'Vorsitz' }],
  listHistory: async () => [],
  getActiveAssignment: async () => (h.holder === null ? null : { id: 'a-1', user_keycloak_id: h.holder }),
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({ getResources: async () => [] }))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClient: () => ({
    getUser: async (id: string) => {
      const user = h.directory[id]
      if (!user) throw new Error('unknown user')
      return user
    },
  }),
}))
vi.mock('../roster-controls.server', () => ({ rosterControls: async () => (h.kernel ? { editRoster: true, editRoles: false } : null) }))

import { m } from '$lib/i18n/paraglide/messages.js'
import { load } from './+page.server'

type Loaded = {
  members: { user_keycloak_id: string; displayName: string }[]
  roles: { currentAssignment: { displayName: string } | null }[]
}
const run = async () =>
  (await load({
    params: { id: 'ou-1' },
    parent: async () => ({ committee: { id: 'ou-1', name: 'Vorstand' } }),
    locals: { tenant: undefined, auth: async () => ({ user: { id: 'admin', roles: ['council-admin'], groups: [] } }) },
  } as never)) as unknown as Loaded

const member = (id: string) => ({ id: `m-${id}`, user_keycloak_id: id })
const ada = (username: string) => ({ firstName: 'Ada', lastName: 'Example', username })

beforeEach(() => {
  h.kernel = true
  h.directory = { 'id-1': ada('ada1'), 'id-2': ada('ada2'), 'id-3': { firstName: 'Grace', lastName: 'Sample', username: 'grace' } }
  h.members = ['id-1', 'id-2', 'id-3'].map(member)
  h.holder = 'id-2'
})

describe('namesakes on the committee page', () => {
  it('are told apart in the roster and at the office they hold', async () => {
    const data = await run()
    expect(data.members.map((x) => x.displayName)).toEqual([`Ada Example (${personMark('id-1')})`, `Ada Example (${personMark('id-2')})`, 'Grace Sample'])
    expect(data.roles[0]!.currentAssignment!.displayName).toBe(`Ada Example (${personMark('id-2')})`)
  })

  it('an office holder who is no member and shares a name with one is told apart too', async () => {
    h.members = [member('id-1')]
    const data = await run()
    expect(data.members[0]!.displayName).toBe(`Ada Example (${personMark('id-1')})`)
    expect(data.roles[0]!.currentAssignment!.displayName).toBe(`Ada Example (${personMark('id-2')})`)
  })

  // the text that stands in for a name the directory did not answer is no name: two of them are no namesakes
  it.each([true, false])('accounts that cannot be read are not marked (roster in the kernel: %s)', async (kernel) => {
    h.kernel = kernel
    h.members = ['gone-1', 'gone-2'].map(member)
    h.holder = null
    const data = await run()
    expect(data.members.map((x) => x.displayName)).toEqual(kernel ? Array(2).fill(m['members.admin.committee.person_unknown']()) : ['gone-1', 'gone-2'])
  })
})

describe('an account without a name whose user name is an address', () => {
  const shownTo = async (roles: string[]) => {
    h.directory['id-1'] = { username: 'x.person@example.org' }
    h.members = [member('id-1')]
    h.holder = 'id-1'
    const data = (await load({
      params: { id: 'ou-1' },
      parent: async () => ({ committee: { id: 'ou-1', name: 'Vorstand' } }),
      locals: { tenant: undefined, auth: async () => ({ user: { id: 'reader', roles, groups: [] } }) },
    } as never)) as unknown as Loaded
    return data
  }

  it('is shown to an ordinary member by its mark, the address nowhere', async () => {
    const data = await shownTo(['member'])
    expect(data.members[0]!.displayName).toBe(personMark('id-1'))
    expect(data.roles[0]!.currentAssignment!.displayName).toBe(personMark('id-1'))
    expect(JSON.stringify(data)).not.toContain('x.person@example.org')
  })

  it('keeps the user name for a council admin', async () => {
    expect((await shownTo(['council-admin'])).members[0]!.displayName).toBe('x.person@example.org')
  })
})
