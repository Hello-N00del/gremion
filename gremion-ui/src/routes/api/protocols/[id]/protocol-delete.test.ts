import { describe, it, expect, vi, beforeEach } from 'vitest'

// DELETE /api/protocols/[id]: a draft goes away, nothing else does.
//   - an admin or the person who created the draft may delete it
//   - a published protocol is refused (403), a submitted one is refused (400) until it is withdrawn
//   - anybody else is refused before the state is looked at
//   - the draft document (ODT) goes with the row, best effort

const h = vi.hoisted(() => ({
  getProtocol: vi.fn(), deleteProtocol: vi.fn(), isAdmin: vi.fn(),
  deleteDraftFile: vi.fn(), port: vi.fn(),
}))
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: h.getProtocol, updateProtocol: vi.fn(), upsertAttendance: vi.fn(),
  listAttendance: vi.fn(), listResolutions: vi.fn(), listActionItems: vi.fn(),
  deleteProtocol: h.deleteProtocol,
}))
vi.mock('$lib/server/protocols/document-port', () => ({
  resolveTenantProtocolDocumentPort: async () => {
    const r = await h.port()
    if (r === 'unavailable') return { kind: 'unavailable' }
    return r ? { kind: 'port', port: r } : { kind: 'off' }
  },
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: vi.fn() }))
vi.mock('$lib/server/governance/visibility', () => ({
  seesAllGovernance: vi.fn(), viewerCanSeeProtocol: vi.fn(),
}))
vi.mock('$lib/auth', () => ({ hasRole: h.isAdmin, Role: { CouncilAdmin: 'council-admin' } }))

import { DELETE } from './+server'
import { ProtocolNotDeletableError } from '$lib/server/protocols/protocol-status-changed'

const draft = {
  id: 'p1', committee_id: 'c1', title: 'VV', meeting_date: '2026-04-16', status: 'draft',
  nextcloud_draft_path: null, created_by: 'author', submitted_by: null,
}
const ev = (userId: string, signedInAgo = 5) => ({
  locals: { user: { id: userId, roles: [], signInAt: Math.floor(Date.now() / 1000) - signedInAgo } },
  params: { id: '123e4567-e89b-12d3-a456-426614174001' },
}) as unknown as Parameters<typeof DELETE>[0]

async function statusOf(userId: string): Promise<number> {
  try {
    return (await DELETE(ev(userId))).status
  } catch (e) {
    return (e as { status?: number }).status ?? 500
  }
}

