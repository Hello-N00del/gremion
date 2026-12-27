// The load of the protocol page passes the internal part on only when the answer has the field.
import { describe, it, expect, vi } from 'vitest'

vi.mock('$lib/server/members/address', async (original) => ({
  ...(await original<typeof import('$lib/server/members/address')>()),
  administersMembersOf: async () => false,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnitMembers: async () => [] }))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClient: () => ({ getUser: vi.fn(), listRealmRoleMembers: async () => [] }),
  KcAdminError: class KcAdminError extends Error {},
}))

import { load } from './+page.server'

const COMMITTEE = '11111111-1111-4111-8111-111111111111'
const PROTOCOL = '22222222-2222-4222-8222-222222222222'

async function loaded(extra: Record<string, unknown>): Promise<Record<string, unknown>> {
  const protocol = { id: PROTOCOL, committee_id: COMMITTEE, status: 'published', created_by: 'a', submitted_by: null, approved_by: null }
  const fetch = async (url: string) =>
    new Response(
      JSON.stringify(
        url === `/api/protocols/${PROTOCOL}`
          ? { protocol, attendance: [], resolutions: [], actionItems: [], ...extra }
          : { protocols: [] },
      ),
    )
  return (await load({
    params: { id: COMMITTEE, protocolId: PROTOCOL },
    fetch,
    locals: { user: { id: 'viewer', roles: ['member'] }, tenant: {} },
    parent: async () => ({}),
  } as never)) as Record<string, unknown>
}

describe('protocol page load: the internal part', () => {
  it('hands the page the text, and null where there is none', async () => {
    expect((await loaded({ internalPart: 'intern' })).internalPart).toBe('intern')
    const empty = await loaded({ internalPart: null })
    expect('internalPart' in empty).toBe(true)
    expect(empty.internalPart).toBeNull()
  })

  it('hands on no field when the answer has none', async () => {
    const page = await loaded({})
    expect('internalPart' in page).toBe(false)
    expect('internalPartUnavailable' in page).toBe(false)
  })

  it('hands on that the text cannot be loaded', async () => {
    const page = await loaded({ internalPartUnavailable: true })
    expect(page.internalPartUnavailable).toBe(true)
    expect('internalPart' in page).toBe(false)
  })
})
