// Which rooms of the person have a call running. The chat server is asked now and then; batches of the chat
// stream move it at once where a stream is open anyway.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { joinChatStream } from './chat-stream'
import { runningCalls, watchRunningCalls } from './running-calls.svelte'

class Stream {
  static last: Stream
  static count = 0
  readyState = 1
  onmessage: ((e: { data: string }) => void) | null = null
  constructor() {
    Stream.last = this
    Stream.count++
  }
  addEventListener() {}
  close() {}
}

const HOUR = 3_600_000
let answer: unknown
let stop: () => void = () => {}
let leave: () => void = () => {}
const said = (batch: unknown) => Stream.last.onmessage!({ data: JSON.stringify(batch) })
const member = (user: string, content: Record<string, unknown>) => ({
  type: 'org.matrix.msc3401.call.member', state_key: `_@${user}:m_ECPIP_m.call`, sender: `@${user}:m`, origin_server_ts: Date.now(), content,
})
const rooms = () => runningCalls().map((c) => c.roomId)

beforeEach(() => {
  vi.useFakeTimers()
  Stream.count = 0
  vi.stubGlobal('EventSource', Stream)
  answer = { rooms: [] }
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(answer))))
})
afterEach(() => {
  stop()
  leave()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the running calls of a person', () => {
  it('are asked for at once and again later, without opening a stream', async () => {
    answer = { rooms: [{ roomId: '!a', name: 'A', members: [{ key: 'k', sender: '@u:m', until: Date.now() + HOUR }] }] }
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    expect(runningCalls()).toEqual([{ roomId: '!a', name: 'A' }])
    answer = { rooms: [] }
    await vi.advanceTimersByTimeAsync(20_000)
    expect(rooms()).toEqual([])
    expect(Stream.count).toBe(0)
  })

  it('follow an open stream at once: a join, a leave, a member who leaves the room, a room that is left', async () => {
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    leave = joinChatStream({})
    said({ rooms: [{ roomId: '!a', callEvents: [member('anna', { device_id: 'ECPIP' })] }, { roomId: '!b', callEvents: [member('ben', { device_id: 'ECPIP' })] }] })
    expect(rooms()).toEqual(['!a', '!b'])
    said({ rooms: [{ roomId: '!a', callEvents: [member('anna', {})] }] })
    expect(rooms()).toEqual(['!b'])
    said({ rooms: [{ roomId: '!b', callEvents: [{ type: 'm.room.member', state_key: '@ben:m', sender: '@x:m', origin_server_ts: 1, content: { membership: 'leave' } }] }] })
    expect(rooms()).toEqual([])
    said({ rooms: [{ roomId: '!a', callEvents: [member('anna', { device_id: 'ECPIP' })] }] })
    said({ rooms: [], leftRooms: ['!a'] })
    expect(rooms()).toEqual([])
  })

  it('drop a membership that ran out', async () => {
    answer = { rooms: [{ roomId: '!a', name: 'A', members: [{ key: 'k', sender: '@u:m', until: Date.now() + 30_000 }] }] }
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    expect(rooms()).toEqual(['!a'])
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })))
    await vi.advanceTimersByTimeAsync(40_000)
    expect(rooms()).toEqual([])
  })

  it('are forgotten when nobody watches any more', async () => {
    answer = { rooms: [{ roomId: '!a', name: 'A', members: [{ key: 'k', sender: '@u:m', until: Date.now() + HOUR }] }] }
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    stop()
    expect(rooms()).toEqual([])
    const asked = vi.mocked(fetch).mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.mocked(fetch).mock.calls.length).toBe(asked)
  })
})
