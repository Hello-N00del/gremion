// What an ordinary member of a group may do (user management): the change is written by the roster port, which writes the audit entry itself. When it
// says the entry is missing, the answer of the route says so as every other write of this layer does.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ answer: undefined as unknown }))
vi.mock('$lib/server/roster/unit-writer', () => ({ setGroupMemberRole: vi.fn(async () => h.answer) }))
vi.mock('./scope', () => ({
  authorise: async () => null,
  locateUnit: async () => ({ scope: { unit: 'u' }, row: { appUnitId: '00000000-0000-7000-8000-000000000001', orgUnitId: '00000000-0000-7000-8000-000000000002', bodyId: 'b', kindKey: 'group', state: 'active' } }),
}))
vi.mock('./flow', () => ({ refuse: vi.fn() }))
vi.mock('./roles', () => ({ NOT_OFFERED_ROLES: new Set(['initiative_lead']) }))

import { setMemberRoleFlow } from './groups'

async function change(answer: unknown): Promise<{ success: boolean; warnings?: { code: string }[] }> {
  h.answer = answer
  const r = await setMemberRoleFlow('site', { actor: 'a', user: { id: 'a', loa: 2, authTime: 0 } } as never, {} as never, 'u', { memberRoleKey: 'helper' })
  expect(r.status).toBe(200)
  return (await r.json()) as never
}

describe('the audit entry of a member-role change', () => {
  it('not written (as a flag or as a field of the answer): success with the warning audit_failed', async () => {
    for (const answer of [{ audited: false }, false]) {
      expect((await change(answer)).warnings?.map((w) => w.code)).toEqual(['audit_failed'])
    }
  })

  it('written, or a writer that answers nothing: no warning', async () => {
    for (const answer of [{ audited: true }, true, undefined]) {
      expect((await change(answer)).warnings).toBeUndefined()
    }
  })
})
