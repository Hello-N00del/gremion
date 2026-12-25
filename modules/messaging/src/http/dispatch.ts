// services/messages/src/http/dispatch.ts
// The messages+video leaf's per-op forwarding router. Given a matched Operation +
// the parsed JSON body + the resolved LeafDeps, it performs the Matrix / LiveKit /
// Synapse op AS the per-request caller and returns the EXACT JSON envelope the
// kernel ServiceMessagesClient (backend/service-client.ts) expects — pinned by
// test/forwarding.test.ts against contracts/messages/openapi.messages-internal.json.
//
// This is the code the MESSAGES_BACKEND=service cutover switches on; flag OFF the
// kernel uses its in-process clients and never reaches here. No failure is thrown
// out of dispatch, so the http server always sends a well-formed response: an
// upstream failure is mapped to a 502 UpstreamError envelope (a 403 on the
// single-event read or messages.redact stays a 403, a 403 or 429 on reading a
// poll, sending a poll event or sending with a transaction id stays as it is), and
// a refusal the leaf decides itself (DispatchError) keeps its own status.
import { randomUUID } from 'node:crypto'
import type { Operation } from '../operations.js'
import type { LeafDeps } from './deps.js'
import { MatrixHttpError } from '../matrix/matrix-client.js'
import { isPollType } from '../matrix/poll-events.js'
import { mintLivekitToken } from '../livekit/livekit-client.js'

export interface DispatchResult {
  status: number
  body: unknown
}

const OK = { success: true }

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}
function optStr(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}
function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

/** A refusal decided by the leaf itself (bad input, missing config), mapped to
 *  its own status instead of the generic 502 upstream-failure envelope. */
class DispatchError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'DispatchError'
  }
}

/** The chat-server statuses this call passes on as they are; any other failure of the chat server is a 502. */
function keptStatuses(op: Operation, body: Record<string, unknown>): readonly number[] {
  const pollCall =
    (op.op === 'messages.list' && typeof body.pollId === 'string') || (op.op === 'messages.send' && body.type !== undefined)
  // A message with a transaction id may be sent again: the app tells a refusal and a rate limit from a lost answer.
  const keyedSend = op.op === 'messages.send' && typeof body.txnId === 'string'
  if (pollCall || keyedSend) return [403, 429]
  const eventCall = op.op === 'messages.redact' || (op.op === 'messages.list' && typeof body.eventId === 'string')
  return eventCall ? [403] : []
}

