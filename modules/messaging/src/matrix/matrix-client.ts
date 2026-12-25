// services/messages/src/matrix/matrix-client.ts
// Leaf-side thin Matrix Client-Server API forwarder. Standalone (node built-ins +
// global fetch only — no SvelteKit, no workspace deps): the leaf reads its own
// MATRIX_URL from env and performs the CS-API op AS the per-request user (or the
// admin bot). This is the forwarding the MESSAGES_BACKEND=service cutover wires
// into http/dispatch.ts's router.
//
// Mirrors the kernel gremion-ui/src/lib/server/messages/matrix-client.ts CS calls
// + response NORMALIZATION (sync/getMessages filtering, unread counting) so the
// leaf returns the SAME shapes the kernel MatrixClient returns — stripped of the
// per-tenant client registry + token cache (the leaf resolves tenant/config per
// request from headers + env; a token cache is unnecessary because the kernel
// caches the exchanged token on its side).

import { randomUUID } from 'node:crypto'
import { parseFiles, type MessageFile, type StoredFile } from './file-events.js'
import {
  isPollType,
  parsePollStart,
  POLL_END,
  POLL_RESPONSE,
  POLL_START,
  readPoll,
  readPollEndIds,
  type PollData,
  type PollInfo,
} from './poll-events.js'
import { findOwn, findSent, SEND_ID } from './send-once.js'

const DEFAULT_MATRIX_URL = 'http://matrix:8008'

// Votes are timeline events too. The first sync (no since) therefore names the types the conversation shows
// and asks for 30 of them; redactions are among them, so that a page also learns what was deleted while it
// was disconnected. The server applies this type list after loading and looks at the newest 300 events of a
// room at most (Synapse 1.166, handlers/sync.py: 5 rounds of twice the limit), so a room with many votes can
// arrive with few or no messages. A running sync takes every type: redactions, votes and poll ends come with it.
const FIRST_SYNC_FILTER = JSON.stringify({
  room: { timeline: { limit: 30, types: ['m.room.message', POLL_START, 'm.room.redaction'] } }
})
const LIVE_SYNC_FILTER = JSON.stringify({ room: { timeline: { limit: 50 } } })
// The history route filters in the database: a page holds 50 messages and polls, however many votes lie between.
const HISTORY_FILTER = JSON.stringify({ types: ['m.room.message', POLL_START] })

/** The Synapse base URL from the leaf's OWN env (trailing slash stripped). */
export function matrixBaseUrl(): string {
  return (process.env.MATRIX_URL ?? DEFAULT_MATRIX_URL).replace(/\/$/, '')
}

/** A normalized Matrix message event (mirrors the kernel MatrixMessage). */
export interface MatrixMessage {
  eventId: string
  sender: string
  senderDisplayName: string
  type: string
  body: string
  url?: string
  ts: number
  /** Set on a redacted message, which has an empty body and no url. */
  deleted?: boolean
  /** Whether the caller sent this message. */
  own?: boolean
  /** Set on a poll: type is then the poll's event type and body its question. */
  poll?: PollInfo
  /** Set on a message with files: body is then the text that goes with them. */
  files?: MessageFile[]
}

/** One event as read by getEvent (mirrors the kernel MatrixEventInfo). */
interface MatrixEventInfo {
  sender: string
  type: string
  deleted: boolean
  /** Who redacted it, set beside `deleted` when the chat server says it. */
  redactedBy?: string
  /** The files of a message that has some, with their address in the chat server; not set when redacted. */
  files?: StoredFile[]
}

/** A file of the chat server as it is passed on (mirrors the kernel MediaDownload). */
interface MediaDownload {
  body: ReadableStream<Uint8Array>
  /** The length of the file; null when the chat server does not say it. */
  size: number | null
  contentType: string
}

// A timeline event as Synapse serves it (mirrors the kernel).
interface RawTimelineEvent {
  event_id: string
  sender: string
  type: string
  content: {
    body?: string
    msgtype?: string
    url?: string
    redacts?: unknown
    'm.relates_to'?: { rel_type?: unknown; event_id?: unknown }
  }
  origin_server_ts: number
  redacts?: unknown
  unsigned?: { redacted_because?: unknown }
}

