// @vitest-environment node
// TWO people in one chat room press the call button. Each has the chat page's side of the call window
// (components/call-host.ts) and a window; behind both is one chat server held in memory, reached through the
// real routes, the real chat client and the real token service.
//
// The windows stand in for Element Call as pinned in docker/element-call/Dockerfile (v0.28.2, revision
// b4dd44bd, with matrix-js-sdk 3f05dc4d and matrix-widget-api 1.20.0) and do what that code does:
//  - at the start it READS the room state: the host advertises no 'org.matrix.msc2762_update_state', so
//    matrix-js-sdk src/embedded.ts:370-388 calls readStateEvents for every state type it may receive
//    (matrix-widget-api src/WidgetApi.ts readStateEvents: {type, state_key: true, room_ids});
//  - a LATER change arrives as a toWidget `send_event` with the whole event: embedded.ts:868-905 takes it
//    only when `room_id` is its room, and a state event in it updates the state (legacy mode, :884-886);
//  - it keeps a membership as state `org.matrix.msc3401.call.member` under `_<user>_<device>_m.call`
//    (element-call src/widget.ts sendState), with a delayed leave behind it;
//  - it takes its media token first and writes its membership after it (element-call
//    sdk/src/media-backend/livekit/LivekitBackend.ts:184-188);
//  - it counts a membership that has content, of a joined member (matrix-js-sdk
//    src/matrixrtc/MatrixRTCSession.ts:994-1012), and shows and plays that person only when the media
//    server has a participant `<sender>:<device_id>` (CallMembership.ts:147, element-call
//    sdk/src/media-backend/livekit/LivekitBackend.ts:241).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const BASE = 'http://matrix.test:8008'
const SERVICE_ENV: Record<string, string> = {
  MATRIX_URL: BASE, SYNAPSE_ADMIN_TOKEN: 'admin', SYNAPSE_ADMIN_BOT_USER_ID: '@bot:matrix.test',
  LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's'.repeat(32),
}
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('$lib/server/env/service-env', () => ({ serviceEnv: (name: string) => SERVICE_ENV[name] }))
vi.mock('$lib/server/tenant/context', () => ({
  getTenant: () => ({ id: 'tid', slug: 'alpha' }),
  currentTenantId: () => 'tid',
}))
vi.mock('$lib/server/messages/synapse-admin', () => ({
  getSynapseAdmin: () => ({ isRoomMember: async (room: string, user: string) => server.rooms.get(room)?.members.has(user) === true }),
}))
vi.mock('$lib/server/messages/backend', async () => {
  const { getMatrixClient } = await import('$lib/server/messages/matrix-client')
  // the sign-in of a person stands for their chat token
  return { getMessagesBackend: () => ({ matrix: () => Object.assign(Object.create(getMatrixClient()), { getMatrixToken: async (jwt: string) => jwt }) }) }
})

import { createCallHost, type CallHost } from '../../../lib/components/call-host'
import type { CallEvent } from '../../../lib/components/call-events'
import { getMatrixClient } from '$lib/server/messages/matrix-client'
import { POST as widgetAction } from './matrix-widget-action/+server'
import { GET as openIdRoute } from './openid-token/+server'
import { POST as sfuGet } from '../../livekit/jwt/sfu/get/+server'
import { GET as runningCallsRoute } from './running-calls/+server'

// ── the chat server ──────────────────────────────────────────────────────────────────────────────────
interface Levels { events: Record<string, number>; state_default: number; events_default: number }
interface Room { members: Set<string>; levels: Levels; state: Map<string, CallEvent> }

