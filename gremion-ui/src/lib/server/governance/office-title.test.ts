// @vitest-environment node
// Office titles that carry module groups for the whole customer are given out by customer-wide role managers only, once the roster is in the
// kernel model.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ source: 'kernel' as 'app' | 'kernel', reads: 0 }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({}) }))
vi.mock('$lib/server/rollout', () => ({
  getRolloutFresh: async () => {
    h.reads++
    return h.source
  },
}))
vi.mock('$lib/server/modules/runtime-registry', () => ({ resolveRoleGroupGrants: (name: string) => (name === 'Mapped Title' ? ['ref-example'] : []) }))

import { assertOfficeTitleAllowed } from './office-title'

beforeEach(() => {
  h.source = 'kernel'
  h.reads = 0
})

describe('assertOfficeTitleAllowed', () => {
  it('refuses a mapped title from a caller who does not manage roles for the whole customer (office_title_reserved, 422)', async () => {
    await expect(assertOfficeTitleAllowed('Mapped Title', false)).rejects.toMatchObject({ name: 'RosterPortError', code: 'office_title_reserved', status: 422 })
  })

  it('judges the title as it will be stored (surrounding spaces do not count)', async () => {
    await expect(assertOfficeTitleAllowed('  Mapped Title ', false)).rejects.toMatchObject({ code: 'office_title_reserved' })
  })

  it('allows it to a customer-wide role manager, and allows any other title to everybody', async () => {
    await expect(assertOfficeTitleAllowed('Mapped Title', true)).resolves.toBeUndefined()
    await expect(assertOfficeTitleAllowed('Protokoll', false)).resolves.toBeUndefined()
    expect(h.reads).toBe(0)
  })

  it('changes nothing while the roster is in the app', async () => {
    h.source = 'app'
    await expect(assertOfficeTitleAllowed('Mapped Title', false)).resolves.toBeUndefined()
  })
})
