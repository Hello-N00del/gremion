import { describe, it, expect, vi, beforeEach } from 'vitest'

// POST /api/protocols/[id]/withdraw: a submitted protocol goes back to a draft.
//   - the person who submitted it, and an admin, may withdraw it
//   - a different member may not
//   - only a submitted protocol can be withdrawn
//   - the write is the single guarded statement of withdrawSubmission (it clears the submitter)
//   - the answer carries the record only for somebody who may read the draft it becomes

const h = vi.hoisted(() => ({
  getProtocol: vi.fn(), withdraw: vi.fn(), isAdmin: vi.fn(), isMemberOf: vi.fn(),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: vi.fn(async (id: string) => ({ id, visibility: 'all_members' })),
  isMemberOf: h.isMemberOf,
  getOrgUnitIdsForUser: vi.fn(),
}))
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: h.getProtocol, withdrawSubmission: h.withdraw,
}))
vi.mock('$lib/auth', () => ({ hasRole: h.isAdmin, Role: { CouncilAdmin: 'council-admin' } }))

import { POST } from './+server'

const submitted = {
  id: 'p1', committee_id: 'c1', title: 'VV', meeting_date: '2026-04-16', status: 'submitted',
  created_by: 'author', submitted_by: 'submitter',
}
const ev = (userId: string) => ({
  locals: { user: { id: userId, roles: [] } },
  params: { id: '123e4567-e89b-12d3-a456-426614174001' },
}) as unknown as Parameters<typeof POST>[0]

async function statusOf(userId: string): Promise<number> {
  try {
    return (await POST(ev(userId))).status
  } catch (e) {
    return (e as { status?: number }).status ?? 500
  }
}

describe('POST /api/protocols/[id]/withdraw', () => {
  beforeEach(() => {
    Object.values(h).forEach((m) => m.mockReset())
    h.isAdmin.mockReturnValue(false)
    h.isMemberOf.mockResolvedValue(true)
    h.getProtocol.mockResolvedValue(submitted)
    h.withdraw.mockResolvedValue({ ...submitted, status: 'draft', submitted_by: null, submitted_at: null })
  })

  it('lets the person who submitted it withdraw it, and returns the draft', async () => {
    const res = await POST(ev('submitter'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { protocol: { status: string; submitted_by: string | null } }
    expect(body.protocol.status).toBe('draft')
    expect(body.protocol.submitted_by).toBeNull()
    expect(h.withdraw).toHaveBeenCalledWith('p1', 'submitter')
  })

  it('gives a submitter who is no longer on the roster the new state and nothing of the record', async () => {
    h.isMemberOf.mockResolvedValue(false)
    h.withdraw.mockResolvedValue({ ...submitted, status: 'draft', submitted_by: null, body_html: '<p>internal</p>' })
    const res = await POST(ev('submitter'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ protocol: { id: 'p1', status: 'draft' } })
    expect(h.withdraw).toHaveBeenCalledWith('p1', 'submitter')
  })

  it('answers with the state alone when the roster cannot be read after the withdrawal', async () => {
    h.isMemberOf.mockRejectedValue(new Error('down'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await POST(ev('submitter'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ protocol: { id: 'p1', status: 'draft' } })
    logged.mockRestore()
  })

  it('lets an admin withdraw a protocol somebody else submitted', async () => {
    h.isAdmin.mockReturnValue(true)
    expect(await statusOf('admin2')).toBe(200)
    expect(h.withdraw).toHaveBeenCalledWith('p1', 'admin2')
  })

  it('refuses a different member, before the state is looked at', async () => {
    expect(await statusOf('other-member')).toBe(403)
    expect(h.withdraw).not.toHaveBeenCalled()
  })

  it('refuses the person who only created the protocol, when somebody else submitted it', async () => {
    expect(await statusOf('author')).toBe(403)
    expect(h.withdraw).not.toHaveBeenCalled()
  })

  it('refuses a draft (400) and a published protocol (403)', async () => {
    h.getProtocol.mockResolvedValue({ ...submitted, status: 'draft', submitted_by: null })
    h.isAdmin.mockReturnValue(true)
    expect(await statusOf('admin')).toBe(400)
    h.getProtocol.mockResolvedValue({ ...submitted, status: 'published' })
    expect(await statusOf('admin')).toBe(403)
    expect(h.withdraw).not.toHaveBeenCalled()
  })

  it('answers 409 when a publish won the race (the guarded statement matched no row)', async () => {
    h.withdraw.mockResolvedValue(null)
    expect(await statusOf('submitter')).toBe(409)
  })

  it('answers 404 for an admin when the protocol does not exist, 403 for an outsider', async () => {
    h.getProtocol.mockResolvedValue(null)
    h.isAdmin.mockReturnValue(true)
    expect(await statusOf('a')).toBe(404)
    h.isAdmin.mockReturnValue(false)
    expect(await statusOf('a')).toBe(403)
  })
})