function chatServer() {
  const rooms = new Map<string, Room>()
  const log: CallEvent[] = []
  const delayed = new Map<string, { room: string; type: string; key: string; content: Record<string, unknown>; sender: string }>()
  let n = 0
  const userOf = (token: string) => `@${token}:matrix.test`
  // Synapse 1.166.0 keeps the answer to a sync for two minutes (config/cache.py sync_response_cache_duration,
  // handlers/sync.py response_cache) and gives it again to the same question of the same person. Only an empty
  // answer to a sync with a position is not kept. A read of a room's state or of the joined rooms is not cached.
  const syncCache = new Map<string, { until: number; body: unknown }>()
  const unreadable = new Set<string>()
  // rooms the person left after the list of their rooms was read: reading the state is refused
  const refused = new Set<string>()

  function append(room: string, sender: string, type: string, content: Record<string, unknown>, stateKey?: string): CallEvent {
    n++
    const event: CallEvent = { event_id: `$${n}`, type, sender, room_id: room, origin_server_ts: n, content, ...(stateKey === undefined ? {} : { state_key: stateKey }) }
    log.push(event)
    if (stateKey !== undefined) rooms.get(room)!.state.set(`${type}|${stateKey}`, event)
    return event
  }

  function addRoom(id: string, members: string[], override: Partial<Levels>) {
    const levels: Levels = { events: {}, state_default: 50, events_default: 0, ...override }
    rooms.set(id, { members: new Set(), levels, state: new Map() })
    for (const who of members) join(id, who)
  }
  function join(id: string, who: string) {
    rooms.get(id)!.members.add(userOf(who))
    append(id, userOf(who), 'm.room.member', { membership: 'join' }, userOf(who))
  }

  function leave(id: string, who: string) {
    append(id, userOf(who), 'm.room.member', { membership: 'leave' }, userOf(who))
    rooms.get(id)!.members.delete(userOf(who))
  }

  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const forbidden = () => answer({ errcode: 'M_FORBIDDEN', error: 'not allowed' }, 403)

  async function handle(input: string | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input))
    const path = url.pathname.split('/').map(decodeURIComponent)
    const who = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '').replace('Bearer ', '')
    const user = userOf(who)
    const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {}
    if (url.pathname.endsWith('/account/whoami')) return answer({ user_id: user })
    if (url.pathname.endsWith('/openid/request_token')) return answer({ access_token: who, token_type: 'Bearer', matrix_server_name: 'matrix.test', expires_in: 3600 })
    if (url.pathname.endsWith('/openid/userinfo')) return answer({ sub: userOf(url.searchParams.get('access_token')!) })
    if (url.pathname.endsWith('/notifications')) return answer({ notifications: [] })
    if (url.pathname.endsWith('/joined_rooms')) return answer({ joined_rooms: [...rooms].filter(([, r]) => r.members.has(user)).map(([id]) => id) })
    if (url.pathname.endsWith('/sync')) {
      const since = url.searchParams.get('since')
      const asked = `${who}${url.search}`
      const kept = syncCache.get(asked)
      if (kept && kept.until > Date.now()) return answer(kept.body)
      const join: Record<string, unknown> = {}
      for (const [id, room] of rooms) {
        if (!room.members.has(user)) continue
        const events = log.slice(since ? Number(since) : 0).filter((e) => e.room_id === id)
        join[id] = since ? { timeline: { events } } : { state: { events: [...room.state.values()] }, timeline: { events: [] } }
      }
      const result = { next_batch: String(log.length), rooms: { join } }
      if (!since || String(log.length) !== since) syncCache.set(asked, { until: Date.now() + 120_000, body: result })
      return answer(result)
    }
    const at = path.indexOf('rooms')
    if (at >= 0) {
      const id = path[at + 1]!
      const room = rooms.get(id)
      if (!room?.members.has(user)) return forbidden()
      const [verb, type, key] = [path[at + 2], path[at + 3]!, path[at + 4]!]
      if (verb === 'state' && type === undefined && refused.has(id)) return forbidden()
      if (verb === 'state' && type === undefined) return unreadable.has(id) ? answer({ errcode: 'M_UNKNOWN' }, 500) : answer([...room.state.values()])
      if (verb === 'state') {
        if ((room.levels.events[type] ?? room.levels.state_default) > 0) return forbidden()
        if (key.startsWith('@') && key !== user) return forbidden()
        if (url.searchParams.has('org.matrix.msc4140.delay')) {
          const delayId = `delay-${++n}`
          delayed.set(delayId, { room: id, type, key, content: body, sender: user })
          return answer({ delay_id: delayId })
        }
        return answer({ event_id: append(id, user, type, body, key).event_id })
      }
      if (verb === 'send' || verb === 'redact') {
        const sent = verb === 'send' ? type : 'm.room.redaction'
        if ((room.levels.events[sent] ?? room.levels.events_default) > 0) return forbidden()
        return answer({ event_id: append(id, user, sent, verb === 'send' ? body : { ...body, redacts: type }).event_id })
      }
    }
    return answer({ errcode: 'M_UNRECOGNIZED' }, 404)
  }

  /** The window that restarted a delayed leave is gone: the server sends it. */
  function fireDelayedLeaves(who: string) {
    for (const [id, d] of delayed) {
      if (d.sender !== userOf(who)) continue
      delayed.delete(id)
      append(d.room, d.sender, d.type, d.content, d.key)
    }
  }
  return { rooms, addRoom, join, leave, append, handle, fireDelayedLeaves, userOf, unreadable, refused }
}
let server: ReturnType<typeof chatServer>

