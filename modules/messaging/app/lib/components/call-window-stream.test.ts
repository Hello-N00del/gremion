/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://a.example.org/" }
 *
 * While a call runs, what the chat stream says about its room reaches the call window in the frame.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup, waitFor } from '@testing-library/svelte'
import { startRoomCall, endCall } from '$lib/stores/call-store.svelte'
import VideoCallPip from './VideoCallPip.svelte'

vi.mock('$env/dynamic/public', () => ({ env: {} }))

const ROOM = '!room:platform.example.org'
const CREDS = {
  userId: '@anna:platform.example.org',
  matrixBaseUrl: 'https://platform.example.org',
  openidToken: { access_token: 't', token_type: 'Bearer', matrix_server_name: 'platform.example.org', expires_in: 60 },
}

class Stream {
  static all: Stream[] = []
  readyState = 1
  onmessage: ((e: { data: string }) => void) | null = null
  constructor(public url: string) {
    Stream.all.push(this)
  }
  addEventListener() {}
  close() {
    this.readyState = 2
  }
}

beforeEach(() => {
  Stream.all = []
  vi.stubGlobal('EventSource', Stream)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('openid-token') ? CREDS : { events: [] }))),
  )
})
afterEach(() => {
  endCall()
  cleanup()
  vi.unstubAllGlobals()
})

const batch = (roomId: string, id: string, type = 'org.matrix.msc3401.call.member') =>
  JSON.stringify({
    nextBatch: 's',
    rooms: [{ roomId, events: [], callEvents: [{ event_id: id, type, ...(type === 'm.reaction' ? {} : { state_key: `_${id}` }), sender: '@ben:platform.example.org', room_id: roomId, origin_server_ts: 5, content: {} }] }],
  })

/** A call in ROOM with its frame: what the frame says to the page, and what the page posts into it. */
async function running(rendered?: ReturnType<typeof render>) {
  const r = rendered ?? render(VideoCallPip, { props: { user: { name: 'Test Person' } as never } })
  startRoomCall(ROOM, 'Testraum')
  const frame = await waitFor(() => {
    const el = r.container.ownerDocument.querySelector('iframe')
    if (!el) throw new Error('no iframe yet')
    return el.contentWindow as Window
  })
  const post = vi.spyOn(frame, 'postMessage')
  const fromFrame = (data: unknown) => window.dispatchEvent(new MessageEvent('message', { origin: 'https://a.example.org', source: frame, data }))
  const widget = (action: string, data: unknown = {}) => fromFrame({ api: 'fromWidget', widgetId: 'element-call-pip', requestId: action, action, data })
  const posted = () => post.mock.calls.map((c) => c[0] as { action: string; data?: { event_id?: string } })
  return {
    r,
    told: () => posted().filter((m) => m.action === 'send_event').map((m) => m.data!.event_id),
    /** The window loads, answers the host where an answer is given, and reads who is in the call. */
    read: async (reply?: unknown) => {
      widget('content_loaded')
      if (reply) fromFrame(reply)
      widget('org.matrix.msc2876.read_events', { type: 'org.matrix.msc3401.call.member', state_key: true, room_ids: [ROOM] })
      await waitFor(() => {
        if (!posted().some((m) => m.action.endsWith('read_events'))) throw new Error('the room is not read yet')
      })
      await new Promise((done) => setTimeout(done))
    },
  }
}

describe('the call window and the chat stream', () => {
  it('passes on what the stream says about the room of the call, and stops with the call', async () => {
    const r = render(VideoCallPip, { props: { user: { name: 'Test Person' } as never } })
    expect(Stream.all).toEqual([])
    startRoomCall(ROOM, 'Testraum')
    const frame = await waitFor(() => {
      const el = r.container.ownerDocument.querySelector('iframe')
      if (!el) throw new Error('no iframe yet')
      return el.contentWindow as Window
    })
    expect(Stream.all.map((s) => s.url)).toEqual(['/api/messages/sync'])
    const post = vi.spyOn(frame, 'postMessage')
    const told = () =>
      post.mock.calls.map((c) => c[0] as { action: string; data?: { event_id?: string } }).filter((m) => m.action === 'send_event').map((m) => m.data!.event_id)
    const widget = (action: string, data: unknown = {}) =>
      window.dispatchEvent(
        new MessageEvent('message', { origin: 'https://a.example.org', source: frame, data: { api: 'fromWidget', widgetId: 'element-call-pip', requestId: action, action, data } }),
      )

    widget('content_loaded')
    widget('org.matrix.msc2876.read_events', { type: 'org.matrix.msc3401.call.member', state_key: true, room_ids: [ROOM] })
    await waitFor(() => expect(post.mock.calls.some((c) => (c[0] as { action: string }).action.endsWith('read_events'))).toBe(true))

    Stream.all[0]!.onmessage!({ data: batch('!elsewhere:platform.example.org', '$other') })
    Stream.all[0]!.onmessage!({ data: batch(ROOM, '$ben') })
    await waitFor(() => expect(told()).toEqual(['$ben']))

    endCall()
    await waitFor(() => expect(Stream.all[0]!.readyState).toBe(2))
  })

  it('lets the window answer what it wants to receive, and hands on no other type', async () => {
    const call = await running()
    // the answer to the host's request, as the window's library posts it: still `toWidget`, with a response
    await call.read({
      api: 'toWidget', widgetId: 'element-call-pip', requestId: 'host-1', action: 'capabilities', data: {},
      response: { capabilities: ['org.matrix.msc2762.receive.event:m.reaction'] },
    })
    Stream.all[0]!.onmessage!({ data: batch(ROOM, '$ben') })
    Stream.all[0]!.onmessage!({ data: batch(ROOM, '$hand', 'm.reaction') })
    await waitFor(() => expect(call.told()).toEqual(['$hand']))
  })

  it('hands on the memberships to a window that asks for them as its library spells it', async () => {
    const call = await running()
    await call.read({
      api: 'toWidget', widgetId: 'element-call-pip', requestId: 'host-1', action: 'capabilities', data: {},
      response: { capabilities: ['org.matrix.msc2762.receive.state_event:org.matrix.msc3401.call.member'] },
    })
    Stream.all[0]!.onmessage!({ data: batch(ROOM, '$ben') })
    await waitFor(() => expect(call.told()).toEqual(['$ben']))
  })

  it('posts nothing into the window of the next call before that window has read the room', async () => {
    const first = await running()
    await first.read()
    endCall()
    await waitFor(() => expect(first.r.container.ownerDocument.querySelector('iframe')).toBeNull())

    const next = await running(first.r)
    Stream.all.at(-1)!.onmessage!({ data: batch(ROOM, '$early') })
    await new Promise((done) => setTimeout(done))
    expect(next.told()).toEqual([])
  })
})
