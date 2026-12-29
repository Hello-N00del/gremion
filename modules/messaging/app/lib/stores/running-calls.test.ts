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
    answer = { rooms: [{ roomId: '!a', name: 'A', members: [{ key: 'k', sender: '@u:m', ts: 1, until: Date.now() + HOUR }] }] }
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
    said({ rooms: [{ roomId: '!b', callEvents: [{ type: 'm.room.member', state_key: '@ben:m', sender: '@x:m', origin_server_ts: Date.now(), content: { membership: 'leave' } }] }] })
    expect(rooms()).toEqual([])
    said({ rooms: [{ roomId: '!a', callEvents: [member('anna', { device_id: 'ECPIP' })] }] })
    said({ rooms: [], leftRooms: ['!a'] })
    expect(rooms()).toEqual([])
  })

  it('take in a room the stream names for the first time without a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    leave = joinChatStream({})
    said({ rooms: [{ roomId: '!new', callEvents: [member('anna', { device_id: 'ECPIP' })] }] })
    expect(rooms()).toEqual(['!new'])
    expect(warn).not.toHaveBeenCalled()
  })

  it('drop a membership that ran out', async () => {
    answer = { rooms: [{ roomId: '!a', name: 'A', members: [{ key: 'k', sender: '@u:m', ts: 1, until: Date.now() + 30_000 }] }] }
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    expect(rooms()).toEqual(['!a'])
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })))
    await vi.advanceTimersByTimeAsync(40_000)
    expect(rooms()).toEqual([])
  })

  /** The next question stays open until the returned function answers it. */
  function held() {
    let release!: (body: unknown) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (release = (body) => resolve(new Response(JSON.stringify(body)))))))
    return async (body: unknown) => {
      release(body)
      await vi.advanceTimersByTimeAsync(0)
    }
  }
  const anna = (until: number | null, ts: number) => ({ key: '_@anna:m_ECPIP_m.call', sender: '@anna:m', until, ts })
  const listed = (...members: unknown[]) => ({ rooms: [{ roomId: '!a', name: 'A', members }] })

  it('stay gone when the stream said so while an older answer was on its way', async () => {
    const answerWith = held()
    stop = watchRunningCalls()
    leave = joinChatStream({})
    said({ rooms: [{ roomId: '!a', callEvents: [member('anna', {})] }] })
    await answerWith(listed(anna(Date.now() + HOUR, Date.now() - 1_000)))
    expect(rooms()).toEqual([])
  })

  it('keep a join the stream told of while an answer from before it was on its way', async () => {
    const answerWith = held()
    stop = watchRunningCalls()
    leave = joinChatStream({})
    said({ rooms: [{ roomId: '!a', callEvents: [member('anna', { device_id: 'ECPIP' })] }] })
    await answerWith(listed())
    expect(runningCalls()).toEqual([{ roomId: '!a', name: 'A' }])
  })

  it('are not brought back by an older event of the stream', async () => {
    answer = listed(anna(null, Date.now()))
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    leave = joinChatStream({})
    said({ rooms: [{ roomId: '!a', callEvents: [{ ...member('anna', { device_id: 'ECPIP' }), origin_server_ts: Date.now() - 5_000 }] }] })
    expect(rooms()).toEqual([])
  })

  it('stay gone for one who left the room while an older answer was on its way', async () => {
    answer = listed(anna(Date.now() + HOUR, Date.now() - 2_000))
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    leave = joinChatStream({})
    const answerWith = held()
    await vi.advanceTimersByTimeAsync(20_000)
    said({ rooms: [{ roomId: '!a', callEvents: [{ type: 'm.room.member', state_key: '@anna:m', sender: '@anna:m', origin_server_ts: Date.now(), content: { membership: 'leave' } }] }] })
    expect(rooms()).toEqual([])
    await answerWith(listed(anna(Date.now() + HOUR, Date.now() - 22_000)))
    expect(rooms()).toEqual([])
  })

  it('are not filled again by an answer that comes after the last watcher left', async () => {
    const answerWith = held()
    stop = watchRunningCalls()
    stop()
    await answerWith(listed(anna(Date.now() + HOUR, Date.now())))
    expect(rooms()).toEqual([])
  })

  it('are forgotten when nobody watches any more', async () => {
    answer = { rooms: [{ roomId: '!a', name: 'A', members: [{ key: 'k', sender: '@u:m', ts: 1, until: Date.now() + HOUR }] }] }
    stop = watchRunningCalls()
    await vi.advanceTimersByTimeAsync(0)
    stop()
    expect(rooms()).toEqual([])
    const asked = vi.mocked(fetch).mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.mocked(fetch).mock.calls.length).toBe(asked)
  })
})
