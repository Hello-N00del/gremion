// The events of a room that a running call window may be told about. The chat server's sync names them
// (server/messages/matrix-client.ts), the chat stream carries them, call-host.ts hands the granted ones on.

export interface CallEvent {
  event_id: string
  type: string
  /** Set on state events only. */
  state_key?: string
  sender: string
  room_id: string
  origin_server_ts: number
  content: Record<string, unknown>
  /** The event a redaction removes. */
  redacts?: string
}

export const CALL_MEMBER_STATE = 'org.matrix.msc3401.call.member'

const TYPES: ReadonlySet<string> = new Set([
  CALL_MEMBER_STATE,
  'org.matrix.msc3401.call',
  'm.call.member',
  'm.room.member',
  'm.room.name',
  'm.room.encryption',
  'io.element.call.encryption_keys',
  'io.element.call.reaction',
  'm.reaction',
  'm.room.redaction',
  'org.matrix.msc4143.rtc.member',
  'org.matrix.msc4310.rtc.decline',
  'org.matrix.rageshake_request',
])

/** The call events of one room of a sync batch, in the order given, each with the room it is from. */
export function callEventsOf(roomId: string, events: ReadonlyArray<{ type: string }>): CallEvent[] {
  return events.filter((e) => TYPES.has(e.type)).map((e) => ({ ...(e as Omit<CallEvent, 'room_id'>), room_id: roomId }))
}

// matrix-js-sdk 3f05dc4d, src/matrixrtc/CallMembership.ts:38
const DEFAULT_EXPIRES_MS = 4 * 60 * 60 * 1000

/**
 * Until when a membership event keeps its sender in a call, the rule of the pinned call window
 * (CallMembership.ts:397); null where it says they are not in one (a leave has no content).
 */
export function memberUntil(event: Pick<CallEvent, 'content' | 'origin_server_ts'>): number | null {
  const { device_id, created_ts, expires } = event.content
  if (typeof device_id !== 'string') return null
  const since = typeof created_ts === 'number' ? created_ts : event.origin_server_ts
  return since + (typeof expires === 'number' ? expires : DEFAULT_EXPIRES_MS)
}
