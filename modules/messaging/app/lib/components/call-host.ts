// The host side of the call window: Element Call runs in a frame in widget mode and asks the chat page,
// by postMessage, for what it needs from the Matrix room. VideoCallPip.svelte checks where a message comes
// from and hands it here; this file holds no DOM, so two hosts can be run against each other in a test.

import { CALL_MEMBER_STATE, type CallEvent } from './call-events'

export interface MatrixCredentials {
  userId: string
  matrixBaseUrl: string
  openidToken: {
    access_token: string
    token_type: string
    matrix_server_name: string
    expires_in: number
  }
}

export interface CallHostDeps {
  widgetId: string
  /** The room of the call that is running now. */
  roomId: () => string
  credentials: () => MatrixCredentials | null
  setCredentials: (credentials: MatrixCredentials) => void
  /** The window says the call is over. */
  hangUp: () => void
  fetch: typeof fetch
}

/** What the call host reads of a batch of the chat stream. */
export interface CallBatch {
  rooms: ReadonlyArray<{ roomId: string; callEvents?: CallEvent[] }>
}

export interface CallHost {
  /** A message of the call window: its own request, or its reply to one of the host. `post` sends into that window. */
  handle(message: unknown, post: (message: unknown) => void): void
  /** A batch of the chat stream; `first` on the first batch of a stream, before which events may be missing. */
  takeBatch(batch: CallBatch, first: boolean): Promise<void>
  /** The call is over: what was known of its window is forgotten and nothing more is posted into it. */
  end(): void
}

// All capabilities element-call needs for MatrixRTC widget mode.
// Sent proactively to the widget after content_loaded so it can proceed
// without waiting (v0.0.1 flow: host initiates capability grant).
const ELEMENT_CALL_CAPABILITIES = [
  'org.matrix.msc2762.receive.event:m.call.member',
  'org.matrix.msc2762.send.event:m.call.member',
  'org.matrix.msc2762.receive.state_event:m.call.member',
  'org.matrix.msc2762.send.state_event:m.call.member',
  'org.matrix.msc2762.receive.state_event:org.matrix.msc3401.call',
  'org.matrix.msc2762.send.state_event:org.matrix.msc3401.call',
  'org.matrix.msc2762.receive.state_event:org.matrix.msc3401.call.member',
  'org.matrix.msc2762.send.state_event:org.matrix.msc3401.call.member',
  // the room state the window reads at its start, and is told of when it changes
  'org.matrix.msc2762.receive.state_event:m.room.create',
  'org.matrix.msc2762.receive.state_event:m.room.name',
  'org.matrix.msc2762.receive.state_event:m.room.member',
  'org.matrix.msc2762.receive.state_event:m.room.encryption',
  'org.matrix.msc2762.receive.event:io.element.call.encryption_keys',
  'org.matrix.msc2762.send.event:io.element.call.encryption_keys',
  // In-call emoji reactions
  'org.matrix.msc2762.send.event:io.element.call.reaction',
  'org.matrix.msc2762.receive.event:io.element.call.reaction',
  // Raise/lower hand (m.reaction with m.annotation rel_type)
  'org.matrix.msc2762.send.event:m.reaction',
  'org.matrix.msc2762.receive.event:m.reaction',
  // Redaction: cleans up reactions and withdraws raised hands
  'org.matrix.msc2762.send.event:m.room.redaction',
  'org.matrix.msc2762.receive.event:m.room.redaction',
  'org.matrix.msc2762.get_openid',
  'io.element.call.encryption_keys',
  'io.element.device_mute',
  'm.always_on_screen',
]

// A capability is spelled as the window's library builds it (matrix-widget-api 1.20.0
// src/models/WidgetEventCapability.ts): `...receive.state_event:<type>` for state, `...receive.event:<type>` for the
// timeline. The pinned window asks for no single state key, so none is read here.
/** The event types of one kind among the capabilities the window was granted. */
const granted = (capabilities: readonly string[], kind: string): ReadonlySet<string> =>
  new Set(capabilities.filter((c) => c.startsWith(kind)).map((c) => c.slice(kind.length)))
