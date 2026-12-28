import { CALL_MEMBER_STATE, memberUntil, type CallEvent } from '$lib/components/call-events'
import { evictMatrixToken } from './matrix-client'
import { matrixBaseUrl } from './matrix-endpoint'

export interface RunningCallRoom {
  roomId: string
  name: string
  /** Every call membership the room holds, a leave among them; `until` is null for one who is not in a call. */
  members: Array<{ key: string; sender: string; until: number | null; ts: number }>
}

// rooms read at the same time, for a person who is in many
const AT_ONCE = 8

/**
 * The call memberships of the rooms the user has joined, read with the user's own token.
 *
 * The room state is read room by room on purpose. A sync without a position would name all rooms at once, but
 * the chat server keeps its answer for two minutes and would not show who joined or left a call since then.
 */
export async function readRunningCalls(
  chat: { getJoinedRooms(userToken: string): Promise<string[]> },
  userToken: string,
): Promise<RunningCallRoom[]> {
  const roomIds = await chat.getJoinedRooms(userToken)
  const rooms: Array<RunningCallRoom | null> = []
  for (let i = 0; i < roomIds.length; i += AT_ONCE) {
    rooms.push(...(await Promise.all(roomIds.slice(i, i + AT_ONCE).map((roomId) => readRoom(userToken, roomId)))))
  }
  return rooms.filter((room) => room !== null)
}

/** One room; null when the user is not in it any more. A room that cannot be read says nothing about its call. */
async function readRoom(userToken: string, roomId: string): Promise<RunningCallRoom | null> {
  const unread = { roomId, name: '', members: [] }
  let state: CallEvent[]
  try {
    const res = await fetch(`${matrixBaseUrl()}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    if (res.status === 403) return null
    if (!res.ok) {
      if (res.status === 401) evictMatrixToken(userToken)
      console.error('[running-calls] a room was not read', { status: res.status })
      return unread
    }
    state = (await res.json()) as CallEvent[]
  } catch (err) {
    console.error('[running-calls] a room was not read', { error: err instanceof Error ? err.message : 'unknown error' })
    return unread
  }

  let name = ''
  const memberships = new Map<string, CallEvent>()
  const calls: CallEvent[] = []
  for (const event of state) {
    if (event.type === 'm.room.name' && typeof event.content.name === 'string') name = event.content.name
    if (event.type === 'm.room.member' && event.state_key !== undefined) memberships.set(event.state_key, event)
    if (event.type === CALL_MEMBER_STATE && event.state_key !== undefined) calls.push(event)
  }
  return {
    roomId,
    name,
    members: calls.map((event) => {
      // who is no longer in the room is no longer in its call, from the time they left the room
      const membership = memberships.get(event.sender)
      const inRoom = membership?.content.membership === 'join'
      return {
        key: event.state_key!,
        sender: event.sender,
        until: inRoom ? memberUntil(event) : null,
        ts: inRoom ? event.origin_server_ts : Math.max(event.origin_server_ts, membership?.origin_server_ts ?? 0),
      }
    }),
  }
}
