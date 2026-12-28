// The chat page and a running call both learn of new events from /api/messages/sync. One browser tab holds
// one such stream, whoever of the two is there.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { joinChatStream } from './chat-stream'

class Stream {
  static all: Stream[] = []
  static open = () => Stream.all.filter((s) => s.readyState !== 2)
  readyState = 0
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  listeners = new Map<string, () => void>()
  constructor(public url: string) {
    Stream.all.push(this)
  }
  addEventListener(name: string, listener: () => void) {
    this.listeners.set(name, listener)
  }
  close() {
    this.readyState = 2
  }
}

const left: Array<() => void> = []
const join = (...args: Parameters<typeof joinChatStream>) => {
  const leave = joinChatStream(...args)
  left.push(leave)
  return leave
}

beforeEach(() => {
  Stream.all = []
  vi.stubGlobal('EventSource', Stream)
})
afterEach(() => {
  left.splice(0).forEach((leave) => leave())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the chat stream of a tab', () => {
  it('is one for everybody, and ends with the last one', () => {
    const got: string[] = []
    const leavePage = join({ message: (data, first) => got.push(`page ${data} ${first}`) })
    const leaveCall = join({ message: (data, first) => got.push(`call ${data} ${first}`) })
    expect(Stream.all.map((s) => s.url)).toEqual(['/api/messages/sync'])
    Stream.all[0]!.onmessage!({ data: 'a' })
    Stream.all[0]!.onmessage!({ data: 'b' })
    expect(got).toEqual(['page a true', 'call a true', 'page b false', 'call b false'])
    leavePage()
    expect(Stream.open()).toHaveLength(1)
    leaveCall()
    expect(Stream.open()).toHaveLength(0)
  })

  it('starts anew for one who needs the first batch, still as one stream', () => {
    const got: boolean[] = []
    join({ message: (_, first) => got.push(first) })
    Stream.all[0]!.onmessage!({ data: 'a' })
    join({}, { fresh: true })
    expect(Stream.all).toHaveLength(2)
    expect(Stream.open()).toHaveLength(1)
    Stream.all[1]!.onmessage!({ data: 'b' })
    expect(got).toEqual([true, true])
  })

  it('counts the first batch anew when the browser reconnects, and passes on open, error and sync-error', () => {
    const got: string[] = []
    join({ open: () => got.push('open'), error: () => got.push('error'), syncError: () => got.push('sync-error'), message: (_, first) => got.push(String(first)) })
    const [stream] = Stream.all
    stream!.onopen!()
    stream!.onmessage!({ data: 'a' })
    stream!.listeners.get('sync-error')!()
    stream!.onerror!()
    stream!.onopen!()
    stream!.onmessage!({ data: 'b' })
    expect(got).toEqual(['open', 'true', 'sync-error', 'error', 'open', 'true'])
    expect(Stream.all).toHaveLength(1)
  })

  it('opens again after a stream the browser gave up on, while somebody still listens', () => {
    vi.useFakeTimers()
    const leave = join({})
    Stream.all[0]!.readyState = 2
    Stream.all[0]!.onerror!()
    vi.advanceTimersByTime(15_000)
    expect(Stream.all).toHaveLength(2)
    Stream.all[1]!.readyState = 2
    Stream.all[1]!.onerror!()
    leave()
    vi.advanceTimersByTime(30_000)
    expect(Stream.all).toHaveLength(2)
  })

  it('asks less and less often while it is refused, at least every five minutes, and soon again once it was open', () => {
    vi.useFakeTimers()
    join({})
    /** The browser gives up on the newest stream; how long until the next one is there. */
    const refused = () => {
      const stream = Stream.all.at(-1)!
      stream.readyState = 2
      stream.onerror!()
      const streams = Stream.all.length
      let waited = 0
      while (Stream.all.length === streams && waited < 3_600_000) {
        vi.advanceTimersByTime(1_000)
        waited += 1_000
      }
      return waited / 1_000
    }
    expect(Array.from({ length: 7 }, refused)).toEqual([10, 20, 40, 80, 160, 300, 300])
    Stream.all.at(-1)!.onopen!()
    expect(refused()).toBe(10)
  })

  it('waits the short time again for whoever comes after all have left', () => {
    vi.useFakeTimers()
    const leave = join({})
    for (const wait of [10_000, 20_000]) {
      Stream.all.at(-1)!.readyState = 2
      Stream.all.at(-1)!.onerror!()
      vi.advanceTimersByTime(wait)
    }
    leave()
    join({})
    const streams = Stream.all.length
    Stream.all.at(-1)!.readyState = 2
    Stream.all.at(-1)!.onerror!()
    vi.advanceTimersByTime(10_000)
    expect(Stream.all).toHaveLength(streams + 1)
  })
})
