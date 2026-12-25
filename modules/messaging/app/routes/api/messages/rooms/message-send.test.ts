// @vitest-environment node
// POST /api/messages/rooms/[roomId]/messages: a plain text, with and without the key of a message that may be sent
// again. The chat server is a mocked backend.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chat = vi.hoisted(() => ({ sendMessage: vi.fn(), getMatrixToken: vi.fn() }))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({ matrix: () => chat }),
}))
vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => 'default',
  getTenant: () => ({ id: 'default', slug: 'default' }),
}))
vi.mock('$lib/server/db', () => ({ getDb: vi.fn() }))

const { POST } = await import('./[roomId]/messages/+server')

const ROOM = '!room1:matrix.test'
const SEND_ID = '11111111-2222-4333-8444-555555555555'
const KEY = /^[0-9a-f]{64}$/

async function send(body: unknown) {
  const request = new Request('http://localhost/api/messages/rooms/r/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer kc-jwt' },
    body: JSON.stringify(body),
  })
  const response = await POST({ locals: { user: { id: 'anna' } }, params: { roomId: ROOM }, request } as never)
  return { status: response.status, body: (await response.json()) as unknown, response }
}
const key = (nth: number) => chat.sendMessage.mock.calls[nth]![3] as string | undefined
const firstTry = (nth: number) => chat.sendMessage.mock.calls[nth]![4] as boolean | undefined

beforeEach(() => {
  chat.sendMessage.mockReset().mockResolvedValue('$sent')
  chat.getMatrixToken.mockReset().mockResolvedValue('mx-token')
})
afterEach(() => vi.restoreAllMocks())

describe('a plain text', () => {
  it('goes out without a key when the request has none, so that two equal texts are two messages', async () => {
    const answer = await send({ body: 'yes' })

    expect([answer.status, answer.body]).toEqual([200, { success: true, data: { eventId: '$sent' } }])
    expect(chat.sendMessage.mock.calls[0]!.slice(0, 3)).toEqual(['mx-token', ROOM, { msgtype: 'm.text', body: 'yes' }])
    expect(key(0)).toBeUndefined()
  })

  it('goes out with the same key for the same send id and text', async () => {
    await send({ body: 'yes', sendId: SEND_ID })
    await send({ body: 'yes', sendId: SEND_ID })

    expect(key(0)).toMatch(KEY)
    expect(key(1)).toBe(key(0))
    expect(chat.sendMessage.mock.calls[0]![2]).toEqual({ msgtype: 'm.text', body: 'yes' })
  })

  it('tells the chat client about a first try, and gives the repeat of it the same key', async () => {
    await send({ body: 'yes', sendId: SEND_ID, firstTry: true })
    await send({ body: 'yes', sendId: SEND_ID })

    expect([firstTry(0), firstTry(1)]).toEqual([true, undefined])
    expect(key(1)).toBe(key(0))
  })

  it.each([
    ['another text', { body: 'no', sendId: SEND_ID }],
    ['another send id', { body: 'yes', sendId: '99999999-2222-4333-8444-555555555555' }],
  ])('goes out with another key for %s', async (_what, next) => {
    await send({ body: 'yes', sendId: SEND_ID })
    await send(next)

    expect(key(1)).not.toBe(key(0))
  })

  it('is not sent for a send id that is none', async () => {
    await expect(send({ body: 'yes', sendId: 'again' })).rejects.toMatchObject({ status: 422 })

    expect(chat.sendMessage).not.toHaveBeenCalled()
  })

  it.each<[string, unknown, number, string]>([
    ['a refusal of the chat server', new Error('Matrix PUT /_matrix/client/v3/rooms/x/send/t/1 → 403: no'), 403, 'forbidden'],
    ['a refusal through the service', Object.assign(new Error('Leaf returned 403'), { status: 403 }), 403, 'forbidden'],
    ['a rate limit', new Error('Matrix PUT /_matrix/client/v3/rooms/x/send/t/1 → 429: no'), 429, 'rate_limited'],
  ])('answers %s with its code, so that the page does not take it for a lost answer', async (_what, failure, status, code) => {
    chat.sendMessage.mockRejectedValue(failure)

    const answer = await send({ body: 'yes', sendId: SEND_ID })

    expect([answer.status, answer.body]).toEqual([status, { success: false, error: code }])
  })

  it('answers any other failure with 503 and logs the status alone', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    chat.sendMessage.mockRejectedValue(new Error('Matrix GET /_matrix/client/v3/rooms/x/messages?filter=@anna → 500: secret words'))

    const answer = await send({ body: 'secret words', sendId: SEND_ID })

    expect([answer.status, answer.body]).toEqual([503, { success: false, error: 'chat_unavailable' }])
    expect(log).toHaveBeenCalled()
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/anna|filter|secret words|_matrix/)
  })
})
