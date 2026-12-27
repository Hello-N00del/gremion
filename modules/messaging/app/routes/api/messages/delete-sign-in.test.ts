// @vitest-environment node
// Deleting with a chat admin role (room delete, room archive, another person's message) asks for a recent
// sign-in; deleting an own message does not. The routes run for real, the chat side and the database are replaced.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'

const h = vi.hoisted(() => ({
  deleteRoom: vi.fn(),
  archiveRoom: vi.fn(),
  getRoomArchiveMarker: vi.fn(),
  getResource: vi.fn(),
  getEvent: vi.fn(),
  redactEvent: vi.fn(),
  deleteAsModerator: vi.fn(),
}))

vi.mock('$lib/server/messages/admin/room-admin', () => ({
  deleteRoom: h.deleteRoom,
  archiveRoom: h.archiveRoom,
  renameRoom: vi.fn(),
  getRoomArchiveMarker: h.getRoomArchiveMarker,
}))
vi.mock('../messages/rooms/map-room-error', () => ({ mapRoomError: () => new Response(null, { status: 500 }) }))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({ getResource: h.getResource }))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    resolveMatrixCreds: async () => ({ userId: '@me:matrix.test', accessToken: 'token' }),
    matrix: () => ({ getEvent: h.getEvent, redactEvent: h.redactEvent, getPollEndIds: vi.fn(async () => []) }),
  }),
}))
vi.mock('$lib/server/messages/admin/message-moderation', () => ({
  deleteAsModerator: h.deleteAsModerator,
  isMessageType: () => true,
  isRefused: () => false,
}))
vi.mock('$lib/server/messages/files/remove-files', () => ({ removeFiles: vi.fn() }))
vi.mock('$lib/server/messages/poll-actions/state', () => ({ removeAction: vi.fn() }))
vi.mock('$lib/server/messages/polls/remove-poll-ends', () => ({ removePollEnds: vi.fn() }))

const room = await import('./rooms/[roomId]/+server')
const archive = await import('./rooms/[roomId]/archive/+server')
const message = await import('./rooms/[roomId]/messages/[eventId]/+server')

const now = () => Math.floor(Date.now() / 1000)
const person = (roles: Role[], signInAt: number) => ({ id: 'u-admin', roles, loa: 1, authTime: 0, signInAt })
const stale = (role: Role) => person([role], now() - 3600)
const fresh = (role: Role) => person([role], now() - 5)

async function refused(res: Response) {
  expect(res.status).toBe(403)
  expect(((await res.json()) as { code: string }).code).toBe('SIGN_IN_AGAIN')
}

beforeEach(() => {
  vi.clearAllMocks()
  h.getResource.mockResolvedValue({ external_id: '!r:matrix.test' })
  h.getRoomArchiveMarker.mockResolvedValue(null)
  h.deleteRoom.mockResolvedValue(undefined)
  h.archiveRoom.mockResolvedValue('!r:matrix.test')
  h.deleteAsModerator.mockResolvedValue('deleted')
})

const delRoom = (user: unknown) =>
  room.DELETE({ params: { roomId: '!r:matrix.test' }, url: new URL('http://x/?orgUnitId=u1'), locals: { user } } as never)
const archiveIt = (user: unknown) =>
  archive.POST({
    params: { roomId: '!r:matrix.test' },
    request: new Request('http://x', { method: 'POST', body: JSON.stringify({ orgUnitId: 'u1' }) }),
    locals: { user },
  } as never)
const delMessage = (user: unknown) =>
  message.DELETE({
    params: { roomId: '!r:matrix.test', eventId: '$e' },
    request: new Request('http://x', { method: 'DELETE' }),
    locals: { user },
  } as never)

describe('deleting a room', () => {
  it('asks to sign in again when the sign-in is old, and deletes nothing', async () => {
    await refused(await delRoom(stale(Role.ITAdmin)))
    expect(h.deleteRoom).not.toHaveBeenCalled()
  })

  it('goes ahead right after a sign-in', async () => {
    expect((await delRoom(fresh(Role.ITAdmin))).status).toBe(200)
    expect(h.deleteRoom).toHaveBeenCalled()
  })

  it('keeps the plain refusal for a person without the role', async () => {
    const res = await delRoom(stale(Role.Member))
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code?: string }).code).toBeUndefined()
  })
})

describe('archiving a room', () => {
  it('asks to sign in again when the sign-in is old, and archives nothing', async () => {
    await refused(await archiveIt(stale(Role.CouncilAdmin)))
    expect(h.archiveRoom).not.toHaveBeenCalled()
  })

  it('goes ahead right after a sign-in', async () => {
    expect((await archiveIt(fresh(Role.CouncilAdmin))).status).toBe(200)
    expect(h.archiveRoom).toHaveBeenCalled()
  })
})

describe('deleting a message', () => {
  const from = (sender: string) => h.getEvent.mockResolvedValue({ sender, type: 'm.room.message' })

  it("asks an admin to sign in again for another person's message, and removes nothing", async () => {
    from('@other:matrix.test')
    await refused(await delMessage(stale(Role.CouncilAdmin)))
    expect(h.deleteAsModerator).not.toHaveBeenCalled()
    expect(h.redactEvent).not.toHaveBeenCalled()
  })

  it('asks too when the message cannot be seen', async () => {
    h.getEvent.mockResolvedValue(null)
    await refused(await delMessage(stale(Role.CouncilAdmin)))
    expect(h.deleteAsModerator).not.toHaveBeenCalled()
  })

  it("deletes another person's message right after a sign-in", async () => {
    from('@other:matrix.test')
    expect((await delMessage(fresh(Role.CouncilAdmin))).status).toBe(200)
    expect(h.deleteAsModerator).toHaveBeenCalled()
  })

  it('never asks for an own message', async () => {
    from('@me:matrix.test')
    expect((await delMessage(stale(Role.CouncilAdmin))).status).toBe(200)
    expect(h.redactEvent).toHaveBeenCalled()
  })

  it('does not ask for an own message in an archived room either', async () => {
    from('@me:matrix.test')
    h.getRoomArchiveMarker.mockResolvedValue({ org_unit_id: 'u1' })
    expect((await delMessage(stale(Role.CouncilAdmin))).status).toBe(200)
    expect(h.deleteAsModerator).toHaveBeenCalled()
  })

  it('keeps the plain refusal for a member', async () => {
    from('@other:matrix.test')
    const res = await delMessage(stale(Role.Member))
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: string }).error).toBe('forbidden')
  })
})
