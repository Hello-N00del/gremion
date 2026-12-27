// The host side of the call window: Element Call runs in a frame in widget mode and asks the chat page,
// by postMessage, for what it needs from the Matrix room. VideoCallPip.svelte checks where a message comes
// from and hands it here; this file holds no DOM, so two hosts can be run against each other in a test.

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

export interface CallHost {
  /** A `fromWidget` message of the call window; `post` sends into that window. */
  handle(message: unknown, post: (message: unknown) => void): void
}

// All capabilities element-call needs for MatrixRTC widget mode.
// Sent proactively to the widget after content_loaded so it can proceed
// without waiting (v0.0.1 flow: host initiates capability grant).
export const ELEMENT_CALL_CAPABILITIES = [
  'org.matrix.msc2762.receive.event:m.call.member',
  'org.matrix.msc2762.send.event:m.call.member',
  'org.matrix.msc2762.receive.state.event:m.call.member',
  'org.matrix.msc2762.send.state.event:m.call.member',
  'org.matrix.msc2762.receive.state.event:org.matrix.msc3401.call',
  'org.matrix.msc2762.send.state.event:org.matrix.msc3401.call',
  'org.matrix.msc2762.receive.state.event:org.matrix.msc3401.call.member',
  'org.matrix.msc2762.send.state.event:org.matrix.msc3401.call.member',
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

  function handle(message: unknown, into: (message: unknown) => void): void {
    post = into
    const msg = message as { requestId?: string; action?: string; data?: unknown }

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
        respond({})
        sendToWidget('capabilities', { capabilities: ELEMENT_CALL_CAPABILITIES })
        break

      // element-call declares required capabilities; approve all of them.
      // Handles both the v0.0.2 fromWidget request and any response to our
      // proactive toWidget capabilities grant above.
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
        deps.fetch('/api/video/matrix-widget-action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'read_events',
            roomId: d.room_id ?? deps.roomId(),
            type: d.type,
            stateKey: d.state_key === true ? '*' : (d.state_key ?? '*'),
          }),
        })
          .then((r) => r.json())
          .then((result: { events?: unknown[]; error?: string }) => {
            respond({ events: result.events ?? [] })
          })
          .catch(() => respond({ events: [] }))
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
        deps.hangUp()
        break

      default:
        // Unhandled actions: respond with empty success so element-call doesn't hang
        respond({})
    }
  }

  return { handle }
}