/** What may be handed to a window that was granted these: state types and event types. */
const receivable = (capabilities: readonly string[]) => ({
  state: granted(capabilities, 'org.matrix.msc2762.receive.state_event:'),
  events: granted(capabilities, 'org.matrix.msc2762.receive.event:'),
})

export function createCallHost(deps: CallHostDeps): CallHost {
  let post: (message: unknown) => void = () => {}

  // Proactive host→widget message (not a response to any fromWidget request).
  // Used to initiate capability negotiation after content_loaded.
  function sendToWidget(action: string, data: unknown): void {
    post({
      api: 'toWidget',
      widgetId: deps.widgetId,
      requestId: `host-${Math.random().toString(36).slice(2)}-${Date.now()}`,
      action,
      data,
    })
  }

  // ── What OTHERS do while the call runs ──
  // The window reads the room once, at its start (the host advertises no msc2762_update_state, so the
  // window's client reads each state type). Every later change reaches it only from here, as a `send_event`
  // with the whole event; a state event among them updates the window's state.
  let readRoom: string | null = null // the room the window has read: what follows there may be sent
  let loads = 0 // counts the windows: a read that was asked for an earlier one says nothing about this one
  // The window asks for all state types at once (matrix-js-sdk 3f05dc4d src/embedded.ts:370-388) and puts each
  // answer in as it comes, so nothing is handed over while one of its reads is still out: an older answer would
  // undo it.
  let reading = 0
  let membersRead = false
  let held: CallEvent[] = []
  // the host grants what the window asks for; until the window has said what that is, the host's own list
  let receives = receivable(ELEMENT_CALL_CAPABILITIES)
  const seen = new Set<string>()
  const stateTime = new Map<string, number>()
  const stateOf = (e: CallEvent) => `${e.type}|${e.state_key}`
  // The stream brings a timeline event of the window back too, perhaps before the send is answered and the
  // event's id is known. The person's own ones wait while a send is on its way.
  let sending = 0
  let own: CallEvent[] = []

  /** A window that loads, or one whose call is over, knows nothing. */
  function forget(): void {
    loads++
    readRoom = null
    reading = 0
    membersRead = false
    held = []
    own = []
    seen.clear()
    stateTime.clear()
    receives = receivable(ELEMENT_CALL_CAPABILITIES)
  }

  function end(): void {
    forget()
    post = () => {}
  }

  /** Takes note of an event the window now has; false for one it has already, or a state older than that. */
  function note(e: CallEvent): boolean {
    if (seen.has(e.event_id)) return false
    if (e.state_key !== undefined) {
      if (e.origin_server_ts < (stateTime.get(stateOf(e)) ?? 0)) return false
      stateTime.set(stateOf(e), e.origin_server_ts)
    }
    seen.add(e.event_id)
    return true
  }

  function forward(events: CallEvent[]): void {
    for (const e of events) {
      if (e.room_id !== deps.roomId()) continue
      if (!(e.state_key === undefined ? receives.events : receives.state).has(e.type)) continue
      if (sending > 0 && e.state_key === undefined && e.sender === deps.credentials()?.userId) {
        own.push(e)
        continue
      }
      if (!note(e)) continue
      const redacts = e.redacts ?? e.content.redacts
      sendToWidget('send_event', e.type === 'm.room.redaction' && typeof redacts === 'string' ? { ...e, redacts } : e)
    }
  }

  async function readState(roomId: string, type: string): Promise<CallEvent[]> {
    try {
      const res = await deps.fetch('/api/video/matrix-widget-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'read_events', roomId, type, stateKey: '*' }),
      })
      return ((await res.json()) as { events?: CallEvent[] }).events ?? []
    } catch {
      return [] // the next new stream reads again
    }
  }

  async function takeBatch(batch: CallBatch, first: boolean): Promise<void> {
    const events = batch.rooms.filter((r) => r.roomId === deps.roomId()).flatMap((r) => r.callEvents ?? [])
    if (readRoom !== deps.roomId()) {
      held.push(...events)
      return
    }
    forward(events)
    if (!first) return
    // a new stream starts at "now": what changed while there was none is in the room's state
    const roomId = deps.roomId()
    for (const type of ['m.room.member', CALL_MEMBER_STATE]) forward(await readState(roomId, type))
  }

  function handle(message: unknown, into: (message: unknown) => void): void {
    post = into
    const msg = message as { api?: string; requestId?: string; action?: string; data?: unknown; response?: { capabilities?: unknown } }

    // the window's reply to a request of the host; nothing is answered to a reply
    if (msg.api === 'toWidget') {
      const asked = msg.response?.capabilities
      if (msg.action === 'capabilities' && Array.isArray(asked)) receives = receivable(asked as string[])
      return
    }

    function respond(response: unknown, topLevel?: Record<string, unknown>): void {
      // element-call's PostmessageTransport.handleResponse resolves promises with
      // the full message object `e` (not e.response), so fields like event_id must
      // also be present at the top level of the message for the widget client to see them.
      post({
        api: 'fromWidget',
        widgetId: deps.widgetId,
        requestId: msg.requestId,
        action: msg.action,
        response,
        ...topLevel,
      })
    }

    switch (msg.action) {
      // element-call announces which API versions it supports; acknowledge
      case 'supported_api_versions':
        respond({ supported_versions: ['0.0.1', '0.0.2'] })
        break

      // element-call signals it has finished loading its UI.
      // Respond immediately, then proactively send our capability grant so
      // element-call can proceed with MatrixRTC without waiting (v0.0.1 flow).
      case 'content_loaded':
        forget()
        respond({})
        sendToWidget('capabilities', { capabilities: ELEMENT_CALL_CAPABILITIES })
        break

      // element-call declares required capabilities; approve all of them.
      case 'capabilities':
      case 'org.matrix.msc2762.capabilities': {
        const caps = (msg.data as { capabilities?: string[] })?.capabilities ?? []
        respond({ capabilities: caps })
        break
      }

      // element-call requests an OpenID token to authenticate with LiveKit SFU
      // latest-ci sends plain 'get_openid'; older widget-api used the MSC namespace
      case 'get_openid':
      case 'org.matrix.msc2762.get_openid':
        deps.fetch('/api/video/openid-token')
          .then((r) => r.json())
          .then((data: MatrixCredentials | { error?: string }) => {
            if ('openidToken' in data) {
              deps.setCredentials(data as MatrixCredentials)
              respond({ state: 'allowed', ...data.openidToken })
            } else {
              respond({ state: 'blocked' })
            }
          })
          .catch(() => respond({ state: 'blocked' }))
        break

      // element-call wants to send a Matrix event (e.g. m.call.member state event)
      // latest-ci uses plain 'send_event'; older widget-api used the MSC namespace
      case 'send_event':
      case 'org.matrix.msc2762.send_event': {
        const d = msg.data as {
          type?: string
          content?: Record<string, unknown>
          state_key?: string
          room_id?: string
          // MSC4140 delayed events: delay in ms, parent_delay_id for chained delays
          delay?: number
          parent_delay_id?: string
          // Widget API top-level field for m.room.redaction
          redacts?: string
        }
        const onTimeline = d.state_key === undefined
        if (onTimeline) sending++
        deps.fetch('/api/video/matrix-widget-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'send_event',
            roomId: d.room_id ?? deps.roomId(),
            type: d.type,
            content: d.content ?? {},
            stateKey: d.state_key,
            delay: d.delay,
            parentDelayId: d.parent_delay_id,
            redacts: d.redacts,
          }),
        })
          .then((r) => r.json())
          .then((result: { eventId?: string; delay_id?: string; error?: string }) => {
            if (result.delay_id) {
              const delayResponse = { room_id: d.room_id ?? deps.roomId(), delay_id: result.delay_id }
              respond(delayResponse, delayResponse)
            } else if (result.eventId) {
              const eventResponse = { room_id: d.room_id ?? deps.roomId(), event_id: result.eventId }
              respond(eventResponse, eventResponse)
              const creds = deps.credentials()
              if (typeof d.state_key === 'string' && creds) {
                // State event: push via update_state so element-call's RoomWidgetClient
                // injects it into local room state (triggers MatrixRTCSession.memberships).
                sendToWidget('update_state', {
                  state: [
                    {
                      type: d.type,
                      state_key: d.state_key,
                      content: d.content ?? {},
                      room_id: d.room_id ?? deps.roomId(),
                      event_id: result.eventId,
                      sender: creds.userId,
                      origin_server_ts: Date.now(),
                    },
                  ],
                })
              } else if (creds) {
                // the stream brings this event back: a timeline event must not arrive twice. A state
                // event may, the stream's order then settles what the state is.
                seen.add(result.eventId)
                // Timeline event: inject via send_event toWidget so element-call's
                // ReactionsReader sees its own outgoing events. Without this push,
                // redactions never fire MatrixRoomEvent.Redaction in the local room
                // model and raised hands cannot be lowered.
                const injectPayload: Record<string, unknown> = {
                  type: d.type,
                  content: d.content ?? {},
                  room_id: d.room_id ?? deps.roomId(),
                  event_id: result.eventId,
                  sender: creds.userId,
                  origin_server_ts: Date.now(),
                }
                // m.room.redaction: expose the redacted event_id at top level
                // so matrix-js-sdk can apply the redaction to its local timeline.
                const redactsId = d.redacts ?? (d.content?.redacts as string | undefined)
                if (d.type === 'm.room.redaction' && redactsId) {
                  injectPayload.redacts = redactsId
                }
                sendToWidget('send_event', injectPayload)
              }
            } else {
              // element-call's PostmessageTransport.handleResponse checks Joe(response),
              // which requires { error: { message: string } } to reject the promise.
              // A plain string error resolves instead of rejects, causing updatePendingEvent
              // to be called with undefined event_id and throw a confusing error.
              respond({ error: { message: result.error ?? 'send failed' } })
            }
          })
          .catch(() => {
            respond({ error: { message: 'network error' } })
          })
          .finally(() => {
            if (!onTimeline || --sending > 0) return
            const waited = own
            own = []
            forward(waited)
          })
        break
      }

      // element-call wants to read Matrix state events (e.g. to see other call members)
      // MSC2876 is the dedicated read_events action (used by element-call latest-ci);
      // MSC2762 is the older combined send/receive MSC — handle both for compatibility.
      case 'org.matrix.msc2876.read_events':
      case 'org.matrix.msc2762.read_events': {
        const d = msg.data as {
          type?: string
          state_key?: string | boolean
          room_id?: string
        }
        const asked = { load: loads, room: d.room_id ?? deps.roomId() }
        reading++
        deps.fetch('/api/video/matrix-widget-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'read_events',
            roomId: asked.room,
            type: d.type,
            stateKey: d.state_key === true ? '*' : (d.state_key ?? '*'),
          }),
        })
          .then((r) => r.json())
          .then((result: { events?: CallEvent[]; error?: string }) => {
            const events = result.events ?? []
            for (const e of events) note(e)
            respond({ events })
          })
          .catch(() => respond({ events: [] }))
          .finally(() => {
            if (asked.load !== loads) return
            reading--
            if (d.type === CALL_MEMBER_STATE) membersRead = true
            if (!membersRead || reading > 0) return
            readRoom = asked.room
            forward(held)
            held = []
          })
        break
      }

      // element-call restarts/cancels/sends the MSC4140 delayed "safe leave" event.
      // Without this, the delayed event fires after ~8s and removes call membership.
      case 'org.matrix.msc4157.update_delayed_event': {
        const d = msg.data as { delay_id?: string; action?: string }
        deps.fetch('/api/video/matrix-widget-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'update_delayed_event',
            delayId: d.delay_id,
            updateAction: d.action,
          }),
        })
          .then((r) => r.json())
          .then((result: { error?: string }) => {
            if (result.error) {
              respond({ error: { message: result.error } })
            } else {
              respond({})
            }
          })
          .catch(() => respond({ error: { message: 'network error' } }))
        break
      }

      // element-call signals the call has ended (user hung up or session closed).
      // Respond before calling endCall so the iframe receives the ack.
      case 'io.element.close':
        respond({})
        end()
        deps.hangUp()
        break

      default:
        // Unhandled actions: respond with empty success so element-call doesn't hang
        respond({})
    }
  }

  return { handle, takeBatch, end }
}
