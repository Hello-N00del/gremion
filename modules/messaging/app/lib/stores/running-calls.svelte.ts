// Which rooms of the signed-in person have a call running. The server is asked while somebody shows it (the
// top bar, the chat page); a chat stream that is open anyway moves it at once. No stream is opened for this.
import { CALL_MEMBER_STATE, memberUntil, type CallEvent } from '$lib/components/call-events'
import { observeChatStream } from './chat-stream'

interface Room {
  name: string
  members: Record<string, { sender: string; until: number }>
}

const ASK_EVERY_MS = 20_000

const state = $state<{ rooms: Record<string, Room>; now: number }>({ rooms: {}, now: 0 })
let watchers = 0
let stop: (() => void) | null = null

const isRunning = (room: Room | undefined) => !!room && Object.values(room.members).some((m) => m.until > state.now)

export function runningCall(roomId: string): boolean {
  return isRunning(state.rooms[roomId])
}

export function runningCalls(): Array<{ roomId: string; name: string }> {
  return Object.entries(state.rooms)
    .filter(([, room]) => isRunning(room))
    .map(([roomId, room]) => ({ roomId, name: room.name }))
}

interface Batch {
  rooms?: ReadonlyArray<{ roomId: string; callEvents?: CallEvent[] }>
  leftRooms?: string[]
}

function note(data: string): void {
  let batch: Batch
  try {
    batch = JSON.parse(data) as Batch
  } catch {
    return // the chat page reports a batch that cannot be read
  }
  state.now = Date.now()
  for (const roomId of batch.leftRooms ?? []) delete state.rooms[roomId]
  for (const { roomId, callEvents } of batch.rooms ?? []) {
    for (const event of callEvents ?? []) apply(roomId, event)
  }
}

function apply(roomId: string, event: CallEvent): void {
  if (event.state_key === undefined) return
  if (event.type === CALL_MEMBER_STATE) {
    const until = memberUntil(event)
    if (until !== null) (state.rooms[roomId] ??= { name: '', members: {} }).members[event.state_key] = { sender: event.sender, until }
    else delete state.rooms[roomId]?.members[event.state_key]
    return
  }
  const room = state.rooms[roomId]
  if (!room) return
  if (event.type === 'm.room.name' && typeof event.content.name === 'string') room.name = event.content.name
  // who is no longer in the room is no longer in its call
  if (event.type === 'm.room.member' && event.content.membership !== 'join') {
    for (const [key, member] of Object.entries(room.members)) if (member.sender === event.state_key) delete room.members[key]
  }
}

async function ask(): Promise<void> {
  state.now = Date.now() // a membership runs out by itself, asked or not
  if (document.hidden) return
  try {
    const res = await fetch('/api/video/running-calls')
    const body = (await res.json()) as { rooms?: Array<{ roomId: string; name: string; members: Array<{ key: string; sender: string; until: number }> }> }
    if (!res.ok || !body.rooms || watchers === 0) return
    state.rooms = Object.fromEntries(
      body.rooms.map((r) => [r.roomId, { name: r.name, members: Object.fromEntries(r.members.map((m) => [m.key, { sender: m.sender, until: m.until }])) }]),
    )
    state.now = Date.now()
  } catch {
    // what is known stays until the next time
  }
}

/** Keeps the running calls up to date; the returned function ends that. */
export function watchRunningCalls(): () => void {
  if (watchers++ === 0) {
    const timer = setInterval(() => void ask(), ASK_EVERY_MS)
    const unobserve = observeChatStream(note)
    stop = () => {
      clearInterval(timer)
      unobserve()
      state.rooms = {}
    }
    void ask()
  }
  let watching = true
  return () => {
    if (!watching) return
    watching = false
    if (--watchers === 0) stop?.()
  }
}
