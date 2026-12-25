import { writable, derived } from 'svelte/store'
import type { MatrixMessage } from '$lib/server/messages/matrix-client'

export type { MatrixMessage }

/** A place in a room's list where messages may be missing: the stream was away, or more happened between two
 *  syncs than one holds. */
export interface Gap {
  // The last entry held before the place: the list is shown with the place right after it.
  after: string
  // Where the next request for the missing messages starts.
  from: string
  // The room's historyEnd was taken from a page that started above this place, after it was marked: everything
  // from there up is held, so the earlier pages can close the place too.
  belowHistoryEnd?: boolean
}

export interface RoomState {
  roomId: string
  name: string
  unreadCount: number
  lastMessageTs: number
  messages: MatrixMessage[]
  // Where the next request for earlier messages starts: the end of the oldest history page loaded.
  // Absent = no page loaded yet; null = the start of the room is reached.
  historyEnd?: string | null
  // Oldest first.
  gaps?: Gap[]
  // TASK-009 lane B (row 16, FLOW-MSG-001): true when GET /api/messages/rooms
  // marked this room via the admin bot's org.gremion.room.archived read
  // (room-admin.ts getRoomArchiveMarker). Absent/false = active. The
  // /messages page (row 15) moves archived rooms into a separate "Archiv"
  // section and disables the composer for them.
  archived?: boolean
  // From the room's own m.room.encryption state (GET /api/messages/rooms): true = end-to-end
  // encrypted, false = not encrypted, absent = unknown. The room header labels from this and
  // makes no claim when it is absent.
  encrypted?: boolean
}

// Keyed by roomId
export const roomStore = writable<Record<string, RoomState>>({})

// Total unread count across all rooms (used by top bar notification badge)
export const totalUnread = derived(
  roomStore,
  ($rooms) => Object.values($rooms).reduce((sum, r) => sum + r.unreadCount, 0)
)

// Currently selected room
export const selectedRoomId = writable<string | null>(null)

// SSE connection status
export const syncStatus = writable<'connecting' | 'live' | 'error'>('connecting')
