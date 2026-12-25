// Whether a message was sent before: the reads are a replaced function.
import { describe, expect, it, vi } from 'vitest'
import { statusOf } from './files/file-response'
import { findSent, SEND_ID } from './send-once'

const ANNA = '@anna:matrix.test'

const event = (id: string, key: string, more: Record<string, unknown> = {}) => ({
  event_id: id,
  sender: ANNA,
  origin_server_ts: Date.now(),
  content: { [SEND_ID]: key },
  ...more,
})
const reading = (...pages: unknown[]) => {
  const read = vi.fn(async (_query: string): Promise<unknown> => ({ chunk: [] }))
  for (const page of pages) read.mockResolvedValueOnce(page)
  return read
}
const queries = (read: ReturnType<typeof reading>) => read.mock.calls.map(([query]) => new URLSearchParams(query))

describe('findSent', () => {
  it('gives the message of this person that carries the key, asked from the newest one', async () => {
    const read = reading({ chunk: [event('$a', 'other'), event('$b', 'key-1')], end: 't1' })

    await expect(findSent(read, ANNA, 'key-1')).resolves.toBe('$b')

    const [query] = queries(read)
    expect([query!.get('dir'), query!.get('limit'), query!.get('from')]).toEqual(['b', '100', null])
    expect(JSON.parse(query!.get('filter')!)).toEqual({ types: ['m.room.message'], senders: [ANNA] })
  })

  it('asks for the events of another type when one is named', async () => {
    const read = reading({ chunk: [event('$p', 'key-1')] })

    await expect(findSent(read, ANNA, 'key-1', 'org.matrix.msc3381.poll.start')).resolves.toBe('$p')

    expect(JSON.parse(queries(read)[0]!.get('filter')!)).toEqual({ types: ['org.matrix.msc3381.poll.start'], senders: [ANNA] })
  })

  it('does not take the key in the message of another sender', async () => {
    const read = reading({ chunk: [event('$a', 'key-1', { sender: '@ben:matrix.test' })] })

    await expect(findSent(read, ANNA, 'key-1')).resolves.toBeNull()
  })

  it('goes on to the next page from the end of the one before', async () => {
    const read = reading({ chunk: [event('$a', 'other')], end: 't1' }, { chunk: [event('$b', 'key-1')] })

    await expect(findSent(read, ANNA, 'key-1')).resolves.toBe('$b')

    expect(queries(read).map((query) => query.get('from'))).toEqual([null, 't1'])
  })

  it('goes on after an empty page that has an end', async () => {
    const read = reading({ chunk: [], end: 't1' }, { chunk: [event('$b', 'key-1')] })

    await expect(findSent(read, ANNA, 'key-1')).resolves.toBe('$b')
  })

  it.each<[what: string, page: () => unknown]>([
    ['there is no end', () => ({ chunk: [event('$a', 'other')] })],
    [
      'the oldest message is older than 65 minutes',
      () => ({ chunk: [event('$a', 'other'), event('$z', 'other', { origin_server_ts: Date.now() - 66 * 60_000 })], end: 't1' }),
    ],
  ])('stops when %s', async (_what, page) => {
    const read = reading(page())

    await expect(findSent(read, ANNA, 'key-1')).resolves.toBeNull()

    expect(read).toHaveBeenCalledOnce()
  })

  it('goes on while the oldest message is 64 minutes old', async () => {
    const read = reading({ chunk: [event('$a', 'other', { origin_server_ts: Date.now() - 64 * 60_000 })], end: 't1' })

    await expect(findSent(read, ANNA, 'key-1')).resolves.toBeNull()

    expect(read).toHaveBeenCalledTimes(2)
  })

  it('throws after 10 full pages of recent messages', async () => {
    const read = vi.fn(async (_query: string): Promise<unknown> => ({
      chunk: Array.from({ length: 100 }, (_, at) => event(`$${at}`, 'other')),
      end: 'more',
    }))

    await expect(findSent(read, ANNA, 'key-1')).rejects.toThrow('Too many messages')

    expect(read).toHaveBeenCalledTimes(10)
  })

  it('throws the error of a failed read', async () => {
    const read = vi.fn(async (_query: string): Promise<unknown> => {
      throw new Error('no answer')
    })

    await expect(findSent(read, ANNA, 'key-1')).rejects.toThrow('no answer')
  })

  // The log of a failed send gets the status or the name of an error, never its words (statusOf).
  it.each<[logged: string, userId: string]>([
    ['NoChatIdForLookup', ''],
    ['TooManyToLookThrough', ANNA],
  ])('is logged as %s when it gives up', async (logged, userId) => {
    const read = vi.fn(async (_query: string): Promise<unknown> => ({ chunk: [], end: 'more' }))

    const error = await findSent(read, userId, 'key-1').catch((thrown: unknown) => thrown)

    expect(statusOf(error)).toBe(logged)
  })

  it('refuses an empty chat id without a read', async () => {
    const read = reading()

    await expect(findSent(read, '', 'key-1')).rejects.toThrow('No chat id')

    expect(read).not.toHaveBeenCalled()
  })
})
