// TEMPORARY, never merged: the stand-ins of the files import proof, for what the job does not run: the tenant
// context of a web request, the two reads of the governance database and the account list of the identity
// service. Everything between the route handlers and Nextcloud is the app's own, the storage limit included.
import { vi } from 'vitest'
import { TENANT_ID, world } from './files-import-harness'

vi.mock('$lib/server/tenant/context', async (importOriginal) => {
  const context = () => ({ id: TENANT_ID, slug: 'proof', issuer: process.env.PROOF_ISSUER, services: {} })
  return {
    ...(await importOriginal<object>()),
    getTenant: context,
    requireTenant: context,
    getTenantOrNull: context,
    currentTenantId: () => TENANT_ID
  }
})

vi.mock('$lib/server/governance/org-units-db', async (importOriginal) => {
  const rows = () => world.units.map((u) => ({ id: u.id, name: u.name, wants_nextcloud_folder: true }))
  return {
    ...(await importOriginal<object>()),
    listOrgUnits: async () => rows(),
    getOrgUnit: async (id: string) => rows().find((u) => u.id === id) ?? null
  }
})

vi.mock('$lib/server/governance/provisioning/ledger', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getResource: async (unitId: string) => {
    const unit = world.units.find((u) => u.id === unitId)
    return unit ? { external_id: unit.externalId } : null
  }
}))

vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({
    listUsers: async ({ first = 0, max = 500 }: { first?: number; max?: number }) => world.people.slice(first, first + max)
  })
}))
