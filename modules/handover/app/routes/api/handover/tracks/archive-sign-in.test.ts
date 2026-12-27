// @vitest-environment node
// Archiving a handover track is one way, so it asks the admin for a recent sign-in. The real service runs over
// a fake leaf client.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ client: { archive: vi.fn() } }))
vi.mock('$lib/server/handover/backend/tracks-client', () => ({ tracksClient: h.client }))
vi.mock('$lib/server/handover/access', () => ({
  handoverAccess: { visibleUnitIds: async (u: { roles: string[] }) => ({ admin: u.roles.includes('it-admin'), unitIds: [] }) },
}))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: async () => null }))

import { POST } from './[id]/archive/+server'

const TRACK = '0192f0c4-0000-7000-8000-0000000000a1'
const now = () => Math.floor(Date.now() / 1000)
const post = (roles: string[], signInAt: number) => {
  const user = { id: 'root', roles, loa: 1, authTime: 0, signInAt }
  return POST({ locals: { user, auth: async () => ({ user }) }, params: { id: TRACK } } as never)
}

beforeEach(() => {
  h.client.archive.mockReset().mockResolvedValue({ id: TRACK })
})

describe('POST /api/handover/tracks/[id]/archive', () => {
  it('asks to sign in again when the sign-in is old, and archives nothing', async () => {
    const res = await post(['it-admin', 'member'], now() - 3600)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('SIGN_IN_AGAIN')
    expect(h.client.archive).not.toHaveBeenCalled()
  })

  it('goes ahead right after a sign-in', async () => {
    expect((await post(['it-admin', 'member'], now() - 5)).status).toBe(200)
    expect(h.client.archive).toHaveBeenCalled()
  })

  it('keeps the plain refusal for a person who does not administer handover', async () => {
    const res = await post(['member'], now() - 3600)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'forbidden' })
  })
})
