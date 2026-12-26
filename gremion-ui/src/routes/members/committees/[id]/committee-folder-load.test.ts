// @vitest-environment node
// What the committee page loader asks before it offers a files folder: whether the person manages the structure (the council role while the roster is
// kept in the app, the right in this committee on the kernel roster) and the ledger rows of the committee.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  controls: null as null | { editRoster: boolean; editRoles: boolean; editStructure: boolean },
  resources: [] as Array<{ subsystem: string; status: string; external_id: string | null }>,
  offer: vi.fn(),
  count: vi.fn(),
}))

vi.mock('$lib/server/governance/committee-folder', () => ({ folderOffer: h.offer }))
vi.mock('../roster-controls.server', () => ({ rosterControls: async () => h.controls, structureManaged: async () => [] }))
vi.mock('$lib/server/governance/org-schema', () => ({ loadOrgSchema: async () => ({ kinds: {} }) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnitMembers: async () => [], listOrgUnits: async () => [], isMemberOf: async () => false }))
vi.mock('$lib/server/governance/governance-db', () => ({ listRoles: async () => [], listHistory: async () => [], getActiveAssignment: async () => null }))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({ getResources: async () => h.resources }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => ({ getUser: async () => ({}) }) }))
vi.mock('$lib/server/members-admin/terms', () => ({ groupMemberSetting: async () => null }))
vi.mock('$lib/server/protocols/protocol-db', () => ({ countPublishedProtocols: h.count }))

const { load } = await import('./+page.server')

const committee = { id: 'ou-1', name: 'Vorstand', wants_nextcloud_folder: false }
const locals = (roles: string[]) => ({ tenant: undefined, auth: async () => ({ user: { id: 'u1', roles, groups: [] } }) })
const loadAs = async (roles: string[]) =>
  (await load({ params: { id: 'ou-1' }, parent: async () => ({ committee }), locals: locals(roles) } as never)) as { folder?: string }

beforeEach(() => {
  h.controls = null
  h.resources = [{ subsystem: 'keycloak', status: 'ok', external_id: 'kc1' }]
  h.offer.mockReset().mockResolvedValue('offer')
  h.count.mockReset().mockResolvedValue(3)
})

describe('committee page loader: the files folder', () => {
  it('asks with the ledger rows and passes the answer on', async () => {
    expect((await loadAs(['council-admin'])).folder).toBe('offer')
    expect(h.offer).toHaveBeenCalledWith(expect.anything(), committee, h.resources, true)
  })

  it('leaves the field away where there is nothing to offer', async () => {
    h.offer.mockResolvedValue(undefined)
    expect(await loadAs(['council-admin'])).not.toHaveProperty('folder')
  })

  it('the council role decides while the roster is kept in the app', async () => {
    await loadAs(['member'])
    expect(h.offer).toHaveBeenLastCalledWith(expect.anything(), committee, h.resources, false)
  })

  it('the right in this committee decides on the kernel roster, whatever the role', async () => {
    h.controls = { editRoster: false, editRoles: false, editStructure: true }
    await loadAs(['member'])
    expect(h.offer).toHaveBeenLastCalledWith(expect.anything(), committee, h.resources, true)
    h.controls = { editRoster: true, editRoles: false, editStructure: false }
    await loadAs(['council-admin'])
    expect(h.offer).toHaveBeenLastCalledWith(expect.anything(), committee, h.resources, false)
  })
})

// The edit dialog says how many published minutes a change of the visibility reaches.
describe('committee page loader: the number of published minutes', () => {
  const counted = async (roles: string[]) => (await loadAs(roles)) as { publishedMinutes?: number }

  it('is counted for this committee for a person who may edit it', async () => {
    expect((await counted(['council-admin'])).publishedMinutes).toBe(3)
    expect(h.count).toHaveBeenCalledWith('ou-1')
    h.controls = { editRoster: false, editRoles: false, editStructure: true }
    expect((await counted(['member'])).publishedMinutes).toBe(3)
  })

  it('is neither counted nor sent for anybody else', async () => {
    expect(await counted(['member'])).not.toHaveProperty('publishedMinutes')
    h.controls = { editRoster: true, editRoles: true, editStructure: false }
    expect(await counted(['council-admin'])).not.toHaveProperty('publishedMinutes')
    expect(h.count).not.toHaveBeenCalled()
  })
})
