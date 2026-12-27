import { CALL_MEMBER_STATE, memberUntil, type CallEvent } from '$lib/components/call-events'
import { matrixBaseUrl } from './matrix-endpoint'

export interface RunningCallRoom {
  roomId: string
  name: string
  members: Array<{ key: string; sender: string; until: number }>
}

const TYPES = [CALL_MEMBER_STATE, 'm.room.name']
// One sync with no position, cut down to the two state types. The timeline is asked for the same types: the
// state block ends where the timeline begins.
const FILTER = JSON.stringify({
  presence: { types: [] },
  account_data: { types: [] },
  room: { ephemeral: { types: [] }, account_data: { types: [] }, state: { types: TYPES }, timeline: { types: TYPES, limit: 50 } },
})

/** The rooms of the user in which somebody is in a call now. Read with the user's own token. */
export async function readRunningCalls(userToken: string): Promise<RunningCallRoom[]> {
  const params = new URLSearchParams({ timeout: '0', set_presence: 'offline', filter: FILTER })
  const res = await fetch(`${matrixBaseUrl()}/_matrix/client/v3/sync?${params}`, {
    headers: { Authorization: `Bearer ${userToken}` },
  })
  if (!res.ok) throw new Error(`Matrix sync for running calls → ${res.status}`)
  const raw = (await res.json()) as {
    rooms?: { join?: Record<string, { state?: { events?: CallEvent[] }; timeline?: { events?: CallEvent[] } }> }
  }

  const running: RunningCallRoom[] = []
  for (const [roomId, room] of Object.entries(raw.rooms?.join ?? {})) {
    let name = ''
    const members = new Map<string, CallEvent>()
    for (const event of [...(room.state?.events ?? []), ...(room.timeline?.events ?? [])]) {
      if (event.state_key === undefined) continue
      if (event.type === 'm.room.name' && typeof event.content.name === 'string') name = event.content.name
      if (event.type === CALL_MEMBER_STATE) members.set(event.state_key, event)
    }
    const now = Date.now()
    const inCall = [...members].flatMap(([key, event]) => {
      const until = memberUntil(event)
      return until !== null && until > now ? [{ key, sender: event.sender, until }] : []
    })
    if (inCall.length > 0) running.push({ roomId, name, members: inCall })
  }
  return running
}