/** The identities the media server has in its rooms, from the tokens the token service gave out. */
let sfu: Map<string, Set<string>>

// What the window asks to receive (element-call b4dd44bd src/widget.ts: receiveState and receiveEvent). It
// answers the host's 'capabilities' request with it: the request again, with a `response` (matrix-widget-api
// 1.20.0 src/transport/PostmessageTransport.ts reply). The strings are spelled as that library builds them
// (src/models/WidgetEventCapability.ts): `state_event` for state, `event` for the timeline.
const ASKED = [
  ...['m.room.create', 'm.room.name', 'm.room.member', 'm.room.encryption', 'org.matrix.msc3401.call.member'].map((t) => `org.matrix.msc2762.receive.state_event:${t}`),
  ...[
    'org.matrix.rageshake_request', 'io.element.call.encryption_keys', 'm.reaction', 'm.room.redaction',
    'io.element.call.reaction', 'org.matrix.msc4310.rtc.decline', 'org.matrix.msc4143.rtc.member',
  ].map((t) => `org.matrix.msc2762.receive.event:${t}`),
]

// ── one person: the chat page's host, the chat stream of their page, and the call window ──────────────
function person(who: string, roomId: string) {
  let callRoom = roomId // what the page's call is in
  const userId = server.userOf(who)
  const state = new Map<string, CallEvent>()
  const timeline: CallEvent[] = []
  const received: CallEvent[] = []
  const answers = new Map<string, (response: unknown) => void>()
  let call = 0
  let since: string | undefined
  let credentials: Parameters<Parameters<typeof createCallHost>[0]['setCredentials']>[0] | null = null
  const locals = { auth: async () => ({ accessToken: who }) }
  let answersHeld: Promise<void> | null = null
  let heldType: string | undefined
  /** The next answers of the server to this page (only those to a read of `type`, if named) stay on their way until the returned function is called. */
  function holdAnswers(type?: string) {
    let release!: () => void
    answersHeld = new Promise((done) => (release = done))
    heldType = type
    return release
  }

  const host: CallHost = createCallHost({
    widgetId: 'element-call-pip',
    roomId: () => callRoom,
    credentials: () => credentials,
    setCredentials: (c) => (credentials = c),
    hangUp: () => {},
    fetch: (async (path: string, init?: RequestInit) => {
      const request = new Request(`http://page.test${path}`, init)
      const route = path === '/api/video/openid-token' ? openIdRoute : widgetAction
      const response = await route({ locals, request } as never)
      const asked = init?.body ? (JSON.parse(init.body as string) as { type?: string }) : {}
      if (heldType === undefined || asked.type === heldType) await answersHeld
      return response
    }) as typeof fetch,
  })

  const put = (e: CallEvent) => (e.state_key === undefined ? timeline.push(e) : state.set(`${e.type}|${e.state_key}`, e))
  /** What the host posts into the window. */
  function receive(message: unknown) {
    const m = structuredClone(message) as { api: string; action: string; requestId: string; response?: unknown; data?: { room_id?: string; state?: CallEvent[] } & Partial<CallEvent> }
    if (m.api === 'fromWidget') return answers.get(m.requestId)?.(m.response)
    if (m.action === 'capabilities') host.handle({ ...m, response: { capabilities: ASKED } }, receive)
    if (m.action === 'send_event') {
      const event = m.data as CallEvent
      received.push(event)
      if (event.room_id === roomId) put(event)
    }
    if (m.action === 'update_state') for (const event of m.data!.state!) if (event.room_id === roomId) put(event)
  }
  function ask<T>(action: string, data: unknown = {}): Promise<T> {
    const requestId = `${who}-${++call}`
    return new Promise<T>((resolve) => {
      answers.set(requestId, resolve as (r: unknown) => void)
      host.handle({ api: 'fromWidget', widgetId: 'element-call-pip', requestId, action, data }, receive)
    })
  }

  const memberKey = `_${userId}_ECPIP_m.call`
  const membership = (content: Record<string, unknown>, delay?: number) =>
    ask<{ event_id?: string; delay_id?: string; error?: { message: string } }>('send_event', {
      type: 'org.matrix.msc3401.call.member', state_key: memberKey, content, room_id: roomId, delay,
    })

  /** One batch of the chat page's stream, as VideoCallPip hands it to the host. */
  async function tick() {
    const batch = await getMatrixClient().sync(who, since)
    const first = since === undefined
    since = batch.nextBatch
    await host.takeBatch(batch, first)
  }

  /** The window's page is there; it has not read the room yet. */
  async function load() {
    await ask('supported_api_versions')
    await ask('content_loaded')
  }
  // all types at once, each answer put in as it comes (matrix-js-sdk 3f05dc4d src/embedded.ts:370-388, Promise.all)
  async function read() {
    await Promise.all(
      ['m.room.create', 'm.room.name', 'm.room.member', 'm.room.encryption', 'org.matrix.msc3401.call.member'].map(async (type) => {
        const { events } = await ask<{ events: CallEvent[] }>('org.matrix.msc2876.read_events', { type, state_key: true, room_ids: [roomId] })
        events.forEach(put)
      }),
    )
    // what the host held for the window goes out just after it answered the last read
    await new Promise((done) => setTimeout(done))
  }
  async function open() {
    await load()
    await read()
  }
  /** The frame loads a new window into the same page, as when the language changes during a call; it has not read the room yet. */
  async function reload() {
    state.clear()
    timeline.length = 0
    received.length = 0
    await load()
  }

  async function joinCall(): Promise<{ error?: { message: string } }> {
    const openid = await ask<Record<string, unknown>>('get_openid')
    const res = await sfuGet({ request: new Request('http://page.test/livekit/jwt/sfu/get', { method: 'POST', body: JSON.stringify({ room: roomId, openid_token: openid, device_id: 'ECPIP' }) }) } as never)
    const { jwt } = (await res.json()) as { jwt: string }
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { sub: string; video: { room: string } }
    sfu.set(claims.video.room, (sfu.get(claims.video.room) ?? new Set()).add(claims.sub))
    await membership({}, 18_000)
    return membership({ application: 'm.call', call_id: '', scope: 'm.room', device_id: 'ECPIP', expires: 14_400_000 })
  }

  /** The people whose membership the window counts. */
  const name = (userId: string) => userId.slice(1).split(':')[0]!
  const byName = (a: string, b: string) => a.localeCompare(b)
  const members = () =>
    [...state.values()]
      .filter((e) => e.type === 'org.matrix.msc3401.call.member' && Object.keys(e.content).length > 0)
      .filter((e) => state.get(`m.room.member|${e.sender}`)?.content.membership === 'join')
  return {
    startCallIn: (id: string) => (callRoom = id),
    close: () => ask('io.element.close'),
    host, userId, received, timeline, open, load, reload, read, tick, joinCall, holdAnswers,
    /** One read of the window, of a type it may receive. */
    readOne: (type: string) => ask<{ events: CallEvent[] }>('org.matrix.msc2876.read_events', { type, room_ids: [roomId] }),
    inCall: () => members().map((e) => name(e.sender)).toSorted(byName),
    /** The others whose picture and sound the window gets. */
    hears: () =>
      members()
        .filter((e) => e.sender !== userId && [...sfu.values()].some((ids) => ids.has(`${e.sender}:${String(e.content.device_id)}`)))
        .map((e) => name(e.sender))
        .toSorted(byName),
    leaveCall: () => membership({}),
    send: (type: string, content: Record<string, unknown>, redacts?: string) =>
      ask<{ event_id?: string; error?: { message: string } }>('send_event', { type, content, redacts, room_id: roomId }),
  }
}

