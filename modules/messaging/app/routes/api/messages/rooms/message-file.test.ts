// GET /api/messages/rooms/[roomId]/messages/[eventId]/files/[index]: a file of a message, for who has joined
// the room and may read the message. The route and the response run for real; the chat clients are replaced.
// No database, no chat server.
import { error } from '@sveltejs/kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredFile } from '$lib/server/messages/files/file-events'

const h = vi.hoisted(() => ({
  resolveMatrixCreds: vi.fn(),
  isRoomMember: vi.fn(),
  getEvent: vi.fn(),
  downloadMedia: vi.fn(),
}))

vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    resolveMatrixCreds: h.resolveMatrixCreds,
    matrix: () => ({ getEvent: h.getEvent, downloadMedia: h.downloadMedia }),
    synapse: () => ({ isRoomMember: h.isRoomMember }),
  }),
}))
vi.mock('$lib/server/messages/admin/room-admin', () => ({ findUnitIdForRoom: vi.fn() }))
vi.mock('$lib/server/messages/admin/archive-power-levels', () => ({ withBotAdminRetry: vi.fn() }))
vi.mock('$lib/server/messages/matrix-client', () => ({ getMatrixClient: vi.fn() }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: vi.fn() }))

const { GET } = await import('./[roomId]/messages/[eventId]/files/[index]/+server')

const ROOM = '!room1:matrix.test'
const EVENT = '$message1:matrix.test'
const TOKEN = 'token-of-the-caller'
const ME = '@me_40example.org:matrix.test'
const MXC = 'mxc://matrix.test/secretMediaId'

const file = (over: Partial<StoredFile> = {}): StoredFile => ({
  mxc: MXC,
  name: 'Protokoll März.pdf',
  type: 'application/pdf',
  view: 'download',
  ...over,
})
const message = (files: StoredFile[] | undefined, over: Record<string, unknown> = {}) => ({
  sender: '@anna:matrix.test',
  type: 'm.room.message',
  deleted: false,
  ...(files ? { files } : {}),
  ...over,
})

const bytes = () => ({ body: new Response('PDF-BYTES').body!, size: 9, contentType: 'application/pdf' })

// The two shapes a refused chat-server call has in the web app.
const inProcess = (status: number) => new Error(`Matrix GET /_matrix/client/v3/rooms/x/event/y → ${status}: no`)
const fromService = (status: number) =>
  Object.assign(new Error(`[messages-service-client] Leaf returned ${status}: no`), { status })

async function get(
  opts: { index?: string; roomId?: string; signedIn?: boolean; headers?: Record<string, string>; query?: string } = {},
) {
  const { index = '0', roomId = ROOM, signedIn = true, headers = {}, query = '' } = opts
  const url = new URL(`http://localhost/api/messages/rooms/r/messages/e/files/${index}${query}`)
  return (GET as unknown as (event: unknown) => Promise<Response>)({
    locals: { user: signedIn ? { id: 'm-1', roles: [] } : undefined },
    params: { roomId, eventId: EVENT, index },
    request: new Request(url, { headers }),
    url,
  })
}

const refusal = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error]

beforeEach(() => {
  h.resolveMatrixCreds.mockReset().mockResolvedValue({ userId: ME, accessToken: TOKEN })
  h.isRoomMember.mockReset().mockResolvedValue(true)
  h.getEvent.mockReset().mockResolvedValue(message([file()]))
  h.downloadMedia.mockReset().mockImplementation(async () => bytes())
  vi.restoreAllMocks()
})

