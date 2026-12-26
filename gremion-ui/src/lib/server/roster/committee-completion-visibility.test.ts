// createCommittee with `completes: true` keeps the row an earlier call wrote. So the request has to ask for the visibility that row has: a form
// that shows "not public" must never complete a committee that is public, and the other way round. No database here; the rest of the completion
// is in committee-completion.integration.test.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, kernelStep: vi.fn(async () => {}) }))

vi.mock('$lib/server/db', () => ({ getDb: () => ({ begin: async (fn: (tx: unknown) => unknown) => fn(async () => (h.row ? [h.row] : [])) }) }))
vi.mock('$lib/server/rollout', () => ({ getRollout: async () => 'kernel' }))
vi.mock('./cutover-lock', async (orig) => ({ ...(await orig<typeof import('./cutover-lock')>()), withRosterWriteLock: async (_tx: unknown, fn: (source: string) => unknown) => fn('kernel'), setRosterWriter: async () => {} }))
vi.mock('./ids', () => ({ rosterRead: async (_o: unknown, fn: (tx: unknown) => unknown) => fn(async () => []), unitIdFor: vi.fn() }))
vi.mock('./write-fence', async (orig) => ({ ...(await orig<typeof import('./write-fence')>()), rosterWrite: h.kernelStep }))

import { createCommittee } from './unit-writer'
import { rosterWriteFailure } from './write-fence'

const ID = '00000000-0000-7000-8000-000000000001'
const data = (visibility: 'all_members' | 'committee_only') => ({
  id: ID, name: 'Vorstand', description: null, parentId: null, kind: 'council', visibility, wantsMatrixRoom: false, wantsNextcloudFolder: false,
})
const complete = (visibility: 'all_members' | 'committee_only') => createCommittee(data(visibility), { completes: true })

beforeEach(() => {
  h.row = { id: ID, name: 'Vorstand', kind: 'council', parent_id: null, visibility: 'all_members' }
  h.kernelStep.mockClear()
})

describe('completing a committee whose creation had an unknown outcome', () => {
  it('goes on when the request asks for the visibility the committee has', async () => {
    await expect(complete('all_members')).resolves.toMatchObject({ id: ID, visibility: 'all_members' })
    expect(h.kernelStep).toHaveBeenCalledOnce()
  })

  it.each([
    ['all_members', 'committee_only'],
    ['committee_only', 'all_members'],
  ] as const)('is refused as a mismatch when the committee is %s and the request says %s', async (has, asks) => {
    h.row = { ...h.row, visibility: has }
    const err = await complete(asks).catch((e: unknown) => e)
    expect(rosterWriteFailure(err)).toMatchObject({ status: 409, body: { code: 'committee_mismatch' } })
    expect(h.kernelStep).not.toHaveBeenCalled()
  })
})