const ROOM = '!committee:matrix.test'
const OTHER = '!other:matrix.test'
/** The levels createRoom gives a room, as the product asks the chat server for them. */
async function productLevels(): Promise<Partial<Levels>> {
  let asked: { power_level_content_override?: Partial<Levels> } = {}
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/createRoom')) asked = JSON.parse(init!.body as string)
    return new Response(JSON.stringify({ room_id: ROOM }))
  }))
  await getMatrixClient().createRoom('Committee', '')
  return asked.power_level_content_override!
}

beforeEach(async () => {
  const levels = await productLevels()
  server = chatServer()
  sfu = new Map()
  server.addRoom(ROOM, ['anna', 'ben'], levels)
  server.addRoom(OTHER, ['anna', 'cara'], levels)
  vi.stubGlobal('fetch', vi.fn(server.handle))
})
afterEach(() => vi.unstubAllGlobals())

async function annaInCall() {
  const anna = person('anna', ROOM)
  await anna.tick()
  await anna.open()
  await anna.joinCall()
  return anna
}
async function benJoins() {
  const ben = person('ben', ROOM)
  await ben.tick()
  await ben.open()
  await ben.joinCall()
  return ben
}

describe('two people press the call button in the same room', () => {
  it('each learns of the other: the second at the start, the first when the second joins', async () => {
    const anna = await annaInCall()
    expect(anna.inCall()).toEqual(['anna'])
    const ben = await benJoins()
    await anna.tick()

    expect(ben.inCall()).toEqual(['anna', 'ben'])
    expect(anna.inCall()).toEqual(['anna', 'ben'])
    expect(sfu.size).toBe(1)
    expect(anna.hears()).toEqual(['ben'])
    expect(ben.hears()).toEqual(['anna'])
  })

  it('a change that reaches the page before its window has read the room is kept for it', async () => {
    const anna = person('anna', ROOM)
    await anna.tick()
    const ben = await benJoins()
    await anna.tick()
    expect(anna.received).toEqual([])
    await anna.open()
    expect(anna.inCall()).toEqual(['ben'])
    expect(ben.inCall()).toEqual(['ben'])
  })

  it('what arrives after the window has loaded and before it has read the room is handed over after the read', async () => {
    const anna = person('anna', ROOM)
    const ben = person('ben', ROOM)
    await anna.tick()
    await anna.load()
    const hand = await ben.send('m.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$x', key: 'h' } })
    await anna.tick()
    expect(anna.received).toEqual([])
    await anna.read()
    expect(anna.received.map((e) => e.event_id)).toEqual([hand.event_id])
  })

  it('a join held for the window is not replayed after the leave the window has read', async () => {
    const anna = person('anna', ROOM)
    await anna.tick()
    await anna.load()
    const ben = await benJoins()
    await anna.tick()
    await ben.leaveCall()
    await anna.read()
    expect(anna.inCall()).toEqual([])
  })

  it('both press at about the same time: each reads an empty room, joins, and hears of the other', async () => {
    const anna = person('anna', ROOM)
    const ben = person('ben', ROOM)
    await anna.tick()
    await ben.tick()
    await anna.open()
    await ben.open()
    expect([anna.inCall(), ben.inCall()]).toEqual([[], []])
    await anna.joinCall()
    await ben.joinCall()
    await anna.tick()
    await ben.tick()

    expect(anna.inCall()).toEqual(['anna', 'ben'])
    expect(ben.inCall()).toEqual(['anna', 'ben'])
    expect(sfu.size).toBe(1)
    expect(anna.hears()).toEqual(['ben'])
    expect(ben.hears()).toEqual(['anna'])
  })

  it('one who leaves is gone for the other, also when the window just disappears', async () => {
    const anna = await annaInCall()
    const ben = await benJoins()
    await ben.leaveCall()
    await anna.tick()
    expect(anna.inCall()).toEqual(['anna'])

    await ben.joinCall()
    await anna.tick()
    expect(anna.inCall()).toEqual(['anna', 'ben'])
    server.fireDelayedLeaves('ben') // no restart reaches the server any more: it sends the leave itself
    await anna.tick()
    expect(anna.inCall()).toEqual(['anna'])
  })

  // An event of the key type that somebody sends into the room is handed on like any other. It is NOT how the
  // pinned window passes its keys: matrix-js-sdk 3f05dc4d src/matrixrtc/MatrixRTCSession.ts builds only the
  // ToDeviceKeyTransport, which sends them encrypted to devices and takes no other (ToDeviceKeyTransport.ts).
  // The host carries no to-device messages. The rooms of a call are not encrypted, so the window uses no keys.
  it('reactions, redactions and events sent into the room by the other arrive', async () => {
    const anna = await annaInCall()
    const ben = await benJoins()
    await ben.send('io.element.call.encryption_keys', { keys: [{ index: 0, key: 'a2V5' }] })
    const hand = await ben.send('m.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$x', key: 'h' } })
    await ben.send('io.element.call.reaction', { emoji: 'ok' })
    await ben.send('m.room.redaction', {}, hand.event_id)
    await anna.tick()

    const fromBen = anna.timeline.filter((e) => e.sender === ben.userId)
    expect(fromBen.map((e) => e.type)).toEqual(['io.element.call.encryption_keys', 'm.reaction', 'io.element.call.reaction', 'm.room.redaction'])
    expect(fromBen.at(-1)!.redacts).toBe(hand.event_id)
  })

  it('what the own window sent is not handed to it a second time', async () => {
    const anna = await annaInCall()
    const sent = await anna.send('m.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$x', key: 'h' } })
    await anna.tick()
    expect(anna.timeline.filter((e) => e.event_id === sent.event_id)).toHaveLength(1)
  })

  it('nor when the stream brings it back before the server has answered the send', async () => {
    const anna = await annaInCall()
    const ben = await benJoins()
    await anna.tick()
    const release = anna.holdAnswers()
    const sending = anna.send('m.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: '$x', key: 'h' } })
    await new Promise((done) => setTimeout(done))
    const other = await ben.send('io.element.call.reaction', { emoji: 'ok' })
    // the same person, not this window: waits like the own echo, and is not lost
    const elsewhere = server.append(ROOM, anna.userId, 'm.reaction', {})
    await anna.tick()
    // what the other did in the meantime is not kept waiting
    expect(anna.timeline.map((e) => e.event_id)).toContain(other.event_id)
    release()
    const sent = await sending
    await new Promise((done) => setTimeout(done))
    expect(anna.timeline.filter((e) => e.event_id === sent.event_id)).toHaveLength(1)
    expect(anna.timeline.filter((e) => e.event_id === elsewhere.event_id)).toHaveLength(1)
  })

  it('a change the stream missed while it was reconnecting is read again', async () => {
    const anna = await annaInCall()
    await benJoins()
    const reopened = await getMatrixClient().sync('anna') // a new stream: its first batch names no call events
    await anna.host.takeBatch(reopened, true)
    expect(anna.inCall()).toEqual(['anna', 'ben'])
  })

  it('an older membership never replaces the newer one the window read', async () => {
    const anna = await annaInCall()
    const ben = await benJoins()
    const old = await getMatrixClient().sync('anna', '0')
    await ben.leaveCall()
    await anna.tick()
    await anna.host.takeBatch(old, false)
    expect(anna.inCall()).toEqual(['anna'])
  })

  it('nothing of another room and nothing of a type the window was not granted arrives', async () => {
    const anna = await annaInCall()
    await anna.tick() // her own membership comes back
    const before = anna.received.length
    server.append(OTHER, server.userOf('cara'), 'org.matrix.msc3401.call.member', { device_id: 'ECPIP' }, `_${server.userOf('cara')}_ECPIP_m.call`)
    server.append(OTHER, server.userOf('cara'), 'io.element.call.encryption_keys', {})
    server.append(ROOM, server.userOf('ben'), 'm.room.message', { msgtype: 'm.text', body: 'hello' })
    server.append(ROOM, server.userOf('ben'), 'm.room.power_levels', {}, '')
    await anna.tick()
    // and not when a batch names them anyway
    const stray = (room: string, type: string): CallEvent => ({ event_id: `$stray-${type}-${room}`, type, sender: server.userOf('ben'), room_id: room, origin_server_ts: 999, content: {} })
    await anna.host.takeBatch({ rooms: [{ roomId: OTHER, callEvents: [stray(OTHER, 'm.reaction')] }, { roomId: ROOM, callEvents: [stray(OTHER, 'm.reaction'), stray(ROOM, 'm.room.message'), stray(ROOM, 'm.room.power_levels')] }] }, false)
    expect(anna.received.slice(before)).toEqual([])
  })

  it('what is handed on is what the window asked to receive', async () => {
    const anna = await annaInCall()
    await anna.tick()
    const before = anna.received.length
    server.append(ROOM, server.userOf('ben'), 'org.matrix.msc3401.call', {}, '')
    server.append(ROOM, server.userOf('ben'), 'org.matrix.msc4310.rtc.decline', {})
    await anna.tick()
    expect(anna.received.slice(before).map((e) => e.type)).toEqual(['org.matrix.msc4310.rtc.decline'])
  })

  it('nothing more is handed on after the window has said that the call is over', async () => {
    const anna = await annaInCall()
    await anna.tick()
    await anna.close()
    const before = anna.received.length
    await benJoins()
    await anna.tick()
    expect(anna.received.slice(before)).toEqual([])
  })

  it('for a call in another room nothing is handed on before the new window has read that room', async () => {
    const anna = await annaInCall()
    await anna.tick()
    const before = anna.received.length
    anna.startCallIn(OTHER)
    server.append(OTHER, server.userOf('cara'), 'm.reaction', {})
    await anna.tick()
    expect(anna.received.slice(before)).toEqual([])
  })

  it('a window loaded again during the call: a leave while it reads the room is not overtaken by that read', async () => {
    const anna = await annaInCall()
    const ben = await benJoins()
    await anna.tick()
    await anna.reload()
    const release = anna.holdAnswers()
    const reading = anna.read()
    await new Promise((done) => setTimeout(done))
    await ben.leaveCall()
    await anna.tick()
    release()
    await reading
    expect(anna.inCall()).toEqual(['anna'])
  })

  it('a read the earlier window asked for, answered after the window loaded again, does not open the way for the new one; its own read does', async () => {
    const anna = person('anna', ROOM)
    await anna.tick()
    await anna.load()
    const release = anna.holdAnswers()
    const earlier = anna.read()
    await new Promise((done) => setTimeout(done))
    await anna.reload()
    release()
    await earlier
    const ben = await benJoins()
    await anna.tick()
    expect(anna.received).toEqual([])
    await anna.read()
    await ben.leaveCall()
    await anna.tick()
    expect(anna.inCall()).toEqual([])
  })

  it('after the window loaded again, a read of another type does not open the way before it has read the call members', async () => {
    const anna = await annaInCall()
    await anna.tick()
    await anna.reload()
    await anna.readOne('m.room.name')
    await benJoins()
    await anna.tick()
    expect(anna.received).toEqual([])
  })

  it('one who leaves the room while the window still reads its members is not counted again by that read', async () => {
    await benJoins()
    const anna = person('anna', ROOM)
    await anna.tick()
    await anna.load()
    const release = anna.holdAnswers('m.room.member')
    const reading = anna.read()
    await new Promise((done) => setTimeout(done))
    server.leave(ROOM, 'ben')
    await anna.tick()
    release()
    await reading
    expect(anna.inCall()).toEqual([])
  })

  it('a read of another type that ends before the window has read the call members does not open the way', async () => {
    const anna = person('anna', ROOM)
    await anna.tick()
    await anna.load()
    await anna.readOne('m.reaction')
    await benJoins()
    await anna.tick()
    expect(anna.received).toEqual([])
  })

  it('an ordinary member may join: the room the product makes lets them write their membership', async () => {
    const anna = await annaInCall()
    expect(anna.inCall()).toEqual(['anna'])
  })

  it('in a room without those levels the window is told that the server refused', async () => {
    server.addRoom('!bare:matrix.test', ['anna'], {})
    const anna = person('anna', '!bare:matrix.test')
    await anna.open()
    expect((await anna.joinCall()).error?.message).toBe('not allowed')
  })
})