describe('GET a file of a message', () => {
  it('serves the file of a message to a member, read with the caller’s own token', async () => {
    const res = await get()

    expect([res.status, await res.text()]).toEqual([200, 'PDF-BYTES'])
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Content-Disposition')).toBe("attachment; filename*=UTF-8''Protokoll%20M%C3%A4rz.pdf")
    expect(h.isRoomMember).toHaveBeenCalledWith(ROOM, ME)
    expect(h.getEvent).toHaveBeenCalledWith(TOKEN, ROOM, EVENT)
    expect(h.downloadMedia).toHaveBeenCalledWith(MXC)
  })

  it('serves the file at the place asked for, the last of twenty among them', async () => {
    const files = Array.from({ length: 20 }, (_, n) => file({ mxc: `mxc://matrix.test/m${n}`, name: `f${n}.pdf` }))
    h.getEvent.mockResolvedValue(message(files))

    const res = await get({ index: '19' })

    expect(res.headers.get('Content-Disposition')).toContain('f19.pdf')
    expect(h.downloadMedia).toHaveBeenCalledWith('mxc://matrix.test/m19')
  })

  it('takes the address from the message only, never from the request', async () => {
    await get({ query: '?mxc=mxc%3A%2F%2Fmatrix.test%2Fother', headers: { 'X-Mxc': 'mxc://matrix.test/other' } })

    expect(h.downloadMedia).toHaveBeenCalledTimes(1)
    expect(h.downloadMedia).toHaveBeenCalledWith(MXC)
  })

  it('gives a part of the file when asked for one', async () => {
    const res = await get({ headers: { Range: 'bytes=4-' } })

    expect([res.status, res.headers.get('Content-Range'), await res.text()]).toEqual([206, 'bytes 4-8/9', 'BYTES'])
  })

  it('is 401 without a session and asks nothing', async () => {
    expect(await refusal(await get({ signedIn: false }))).toEqual([401, 'Unauthenticated'])
    expect(h.resolveMatrixCreds).not.toHaveBeenCalled()
  })

  it.each([
    ['refuses the sign-in', () => h.resolveMatrixCreds.mockRejectedValue(catchError(403))],
    ['has no chat id', () => h.resolveMatrixCreds.mockResolvedValue({ userId: '', accessToken: TOKEN })],
    ['has no token', () => h.resolveMatrixCreds.mockResolvedValue({ userId: ME, accessToken: '' })],
  ])('is 503 when the chat server %s', async (_name, arrange) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    arrange()

    expect(await refusal(await get())).toEqual([503, 'chat_unavailable'])
    expect(h.getEvent).not.toHaveBeenCalled()
    expect(h.downloadMedia).not.toHaveBeenCalled()
  })

  it('is 403 for who is not in the room: the message is not read and nothing is downloaded', async () => {
    h.isRoomMember.mockResolvedValue(false)

    expect(await refusal(await get())).toEqual([403, 'forbidden'])
    expect(h.getEvent).not.toHaveBeenCalled()
    expect(h.downloadMedia).not.toHaveBeenCalled()
  })

  it('a non-member learns nothing about the index either', async () => {
    h.isRoomMember.mockResolvedValue(false)

    expect(await refusal(await get({ index: '99' }))).toEqual([403, 'forbidden'])
  })

  it.each(['20', '99', '-1', '1.5', '01', 'a', '', ' 1', '1e1', '0x1'])('is 404 for the index %j without reading the message', async (index) => {
    expect(await refusal(await get({ index }))).toEqual([404, 'not_found'])
    expect(h.getEvent).not.toHaveBeenCalled()
    expect(h.downloadMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['in-process', inProcess(403)],
    ['service', fromService(403)],
  ])('is 403 when the chat server refuses the read of the message (%s)', async (_name, err) => {
    h.getEvent.mockRejectedValue(err)

    expect(await refusal(await get())).toEqual([403, 'forbidden'])
    expect(h.downloadMedia).not.toHaveBeenCalled()
  })

  it('a message of another room is not found through this one, and nothing is downloaded', async () => {
    // The chat server knows an event only in its own room.
    h.getEvent.mockImplementation(async (_token: string, roomId: string) => (roomId === ROOM ? message([file()]) : null))
    const other = '!other:matrix.test'

    expect(await refusal(await get({ roomId: other }))).toEqual([404, 'not_found'])
    expect(h.isRoomMember).toHaveBeenCalledWith(other, ME)
    expect(h.getEvent).toHaveBeenCalledWith(TOKEN, other, EVENT)
    expect(h.downloadMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['there is no such event', null],
    ['the message is deleted', message(undefined, { deleted: true })],
    ['the message is deleted and still lists files', message([file()], { deleted: true })],
    ['the message has no files', message(undefined)],
    ['the event is no message', message([file()], { type: 'org.example.note' })],
    ['the message has no file at this place', message([])],
    ['the file has no address that can be read', message([file({ mxc: null, view: 'unavailable' })])],
  ])('is 404 when %s', async (_name, event) => {
    h.getEvent.mockResolvedValue(event)

    expect(await refusal(await get())).toEqual([404, 'not_found'])
    expect(h.downloadMedia).not.toHaveBeenCalled()
  })

  it('answers 304 to our tag without downloading, after the same checks', async () => {
    const tag = (await get()).headers.get('ETag')!
    h.downloadMedia.mockClear()
    h.getEvent.mockClear()

    const res = await get({ headers: { 'If-None-Match': tag } })

    expect([res.status, res.headers.get('ETag')]).toEqual([304, tag])
    expect(h.getEvent).toHaveBeenCalledWith(TOKEN, ROOM, EVENT)
    expect(h.downloadMedia).not.toHaveBeenCalled()
  })

  it.each([
    ['the caller left the room', () => h.isRoomMember.mockResolvedValue(false), 403],
    ['the message was deleted', () => h.getEvent.mockResolvedValue(message(undefined, { deleted: true })), 404],
  ])('answers no 304 once %s', async (_name, arrange, status) => {
    const tag = (await get()).headers.get('ETag')!
    arrange()

    expect((await get({ headers: { 'If-None-Match': tag } })).status).toBe(status)
  })

  it('is 404 file_gone when the chat server no longer has the file', async () => {
    h.downloadMedia.mockResolvedValue(null)

    expect(await refusal(await get())).toEqual([404, 'file_gone'])
  })

  it.each(['mxc://elsewhere.test/a', 'mxc://matrix.test.evil/a', 'mxc://matrix.tes/a'])(
    'is 404 file_gone for the address %s of another server, without asking for it',
    async (mxc) => {
      const tag = (await get()).headers.get('ETag')!
      h.downloadMedia.mockClear()
      h.getEvent.mockResolvedValue(message([file({ mxc })]))

      expect(await refusal(await get())).toEqual([404, 'file_gone'])
      expect(await refusal(await get({ headers: { 'If-None-Match': tag } }))).toEqual([404, 'file_gone'])
      expect(h.downloadMedia).not.toHaveBeenCalled()
    },
  )

  it('serves a file of a server name with a port', async () => {
    h.resolveMatrixCreds.mockResolvedValue({ userId: '@u:matrix.test:8448', accessToken: TOKEN })
    h.getEvent.mockResolvedValue(message([file({ mxc: 'mxc://matrix.test:8448/a' })]))

    expect((await get()).status).toBe(200)
    expect(h.downloadMedia).toHaveBeenCalledWith('mxc://matrix.test:8448/a')
  })

  it.each([
    ['reading the message', () => h.getEvent.mockRejectedValue(inProcess(500))],
    ['the download', () => h.downloadMedia.mockRejectedValue(new Error(`no ${MXC} for ${ME}`))],
    ['the download through the service', () => h.downloadMedia.mockRejectedValue(fromService(502))],
    ['the membership check', () => h.isRoomMember.mockRejectedValue(new Error(`no members of ${ROOM}`))],
  ])('is 503 when %s fails, and the log names no person, file or address', async (_name, arrange) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    arrange()

    expect(await refusal(await get())).toEqual([503, 'chat_unavailable'])
    const logged = JSON.stringify(log.mock.calls)
    expect(log).toHaveBeenCalledTimes(1)
    for (const secret of [MXC, 'secretMediaId', ME, ROOM, EVENT, 'Protokoll', TOKEN]) expect(logged).not.toContain(secret)
  })
})

/** A refusal thrown by the sign-in, as SvelteKit's error() makes it. */
function catchError(status: number): unknown {
  try {
    error(status, 'Chat is not available for you.')
  } catch (err) {
    return err
  }
}
