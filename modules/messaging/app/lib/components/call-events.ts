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
])

/** The call events of one room of a sync batch, in the order given, each with the room it is from. */
export function callEventsOf(roomId: string, events: ReadonlyArray<{ type: string }>): CallEvent[] {
  return events.filter((e) => TYPES.has(e.type)).map((e) => ({ ...(e as Omit<CallEvent, 'room_id'>), room_id: roomId }))
}