function toMessage(e: RawTimelineEvent): MatrixMessage {
  const message: MatrixMessage = {
    eventId: e.event_id,
    sender: e.sender,
    senderDisplayName: e.sender,
    type: e.content.msgtype ?? e.type,
    body: e.content.body ?? '',
    url: undefined,
    ts: e.origin_server_ts,
  }
  if (e.unsigned?.redacted_because) return { ...message, body: '', deleted: true }
  const parsed = e.type === 'm.room.message' ? parseFiles(e.content) : null
  if (!parsed) return message
  // The address of a file in the chat server stays on the server: the page asks for it by message and place.
  return { ...message, body: parsed.text, files: parsed.files.map(({ mxc: _mxc, ...file }) => file) }
}

/** The event ids that the m.room.redaction events of a timeline point at. */
function redactedIds(events: RawTimelineEvent[]): string[] {
  return events
    .filter((e) => e.type === 'm.room.redaction')
    .map((e) => e.redacts ?? e.content?.redacts)
    .filter((id): id is string => typeof id === 'string' && id !== '')
}

/** A timeline event as entries of the conversation: a message or a poll start gives one. Anything else gives
 *  none, and so do an edit of a poll (made in another client) and a poll that cannot be shown. */
function toEntries(e: RawTimelineEvent): MatrixMessage[] {
  if (e.type === 'm.room.message') return [toMessage(e)]
  if (e.type !== POLL_START) return []
  // A poll keeps its event type: it has no msgtype.
  const entry = { ...toMessage(e), type: e.type }
  // A redacted start has an empty content: it is a deleted message, so this comes before the content is read.
  if (entry.deleted) return [entry]
  if (e.content['m.relates_to']?.rel_type === 'm.replace') return []
  const poll = parsePollStart(e.content, e.origin_server_ts)
  return poll ? [{ ...entry, body: poll.question, poll }] : []
}

/** The polls that got a vote or an end in a timeline, each once. No sender and no answer goes with them. */
function updatedPollIds(events: RawTimelineEvent[]): string[] {
  const ids = events
    .filter((e) => e.type === POLL_RESPONSE || e.type === POLL_END)
    .map((e) => e.content?.['m.relates_to'])
    .map((relation) => (relation?.rel_type === 'm.reference' ? relation.event_id : undefined))
    .filter((id): id is string => typeof id === 'string' && id !== '')
  return [...new Set(ids)]
}

/** A normalized /sync snapshot (mirrors the kernel SyncResponse). */
export interface SyncResponse {
  nextBatch: string
  rooms: {
    roomId: string
    events: MatrixMessage[]
    unreadCount: number
    /** Ids of events redacted in this batch, empty when there is none. */
    redactions: string[]
    /** Ids of polls with a vote or an end in this batch, empty when there is none. */
    pollUpdates: string[]
    /** Set only when the chat server cut this timeline off (more happened than the batch holds): where the
     *  history before the batch begins, a `from` for the history. */
    cutOffAt?: string
  }[]
}

export interface MatrixClientOptions {
  /** Synapse base URL (e.g. from matrixBaseUrl()). */
  baseUrl: string
  /** Optional server admin token for admin-scoped CS/media calls. */
  adminToken?: string
  /** Optional Synapse server name (for createRoom alias adoption). */
  serverName?: string
}