describe('DELETE /api/protocols/[id]', () => {
  beforeEach(() => {
    Object.values(h).forEach((m) => m.mockReset())
    h.isAdmin.mockReturnValue(false)
    h.getProtocol.mockResolvedValue(draft)
    h.deleteProtocol.mockResolvedValue(undefined)
    h.port.mockReturnValue(undefined)
  })

  it('deletes a draft for an admin', async () => {
    h.isAdmin.mockReturnValue(true)
    expect(await statusOf('someone')).toBe(200)
    // the guard rides in the statement: a draft and nothing else
    expect(h.deleteProtocol).toHaveBeenCalledWith('p1', { draftOnly: true })
  })

  it('deletes a draft for the person who created it, who is not an admin', async () => {
    expect(await statusOf('author')).toBe(200)
    expect(h.deleteProtocol).toHaveBeenCalledOnce()
  })

  it('refuses a published protocol (403) and never reaches the delete', async () => {
    h.isAdmin.mockReturnValue(true)
    h.getProtocol.mockResolvedValue({ ...draft, status: 'published' })
    expect(await statusOf('author')).toBe(403)
    expect(h.deleteProtocol).not.toHaveBeenCalled()
  })

  it('refuses a submitted protocol until it is withdrawn', async () => {
    h.isAdmin.mockReturnValue(true)
    h.getProtocol.mockResolvedValue({ ...draft, status: 'submitted', submitted_by: 'u2' })
    expect(await statusOf('author')).toBe(400)
    expect(h.deleteProtocol).not.toHaveBeenCalled()
  })

  it('refuses somebody who is neither an admin nor the author, whatever the state', async () => {
    expect(await statusOf('stranger')).toBe(403)
    h.getProtocol.mockResolvedValue({ ...draft, status: 'published' })
    expect(await statusOf('stranger')).toBe(403)
    expect(h.deleteProtocol).not.toHaveBeenCalled()
  })

  it('answers 404 for an admin when the protocol does not exist, 403 for an outsider', async () => {
    h.getProtocol.mockResolvedValue(null)
    h.isAdmin.mockReturnValue(true)
    expect(await statusOf('a')).toBe(404)
    h.isAdmin.mockReturnValue(false)
    expect(await statusOf('a')).toBe(403)
  })

  it('answers 409 when the draft was submitted or deleted between the check and the delete', async () => {
    h.isAdmin.mockReturnValue(true)
    h.deleteProtocol.mockRejectedValue(new ProtocolNotDeletableError('p1'))
    expect(await statusOf('a')).toBe(409)
  })

  it('does not call a database failure a change of state: it stays a server error', async () => {
    h.isAdmin.mockReturnValue(true)
    h.deleteProtocol.mockRejectedValue(new Error('connection terminated'))
    expect(await statusOf('a')).toBe(500)
    expect(h.deleteDraftFile).not.toHaveBeenCalled()
  })

  it('removes the draft document after the row, and a failing removal does not fail the delete', async () => {
    h.isAdmin.mockReturnValue(true)
    h.port.mockReturnValue({ deleteDraftFile: h.deleteDraftFile })
    h.getProtocol.mockResolvedValue({ ...draft, nextcloud_draft_path: '/protocols/drafts/p1.odt' })
    h.deleteDraftFile.mockRejectedValue(new Error('nextcloud down'))
    expect(await statusOf('a')).toBe(200)
    expect(h.deleteDraftFile).toHaveBeenCalledWith('/protocols/drafts/p1.odt')
    expect(h.deleteProtocol.mock.invocationCallOrder[0]).toBeLessThan(h.deleteDraftFile.mock.invocationCallOrder[0])
  })

  it('level 1 unreadable: the draft document stays in the shared Nextcloud and a line says so (the delete itself goes through)', async () => {
    h.isAdmin.mockReturnValue(true)
    h.port.mockReturnValue('unavailable')
    h.getProtocol.mockResolvedValue({ ...draft, nextcloud_draft_path: '/protocols/drafts/p1.odt' })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await statusOf('a')).toBe(200)
    expect(h.deleteDraftFile).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('p1'))
    log.mockRestore()
  })
})

describe("DELETE /api/protocols/[id] asks for a recent sign-in for another person's draft", () => {
  beforeEach(() => {
    Object.values(h).forEach((m) => m.mockReset())
    h.isAdmin.mockReturnValue(true)
    h.getProtocol.mockResolvedValue(draft)
    h.deleteProtocol.mockResolvedValue(undefined)
    h.port.mockReturnValue(undefined)
  })

  it.each([
    ["another person's draft", draft],
    ['a draft without a recorded author', { ...draft, created_by: null }],
  ])('%s and an old sign-in: 403 SIGN_IN_AGAIN, nothing deleted', async (_name, protocol) => {
    h.getProtocol.mockResolvedValue(protocol)
    const res = await DELETE(ev('admin', 900))
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe('SIGN_IN_AGAIN')
    expect(h.deleteProtocol).not.toHaveBeenCalled()
  })

  it("another person's draft and a recent sign-in: deleted", async () => {
    expect((await DELETE(ev('admin', 5))).status).toBe(200)
    expect(h.deleteProtocol).toHaveBeenCalledTimes(1)
  })

  it('the own draft is deleted without being asked, however old the sign-in', async () => {
    expect((await DELETE(ev('author', 900))).status).toBe(200)
    expect(h.deleteProtocol).toHaveBeenCalledTimes(1)
  })
})