describe('a call that is running is announced to the room', () => {
  type Told = { roomId: string; name: string; members: Array<{ until: number | null }> }
  const ask = async (who: string) => {
    const res = await runningCallsRoute({ locals: { auth: async () => ({ accessToken: who }) } } as never)
    return { status: res.status, rooms: ((await res.json()) as { rooms?: Told[] }).rooms ?? [] }
  }
  /** The calls the chat page of `who` is told are running. */
  const announced = async (who: string) =>
    (await ask(who)).rooms
      .map((room) => ({ ...room, members: room.members.filter((m) => m.until !== null && m.until > Date.now()) }))
      .filter((room) => room.members.length > 0)
  // the server's clock in this test is a counter: a membership of now, as the window writes it
  beforeEach(() => vi.spyOn(Date, 'now').mockReturnValue(1_000))
  afterEach(() => vi.restoreAllMocks())

  it('to a member who has not joined, with the room to join, and not to anybody outside the room', async () => {
    server.append(ROOM, '@anna:matrix.test', 'm.room.name', { name: 'Finance committee' }, '')
    await annaInCall()
    const [call, ...more] = await announced('ben')
    expect(more).toEqual([])
    expect(call).toMatchObject({ roomId: ROOM, name: 'Finance committee' })
    expect(call!.members).toHaveLength(1)
    expect(await announced('cara')).toEqual([])
    expect((await ask('cara')).rooms.map((r) => r.roomId)).toEqual([OTHER])
  })

  it('is told on the next question after somebody joined, and gone on the next after they left', async () => {
    expect(await announced('ben')).toEqual([])
    const anna = await annaInCall()
    expect((await announced('ben')).map((r) => r.roomId)).toEqual([ROOM])
    await anna.leaveCall()
    expect(await announced('ben')).toEqual([])
  })

  it('does not count somebody who is no longer in the room', async () => {
    await annaInCall()
    server.leave(ROOM, 'anna')
    expect(await announced('ben')).toEqual([])
  })

  it('leaves out a room the person left after the list of their rooms was read', async () => {
    server.join(OTHER, 'ben')
    await annaInCall()
    server.refused.add(OTHER)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await ask('ben')).rooms.map((r) => r.roomId)).toEqual([ROOM])
  })

  it('still names the other rooms when one cannot be read, and keeps that one in the list', async () => {
    server.join(OTHER, 'ben')
    await annaInCall()
    server.unreadable.add(OTHER)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { status, rooms } = await ask('ben')
    expect(status).toBe(200)
    expect(rooms.map((r) => r.roomId)).toEqual([ROOM, OTHER])
    expect((await announced('ben')).map((r) => r.roomId)).toEqual([ROOM])
  })

  it('goes away when the last person has left, or the server has sent the leave of a window that is gone', async () => {
    const anna = await annaInCall()
    const ben = await benJoins()
    await anna.leaveCall()
    expect((await announced('ben'))[0]!.members).toHaveLength(1)
    server.fireDelayedLeaves('ben')
    expect(await announced('anna')).toEqual([])
    void ben
  })

  it('leaves out a membership that ran out', async () => {
    await annaInCall()
    vi.mocked(Date.now).mockReturnValue(14_400_000 + 1_000_000)
    expect(await announced('ben')).toEqual([])
  })
})