export interface MatrixLeafClient {
  /** Exchange a Keycloak JWT for a Synapse access token (JWT login). */
  getMatrixToken(keycloakJwt: string, deviceId?: string): Promise<string>
  /** Low-level CS-API round-trip (JSON in/out) as `token`. */
  cs(method: string, path: string, token: string, body?: unknown): Promise<unknown>
  /** Resolve a token's Matrix user id + device id via /account/whoami. */
  whoami(token: string): Promise<{ userId: string; deviceId: string }>
  /** Long-poll /sync → the normalized SyncResponse. */
  sync(userToken: string, since?: string): Promise<SyncResponse>
  /** The caller's joined room ids. */
  getJoinedRooms(userToken: string): Promise<string[]>
  /** Per-room unread *message* counts (excludes membership invites). */
  unreadMessageCountsByRoom(userToken: string): Promise<Map<string, number>>
  /** Room message history (dir=b). */
  getMessages(userToken: string, roomId: string, from?: string): Promise<{ messages: MatrixMessage[]; end: string }>
  /** Read one event of a room; null when there is none. */
  getEvent(userToken: string, roomId: string, eventId: string): Promise<MatrixEventInfo | null>
  /** Redact an event as the user. */
  redactEvent(userToken: string, roomId: string, eventId: string, reason?: string): Promise<void>
  /** A poll with all its votes; null when the event is no poll to show. */
  getPoll(userToken: string, roomId: string, eventId: string): Promise<PollData | null>
  /** The ids of a poll's ends, also when its start is redacted. */
  getPollEndIds(userToken: string, roomId: string, eventId: string): Promise<string[]>
  /** Whether one of the newest messages of the person in the room holds one of the files. */
  holdsFile(userToken: string, roomId: string, mxcs: string[]): Promise<boolean>
  /** Send a message → the new event id; with a transaction id, a repeat of it makes no second one. firstTry says
   *  that the id is new, so that there is nothing to look for; leave it out whenever that is not known. */
  sendMessage(userToken: string, roomId: string, content: Record<string, unknown>, txnId?: string, firstTry?: boolean): Promise<string>
  /** Send a poll start, vote or end → the new event id. Any other type is refused. */
  sendPollEvent(userToken: string, roomId: string, type: string, content: Record<string, unknown>, txnId?: string, firstTry?: boolean): Promise<string>
  /** Advance the user's read markers in a room. */
  setReadMarker(userToken: string, roomId: string, eventId: string): Promise<void>
  /** Set/clear the typing indicator for a user in a room. */
  sendTyping(userToken: string, roomId: string, userId: string, typing: boolean): Promise<void>
  /** Upload media as the user → the mxc:// URI. */
  uploadMedia(userToken: string, data: ArrayBuffer, mimeType: string, filename: string): Promise<string>
  /** Download media (admin token) → stream, length and content type; null when the file is gone. */
  downloadMedia(mxcUri: string): Promise<MediaDownload | null>
  /** Create (or idempotently adopt by alias) a room as the admin bot → roomId. */
  createRoom(name: string, topic: string, aliasLocalpart?: string): Promise<string>
  /** Invite a user to a room as the admin bot (idempotent). */
  inviteUser(roomId: string, userId: string): Promise<void>
  /** Join a room with the user's own token (idempotent). */
  joinRoom(userToken: string, roomIdOrAlias: string): Promise<void>
}

/** A non-2xx Synapse response, carrying the Matrix errcode so dispatch can hand
 *  the kernel a structured token-invalidation signal (M_UNKNOWN_TOKEN).
 *  `userToken` is true only when the rejected bearer was a per-request USER
 *  token (never the admin token, never a tokenless login). */
export class MatrixHttpError extends Error {
  constructor(message: string, readonly status: number, readonly errcode?: string, readonly userToken = false) {
    super(message)
    this.name = 'MatrixHttpError'
  }
}