export async function dispatchOp(op: Operation, body: Record<string, unknown>, deps: LeafDeps): Promise<DispatchResult> {
  try {
    return { status: 200, body: await route(op, body, deps) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // A refusal or a rate limit that the kernel has to tell from a failure keeps its status.
    const kept = err instanceof MatrixHttpError && keptStatuses(op, body).includes(err.status) ? err.status : undefined
    const status = err instanceof DispatchError ? err.status : (kept ?? 502)
    // Synapse's token-invalidation signal travels as a structured field (status
    // stays 502) so the kernel evicts its cached token without parsing prose.
    // A 401 without errcode is treated the same: Synapse rejected the bearer.
    // Only a per-request USER token counts: an admin-token 401 (media download)
    // or a tokenless login 401 (bad Keycloak JWT) is not a dead user token.
    const dead =
      err instanceof MatrixHttpError && err.userToken && (err.errcode === 'M_UNKNOWN_TOKEN' || err.status === 401)
    return { status, body: dead ? { success: false, errcode: 'M_UNKNOWN_TOKEN', error: message } : { success: false, error: message } }
  }
}

async function route(op: Operation, body: Record<string, unknown>, deps: LeafDeps): Promise<unknown> {
  const { matrix, synapse, livekit } = deps
  switch (op.op) {
    // ── messages.* (per-request user Matrix token) ────────────────────────────
    case 'messages.sync':
      return matrix.sync(str(body.userToken), optStr(body.since))

    case 'messages.rooms': {
      if (body.unread === true) {
        const counts = await matrix.unreadMessageCountsByRoom(str(body.userToken))
        return { counts: Object.fromEntries(counts) }
      }
      return { rooms: await matrix.getJoinedRooms(str(body.userToken)) }
    }

    case 'messages.list': {
      // With files: only whether a message of the user holds one of them.
      if (Array.isArray(body.files)) {
        return { held: await matrix.holdsFile(str(body.userToken), str(body.roomId), body.files.map(str)) }
      }
      // With a pollId: that poll with its votes instead of the history.
      const pollId = optStr(body.pollId)
      if (pollId !== undefined) {
        // With ends: only the ids of the poll's ends, also for a redacted start.
        if (body.ends === true) return { ends: await matrix.getPollEndIds(str(body.userToken), str(body.roomId), pollId) }
        return { poll: await matrix.getPoll(str(body.userToken), str(body.roomId), pollId) }
      }
      // With an eventId: that one event instead of the history.
      const eventId = optStr(body.eventId)
      if (eventId !== undefined) {
        return { event: await matrix.getEvent(str(body.userToken), str(body.roomId), eventId) }
      }
      return matrix.getMessages(str(body.userToken), str(body.roomId), optStr(body.from))
    }

    case 'messages.redact':
      await matrix.redactEvent(str(body.userToken), str(body.roomId), str(body.eventId), optStr(body.reason))
      return OK

    case 'messages.send': {
      // With a type: a poll event of that type instead of a message.
      if (body.type !== undefined) {
        const type = str(body.type)
        if (!isPollType(type)) throw new DispatchError(400, 'type is not a poll event type')
        const pollContent = isObj(body.content) ? body.content : {}
        return { eventId: await matrix.sendPollEvent(str(body.userToken), str(body.roomId), type, pollContent, optStr(body.txnId), body.firstTry === true) }
      }
      const content = isObj(body.content) ? body.content : {}
      return { eventId: await matrix.sendMessage(str(body.userToken), str(body.roomId), content, optStr(body.txnId), body.firstTry === true) }
    }

    case 'messages.read':
      await matrix.setReadMarker(str(body.userToken), str(body.roomId), str(body.eventId))
      return OK

    case 'messages.typing':
      await matrix.sendTyping(str(body.userToken), str(body.roomId), str(body.userId), body.typing === true)
      return OK

    case 'messages.media.upload': {
      const buf = Buffer.from(str(body.data), 'base64')
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      const mxc = await matrix.uploadMedia(str(body.userToken), ab, str(body.mimeType), str(body.filename))
      return { mxc }
    }

    case 'messages.media.download': {
      const file = await matrix.downloadMedia(str(body.mxcUri))
      // null: the chat server no longer has the file.
      if (!file) return { data: null }
      const bytes = await new Response(file.body).arrayBuffer()
      return { data: Buffer.from(bytes).toString('base64'), contentType: file.contentType }
    }

    // ── video.* ───────────────────────────────────────────────────────────────
    case 'video.token': {
      // Never mint a token that is not pinned to a room and an identity, nor one
      // signed with an empty secret (boot refuses an empty secret too; this is
      // the per-request backstop).
      const roomName = str(body.roomName)
      const identity = str(body.identity)
      if (roomName.trim() === '' || identity.trim() === '') {
        throw new DispatchError(400, 'roomName and identity are required')
      }
      if (livekit.apiSecret.trim() === '') throw new DispatchError(503, 'LiveKit is not configured')
      return {
        token: mintLivekitToken(livekit, roomName, {
          identity,
          displayName: str(body.displayName),
          canPublish: body.canPublish === true,
        }),
      }
    }

    case 'video.meeting-room':
      return meetingRoom(body, deps)

    case 'video.openid-token': {
      const userToken = str(body.userToken)
      const { userId } = await matrix.whoami(userToken)
      const openidToken = await matrix.cs('POST', `/_matrix/client/v3/user/${encodeURIComponent(userId)}/openid/request_token`, userToken, {})
      return { userId, openidToken }
    }

    case 'video.widget-action':
      return widgetAction(body, deps)

    // ── auth.* (Keycloak→Synapse token exchange + device admin) ───────────────
    case 'auth.matrix-token': {
      const matrixToken = await matrix.getMatrixToken(str(body.keycloakJwt), optStr(body.deviceId))
      const { userId, deviceId } = await matrix.whoami(matrixToken)
      return { matrixToken, matrixUserId: userId, matrixDeviceId: deviceId }
    }

    case 'auth.matrix-device':
      await synapse.deleteDevice(str(body.localpart), str(body.deviceId))
      return OK

    default:
      // Unreachable: OPERATION_BY_PATH only yields the known ops.
      throw new Error(`unhandled op: ${op.op}`)
  }
}

// video.meeting-room is the admin/room-ops multiplex — the same endpoint the
// kernel ServiceMessagesClient routes createRoom / inviteUser / joinRoom /
// synapse.forceJoinRoom / (#370) synapse.listAllRoomIds through. Dispatch on the
// discriminant key; the default (no key) is createRoom.
async function meetingRoom(body: Record<string, unknown>, deps: LeafDeps): Promise<unknown> {
  const { matrix, synapse } = deps
  if (body.listRooms === true) return { roomIds: await synapse.listAllRoomIds() }
  const forceJoin = body.forceJoin
  if (isObj(forceJoin)) {
    await synapse.forceJoinRoom(str(forceJoin.roomId), str(forceJoin.userId))
    return OK
  }
  const invite = body.invite
  if (isObj(invite)) {
    await matrix.inviteUser(str(invite.roomId), str(invite.userId))
    return OK
  }
  const join = body.join
  if (isObj(join)) {
    await matrix.joinRoom(str(join.userToken), str(join.roomIdOrAlias))
    return OK
  }
  return { roomId: await matrix.createRoom(str(body.name), str(body.topic), optStr(body.aliasLocalpart)) }
}

// Proxy an element-call Widget API action (send_event / read_events /
// update_delayed_event) as the caller. Mirrors the kernel matrix-widget-action
// route's core paths (state vs timeline send, MSC4140 delayed send, redaction is
// a send_event of type m.room.redaction handled generically by the caller).
async function widgetAction(body: Record<string, unknown>, deps: LeafDeps): Promise<unknown> {
  const { matrix } = deps
  const userToken = str(body.userToken)
  const action = str(body.action)

  if (action === 'update_delayed_event') {
    const delayId = str(body.delayId)
    const updateAction = str(body.updateAction)
    await matrix.cs('POST', `/_matrix/client/unstable/org.matrix.msc4140/delayed_events/${encodeURIComponent(delayId)}/${encodeURIComponent(updateAction)}`, userToken)
    return {}
  }

  const roomId = str(body.roomId)
  const encodedRoom = encodeURIComponent(roomId)
  const type = str(body.type)

  if (action === 'read_events') {
    const state = (await matrix.cs('GET', `/_matrix/client/v3/rooms/${encodedRoom}/state`, userToken)) as Array<{ type?: string; state_key?: string }>
    let events = state.filter((ev) => ev.type === type)
    const stateKey = optStr(body.stateKey)
    if (typeof stateKey === 'string' && stateKey !== '*') events = events.filter((ev) => ev.state_key === stateKey)
    return { events }
  }

  // send_event (timeline, state, or MSC4140 delayed).
  const content = isObj(body.content) ? body.content : {}
  const stateKey = optStr(body.stateKey)
  const delay = typeof body.delay === 'number' ? body.delay : undefined
  let path: string
  if (typeof stateKey === 'string') {
    path = `/_matrix/client/v3/rooms/${encodedRoom}/state/${encodeURIComponent(type)}/${encodeURIComponent(stateKey)}`
  } else {
    path = `/_matrix/client/v3/rooms/${encodedRoom}/send/${encodeURIComponent(type)}/${randomUUID()}`
  }
  if (delay !== undefined) path += `?${new URLSearchParams({ 'org.matrix.msc4140.delay': String(delay) }).toString()}`
  const res = (await matrix.cs('PUT', path, userToken, content)) as { event_id?: string; delay_id?: string }
  return delay !== undefined ? { delay_id: res.delay_id } : { eventId: res.event_id }
}
