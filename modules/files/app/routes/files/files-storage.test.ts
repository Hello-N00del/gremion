// @vitest-environment node
// The storage figure of the files page: administrators get it, members do not, and the page never waits for it.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { overview } = vi.hoisted(() => ({ overview: vi.fn() }))
vi.mock('$lib/server/files/storage-limit', () => ({ storageOverview: overview }))
vi.mock('$lib/server/governance/org-units-db', () => ({ listOrgUnits: async () => [], getOrgUnitIdsForUser: async () => [] }))

import { load } from './+page.server'

const FIGURE = { usedBytes: 7, limitBytes: 100, personalFoldersMissing: false }
const run = (roles: string[] | null) =>
  (load as unknown as (e: unknown) => Promise<{ storage: Promise<typeof FIGURE> | null }>)({
    locals: { auth: async () => (roles === null ? null : { user: { id: 'u1', roles, groups: [] } }) },
    url: new URL('http://localhost/files'),
  })

beforeEach(() => {
  overview.mockReset().mockResolvedValue(FIGURE)
})

describe('GET /files loader: the storage figure', () => {
  for (const role of ['council-admin', 'it-admin']) {
    it(`is there for ${role}`, async () => {
      const out = await run([role])
      await expect(out.storage).resolves.toEqual(FIGURE)
    })
  }

  for (const roles of [['member'], ['finance'], ['guest'], null]) {
    it(`is not measured for ${roles === null ? 'nobody signed in' : roles.join()}`, async () => {
      expect((await run(roles)).storage).toBeNull()
      expect(overview).not.toHaveBeenCalled()
    })
  }

  it('does not hold the page while it is measured', async () => {
    overview.mockReturnValue(new Promise(() => undefined))
    const out = await run(['council-admin'])
    expect(out.storage).toBeInstanceOf(Promise)
  })
})
