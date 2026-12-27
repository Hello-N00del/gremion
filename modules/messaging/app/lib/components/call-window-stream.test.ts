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

const batch = (roomId: string, id: string) =>
  JSON.stringify({
    nextBatch: 's',
    rooms: [{ roomId, events: [], callEvents: [{ event_id: id, type: 'org.matrix.msc3401.call.member', state_key: `_${id}`, sender: '@ben:platform.example.org', room_id: roomId, origin_server_ts: 5, content: {} }] }],
  })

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
})