export function createMatrixClient(opts: MatrixClientOptions): MatrixLeafClient {
  const baseUrl = opts.baseUrl.replace(/\/$/, '')
  const adminToken = opts.adminToken ?? ''
  const serverName = opts.serverName ?? ''

  async function cs(method: string, path: string, token: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const res = await fetch(baseUrl + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; errcode?: string }
      // Without the query: the app logs this text, and the query of a read can name a chat id.
      throw new MatrixHttpError(`Matrix ${method} ${path.split('?')[0]} → ${res.status}: ${err.error ?? ''}`, res.status, err.errcode, token !== '')
    }
    if (res.status === 204) return null
    return res.json()
  }

  async function getMatrixToken(keycloakJwt: string, deviceId?: string): Promise<string> {
    const loginBody: Record<string, unknown> = { type: 'org.matrix.login.jwt', token: keycloakJwt }
    if (deviceId) loginBody.device_id = deviceId
    const res = await cs('POST', '/_matrix/client/v3/login', '', loginBody)
    return (res as { access_token: string }).access_token
  }

  async function whoami(token: string): Promise<{ userId: string; deviceId: string }> {
    const res = (await cs('GET', '/_matrix/client/v3/account/whoami', token)) as {
      user_id?: string
      device_id?: string
    }
    return { userId: res.user_id ?? '', deviceId: res.device_id ?? '' }
  }

  async function getRoomIdByAlias(alias: string): Promise<string | null> {
    const res = await fetch(`${baseUrl}/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    if (res.status === 404) return null
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(`Matrix GET directory/room/${alias} → ${res.status}: ${err.error ?? ''}`)
    }
    return ((await res.json()) as { room_id: string }).room_id
  }

  async function unreadMessageCountsByRoom(userToken: string): Promise<Map<string, number>> {
    const counts = new Map<string, number>()
    try {
      const raw = (await cs('GET', '/_matrix/client/v3/notifications?limit=1000', userToken)) as {
        notifications?: Array<{ room_id?: string; read?: boolean; event?: RawTimelineEvent }>
      }
      for (const n of raw.notifications ?? []) {
        if (n.read) continue
        const type = n.event?.type
        // A new poll counts like a message. The server also marks the end of a poll as notifying; this list leaves it out.
        if (type !== 'm.room.message' && type !== 'm.room.encrypted' && type !== POLL_START) continue
        // A poll start the conversation does not show (an edit, or one that cannot be read) is not unread.
        if (type === POLL_START && toEntries({ ...n.event!, content: n.event!.content ?? {} }).length === 0) continue
        if (!n.room_id) continue
        counts.set(n.room_id, (counts.get(n.room_id) ?? 0) + 1)
      }
    } catch {
      // Swallowed — graceful degradation to 0 (mirrors the kernel).
    }
    return counts
  }

  async function sync(userToken: string, since?: string): Promise<SyncResponse> {
    const params = new URLSearchParams({ timeout: '30000', filter: since ? LIVE_SYNC_FILTER : FIRST_SYNC_FILTER })
    if (since) params.set('since', since)
    const raw = (await cs('GET', `/_matrix/client/v3/sync?${params.toString()}`, userToken)) as {
      next_batch: string
      rooms?: {
        join?: Record<
          string,
          {
            timeline?: { events?: RawTimelineEvent[]; limited?: boolean; prev_batch?: string }
            unread_notifications?: { notification_count?: number }
          }
        >
      }
    }

    const messageUnread = await unreadMessageCountsByRoom(userToken)

    const rooms: SyncResponse['rooms'] = []
    for (const [roomId, room] of Object.entries(raw.rooms?.join ?? {})) {
      const timeline = room.timeline?.events ?? []
      rooms.push({
        roomId,
        events: timeline.flatMap(toEntries),
        unreadCount: messageUnread.get(roomId) ?? 0,
        redactions: redactedIds(timeline),
        pollUpdates: updatedPollIds(timeline),
        ...(room.timeline?.limited && room.timeline.prev_batch ? { cutOffAt: room.timeline.prev_batch } : {}),
      })
    }
    return { nextBatch: raw.next_batch, rooms }
  }

  async function getJoinedRooms(userToken: string): Promise<string[]> {
    const res = await cs('GET', '/_matrix/client/v3/joined_rooms', userToken)
    return (res as { joined_rooms: string[] }).joined_rooms
  }

  async function getMessages(userToken: string, roomId: string, from?: string): Promise<{ messages: MatrixMessage[]; end: string }> {
    const params = new URLSearchParams({ dir: 'b', limit: '50', filter: HISTORY_FILTER })
    if (from) params.set('from', from)
    const raw = (await cs('GET', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?${params.toString()}`, userToken)) as {
      chunk: RawTimelineEvent[]
      end: string
    }
    const messages = raw.chunk.flatMap(toEntries)
    return { messages, end: raw.end }
  }

  /** One event as served; null when there is none (404). */
  async function fetchEvent(userToken: string, roomId: string, eventId: string): Promise<RawTimelineEvent | null> {
    try {
      return (await cs('GET', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/event/${encodeURIComponent(eventId)}`, userToken)) as RawTimelineEvent
    } catch (err) {
      if (err instanceof MatrixHttpError && err.status === 404) return null
      throw err
    }
  }

  async function getEvent(userToken: string, roomId: string, eventId: string): Promise<MatrixEventInfo | null> {
    const event = await fetchEvent(userToken, roomId, eventId)
    if (!event) return null
    const redaction = event.unsigned?.redacted_because as { sender?: unknown } | undefined
    const info = {
      sender: typeof event.sender === 'string' ? event.sender : '',
      type: typeof event.type === 'string' ? event.type : '',
      deleted: Boolean(redaction),
      ...(typeof redaction?.sender === 'string' ? { redactedBy: redaction.sender } : {}),
    }
    const parsed = info.type === 'm.room.message' && !info.deleted ? parseFiles(event.content) : null
    return parsed ? { ...info, files: parsed.files } : info
  }

  async function getPoll(userToken: string, roomId: string, eventId: string): Promise<PollData | null> {
    const room = encodeURIComponent(roomId)
    const relations = `/_matrix/client/v1/rooms/${room}/relations/${encodeURIComponent(eventId)}/m.reference`
    return readPoll(
      await fetchEvent(userToken, roomId, eventId),
      (query) => cs('GET', `${relations}?${query}`, userToken),
      () => cs('GET', `/_matrix/client/v3/rooms/${room}/state/m.room.power_levels/`, userToken),
    )
  }

  async function getPollEndIds(userToken: string, roomId: string, eventId: string): Promise<string[]> {
    const room = encodeURIComponent(roomId)
    const ends = `/_matrix/client/v1/rooms/${room}/relations/${encodeURIComponent(eventId)}/m.reference/${POLL_END}`
    return readPollEndIds(
      await fetchEvent(userToken, roomId, eventId),
      (query) => cs('GET', `${ends}?${query}`, userToken),
      () => cs('GET', `/_matrix/client/v3/rooms/${room}/state/m.room.power_levels/`, userToken),
    )
  }

  async function redactEvent(userToken: string, roomId: string, eventId: string, reason?: string): Promise<void> {
    const txnId = randomUUID()
    await cs('PUT', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/redact/${encodeURIComponent(eventId)}/${txnId}`, userToken, reason ? { reason } : {})
  }

  async function send(userToken: string, roomId: string, type: string, content: unknown, txnId: string = randomUUID()): Promise<string> {
    const res = await cs('PUT', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(type)}/${encodeURIComponent(txnId)}`, userToken, content)
    return (res as { event_id: string }).event_id
  }

  function sendMessage(userToken: string, roomId: string, content: Record<string, unknown>, txnId?: string, firstTry?: boolean): Promise<string> {
    return sendOnce(userToken, roomId, 'm.room.message', content, txnId, firstTry)
  }

  // With a send id the event carries it as its key (send-once.ts). The key is looked up first, unless the caller says
  // that this is the first try: nothing in the room can carry a new id, and the read would only cost time and could
  // fail. It is the transaction id as well, so that two sends at the same time under one token make one event.
  async function sendOnce(userToken: string, roomId: string, type: string, content: Record<string, unknown>, txnId?: string, firstTry?: boolean): Promise<string> {
    if (!txnId) return send(userToken, roomId, type, content)
    if (!firstTry) {
      const path = `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages`
      const sent = await findSent((query) => cs('GET', `${path}?${query}`, userToken), (await whoami(userToken)).userId, txnId, type)
      if (sent) return sent
    }
    return send(userToken, roomId, type, { ...content, [SEND_ID]: txnId }, txnId)
  }

  // Whether one of the newest messages of the person holds one of the files, read with their own token.
  async function holdsFile(userToken: string, roomId: string, mxcs: string[]): Promise<boolean> {
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages`
    const found = await findOwn(
      (query) => cs('GET', `${path}?${query}`, userToken),
      (await whoami(userToken)).userId,
      (content) => parseFiles(content)?.files.some((file) => file.mxc !== null && mxcs.includes(file.mxc))
    )
    return found !== null
  }

  async function sendPollEvent(userToken: string, roomId: string, type: string, content: Record<string, unknown>, txnId?: string, firstTry?: boolean): Promise<string> {
    if (!isPollType(type)) throw new Error('Not a poll event type')
    return sendOnce(userToken, roomId, type, content, txnId, firstTry)
  }

  async function setReadMarker(userToken: string, roomId: string, eventId: string): Promise<void> {
    await cs('POST', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/read_markers`, userToken, {
      'm.fully_read': eventId,
      'm.read': eventId,
    })
  }

  async function sendTyping(userToken: string, roomId: string, userId: string, typing: boolean): Promise<void> {
    await cs('PUT', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/typing/${encodeURIComponent(userId)}`, userToken, {
      typing,
      timeout: typing ? 30000 : 0,
    })
  }

  async function uploadMedia(userToken: string, data: ArrayBuffer, mimeType: string, filename: string): Promise<string> {
    // Without a name the address of the upload has none either.
    const query = filename ? `?${new URLSearchParams({ filename }).toString()}` : ''
    const res = await fetch(`${baseUrl}/_matrix/media/v3/upload${query}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}`, 'Content-Type': mimeType },
      body: data,
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { errcode?: string }
      // The errcode tells the daily amount of a person from another refusal.
      throw new MatrixHttpError(`Media upload failed: ${res.status}${err.errcode ? ` ${err.errcode}` : ''}`, res.status, err.errcode, true)
    }
    return ((await res.json()) as { content_uri: string }).content_uri
  }

  async function downloadMedia(mxcUri: string): Promise<MediaDownload | null> {
    // SSRF guard: only allow mxc:// URIs.
    if (!mxcUri.startsWith('mxc://')) throw new Error('Invalid mxc URI: must start with mxc://')
    const [server, mediaId] = mxcUri.slice('mxc://'.length).split('/')
    if (!server || !mediaId) throw new Error('Invalid mxc URI format')
    // Authenticated media (MSC3916, Synapse ≥1.156): the legacy unauthenticated
    // /_matrix/media/v3/download 404s once media is auth-gated. The CS-API
    // /_matrix/client/v1/media/download endpoint requires the admin token (sent
    // below) and serves the same bytes. Mirrors the kernel MatrixClient.
    // Asked uncompressed, so that Content-Length is the length of the file.
    const res = await fetch(`${baseUrl}/_matrix/client/v1/media/download/${encodeURIComponent(server)}/${encodeURIComponent(mediaId)}`, {
      headers: { Authorization: `Bearer ${adminToken}`, 'Accept-Encoding': 'identity' },
    })
    if (!res.ok || !res.body) {
      await res.body?.cancel()
      if (res.status === 404) return null
      throw new Error(`Media download failed: ${res.status}`)
    }
    const length = res.headers.get('Content-Length') ?? ''
    const plain = (res.headers.get('Content-Encoding') ?? 'identity') === 'identity'
    return {
      body: res.body,
      size: plain && /^\d+$/.test(length) ? Number(length) : null,
      contentType: res.headers.get('Content-Type') ?? 'application/octet-stream',
    }
  }

  async function createRoom(name: string, topic: string, aliasLocalpart?: string): Promise<string> {
    const body: Record<string, unknown> = {
      name,
      topic,
      preset: 'private_chat',
      // invite 50: inviting is left to the admin account that creates the room, as in the kernel client
      power_level_content_override: {
        invite: 50,
        events: {
          'org.matrix.msc4143.rtc.member': 0,
          'org.matrix.msc3401.call.member': 0,
          'm.call.member': 0,
          'io.element.call.encryption_keys': 0,
        },
      },
    }
    if (aliasLocalpart) body.room_alias_name = aliasLocalpart

    const res = await fetch(`${baseUrl}/_matrix/client/v3/createRoom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { errcode?: string; error?: string }
      // Alias already registered (race or legacy room) — adopt it rather than failing.
      if (err.errcode === 'M_ROOM_IN_USE' && aliasLocalpart && serverName) {
        const existing = await getRoomIdByAlias(`#${aliasLocalpart}:${serverName}`)
        if (existing) return existing
      }
      throw new Error(`Matrix POST /_matrix/client/v3/createRoom → ${res.status}: ${err.error ?? ''}`)
    }
    return ((await res.json()) as { room_id: string }).room_id
  }

  async function inviteUser(roomId: string, userId: string): Promise<void> {
    const res = await fetch(`${baseUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ user_id: userId }),
    })
    if (res.ok) return
    const err = (await res.json().catch(() => ({}))) as { errcode?: string; error?: string }
    if (err.errcode === 'M_FORBIDDEN' && /already (in the room|invited)/i.test(err.error ?? '')) return
    throw new Error(`Matrix POST rooms/${roomId}/invite → ${res.status}: ${err.error ?? ''}`)
  }

  async function joinRoom(userToken: string, roomIdOrAlias: string): Promise<void> {
    await cs('POST', `/_matrix/client/v3/join/${encodeURIComponent(roomIdOrAlias)}`, userToken, {})
  }

  return {
    getMatrixToken,
    cs,
    whoami,
    sync,
    getJoinedRooms,
    unreadMessageCountsByRoom,
    getMessages,
    getEvent,
    redactEvent,
    getPoll,
    getPollEndIds,
    holdsFile,
    sendMessage,
    sendPollEvent,
    setReadMarker,
    sendTyping,
    uploadMedia,
    downloadMedia,
    createRoom,
    inviteUser,
    joinRoom,
  }
}
