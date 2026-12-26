// @vitest-environment node
// committee-kind-catalog.test.ts -- the unit page names the unit by the label the customer's kind
// catalogue gives its kind ("Fachbereich löschen"), so the loader hands that label to the page.
import { describe, it, expect, vi, afterEach } from 'vitest'

const schema = vi.hoisted(() => ({ loadOrgSchema: vi.fn() }))
vi.mock('$lib/server/governance/org-schema', () => schema)
vi.mock('$lib/server/protocols/protocol-db', () => ({ countPublishedProtocols: async () => 0 }))
vi.mock('$lib/server/governance/org-units-db', () => ({
  listOrgUnitMembers: async () => [],
  isMemberOf: async () => false,
}))
vi.mock('$lib/server/governance/governance-db', () => ({
  listRoles: async () => [],
  listHistory: async () => [],
  getActiveAssignment: async () => null,
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({ getResources: async () => [] }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClient: () => ({ getUser: async () => ({}) }) }))

const { load } = await import('./+page.server')

async function loadFor(kind: string) {
  const event = {
    params: { id: 'ou-1' },
    parent: async () => ({ committee: { id: 'ou-1', name: 'Beispielgruppe', kind, kind_label: null } }),
    locals: { tenant: undefined, auth: async () => ({ user: { id: 'u1', roles: ['council-admin'], groups: [] } }) },
  }
  return (await load(event as never)) as { kindCatalogLabel: string | null }
}

afterEach(() => vi.restoreAllMocks())

describe('committee page loader: the catalogue label of the unit kind', () => {
  it('hands over the label the kind has in the tenant catalogue', async () => {
    schema.loadOrgSchema.mockResolvedValue({ kinds: { group: { key: 'group', label: 'Arbeitskreis' } } })
    expect((await loadFor('group')).kindCatalogLabel).toBe('Arbeitskreis')
  })

  it('is null for a kind the catalogue does not list', async () => {
    schema.loadOrgSchema.mockResolvedValue({ kinds: {} })
    expect((await loadFor('group')).kindCatalogLabel).toBeNull()
  })

  it('a catalogue that cannot be read does not break the page: null, and the failure is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    schema.loadOrgSchema.mockRejectedValue(new Error('catalogue unavailable'))
    expect((await loadFor('group')).kindCatalogLabel).toBeNull()
    expect(warn).toHaveBeenCalled()
  })
})
