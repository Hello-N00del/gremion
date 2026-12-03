import { error, json } from '@sveltejs/kit'
import { z } from 'zod'
import type { RequestEvent, RequestHandler } from '@sveltejs/kit'
import { getMessagesBackend } from '$lib/server/messages/backend'
import { isChatRefusal } from '$lib/server/messages/chat-identity-guard'
import { getTenant } from '$lib/server/tenant/context'
import { serviceEnv } from '$lib/server/env/service-env'
import type { SessionUser } from '$lib/auth'
import { hasRole, Role } from '$lib/auth'
import { createRoom, getRoomArchiveMarker } from '$lib/server/messages/admin/room-admin'
import { autoJoinOwnUnitRooms } from '$lib/server/messages/auto-join'
import { mapRoomError } from './map-room-error'

// The CURRENT tenant's homeserver base (registry services.matrixUrl for
// non-default tenants, env fallback) — same resolution as livekit-jwt.ts
// matrixUrl() / getMatrixClient(). The per-user matrixToken is valid ONLY on
// the tenant's own Synapse; a serviceEnv-only base would transmit a
// non-default tenant's token to the DEFAULT tenant's homeserver (design v11
// review, same defect class as messages/register.server.ts unread-rooms).
function matrixBase(): string {
  const ctx = getTenant()
  const svc = ctx.services
  return (svc?.matrixUrl ?? serviceEnv('MATRIX_URL') ?? 'http://matrix:8008').replace(/\/$/, '')
}

function requireAuth(event: RequestEvent): SessionUser {
  const user = event.locals.user as SessionUser | undefined
  if (!user) throw error(401, 'Unauthenticated')
  return user
}

async function getKeycloakJwt(event: RequestEvent): Promise<string> {
  const authHeader = event.request.headers.get('Authorization')
  if (authHeader?.startsWith('Bearer ')) return authHeader.slice(7)
  const session = await event.locals.auth()
  const accessToken = (session as unknown as { accessToken?: string })?.accessToken
  if (!accessToken) throw error(401, 'No Keycloak access token in session')
  return accessToken
}

/** Get the Matrix user_id for an access token. */
async function getWhoAmI(matrixToken: string): Promise<string> {
  const base = matrixBase()
  const res = await fetch(`${base}/_matrix/client/v3/account/whoami`, {
    headers: { Authorization: `Bearer ${matrixToken}` }
  })
  if (!res.ok) throw new Error(`whoami failed: ${res.status}`)
  const data = await res.json() as { user_id: string }
  return data.user_id
}

/**
 * Whether a room is really end-to-end encrypted, from its own m.room.encryption state (the
 * caller is a member, so the caller's token may read it). The page labels the room from this
 * answer and never from a constant: the rooms the platform creates carry no encryption state.
 *
 * true = state present with an algorithm; false = no such state event (404); undefined =
 * unknown (any other answer, a malformed body, a network failure), where the page makes no
 * claim either way. Never throws.
 */
async function readRoomEncrypted(roomId: string, matrixToken: string): Promise<boolean | undefined> {
  try {
    const res = await fetch(
      `${matrixBase()}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.encryption`,
      { headers: { Authorization: `Bearer ${matrixToken}` } }
    )
    if (res.status === 404) return false
    if (!res.ok) return undefined
    const body = (await res.json()) as { algorithm?: unknown }
    return typeof body.algorithm === 'string' && body.algorithm !== '' ? true : undefined
  } catch {
    return undefined
  }
}

export const GET: RequestHandler = async (event) => {
  const user = requireAuth(event)

  const mc = getMessagesBackend().matrix()
  let matrixToken: string
  try {
    const keycloakJwt = await getKeycloakJwt(event)
    matrixToken = await mc.getMatrixToken(keycloakJwt)
  } catch (e) {
    // A refusal of the token exchange (503: chat not available, 403: not this customer's token, 401: the login expired) is passed on as it is.
    if (isChatRefusal(e)) throw e
    const msg = e instanceof Error ? e.message : String(e)
    throw error(502, `Matrix authentication failed: ${msg}`)
  }
  let joinedRooms = await mc.getJoinedRooms(matrixToken)

  // First-login backfill, F1-FIX-04 (H18, operator decision D-3): a caller with
  // no joined room yet is joined ONLY to the rooms of their own org units, and
  // a Guest never (messages/auto-join.ts). The old "join every server room"
  // path put Guests into committee_only rooms. Archived rooms stay skipped
  // (FLOW-MSG-001 row 10, fail closed on a marker read error).
  if (joinedRooms.length === 0) {
    const attempted = await autoJoinOwnUnitRooms(user, () => getWhoAmI(matrixToken), 'messages')
    if (attempted.length > 0) joinedRooms = await mc.getJoinedRooms(matrixToken)
  }

  // #188: real per-room unread *message* counts (excludes the invite_for_me
  // membership notification that would otherwise inflate the badge). Degrades
  // to an empty map so a /notifications hiccup can never break the room list.
  let unreadByRoom = new Map<string, number>()
  try {
    unreadByRoom = await mc.unreadMessageCountsByRoom(matrixToken)
  } catch {
    unreadByRoom = new Map()
  }

  // Fetch room name state for up to 50 rooms in parallel
  const capped = joinedRooms.slice(0, 50)
  const rooms = await Promise.all(
    capped.map(async (roomId) => {
      // FLOW-MSG-001 (TASK-009 lane B, row 10): the archived flag — the admin
      // bot's own read of the durable marker (S2.2 step 1), so this works
      // regardless of the requesting user's own room state. The flag is
      // DISPLAY-ONLY (an archived room is read-only through its Matrix power
      // levels, and every admin mutation re-reads the marker server-side).
      // TASK-009 verifier FIX 1: a REJECTED read (network blip) used to
      // degrade to archived:true, which took the composer away from every DM
      // and user room during a Matrix hiccup. It now shows the room as NOT
      // archived and logs the failure so an elevated rate stays observable.
      // (Auto-join above still fails CLOSED — joining is not display-only.)
      let archived = false
      try {
        archived = (await getRoomArchiveMarker(roomId)) !== null
      } catch (err) {
        console.error('[messages] getRoomArchiveMarker failed while listing room, showing it as not archived', {
          roomId, error: err instanceof Error ? err.message : String(err),
        })
      }
      // Started together with the name read below; readRoomEncrypted never rejects.
      const encryptedRead = readRoomEncrypted(roomId, matrixToken)
      try {
        const base = matrixBase()
        const res = await fetch(
          `${base}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.name`,
          { headers: { Authorization: `Bearer ${matrixToken}` } }
        )
        const name = res.ok ? ((await res.json()) as { name?: string }).name ?? roomId : roomId
        return {
          roomId,
          name,
          unreadCount: unreadByRoom.get(roomId) ?? 0,
          lastMessageTs: 0,
          archived,
          encrypted: await encryptedRead
        }
      } catch {
        return {
          roomId, name: roomId, unreadCount: unreadByRoom.get(roomId) ?? 0, lastMessageTs: 0,
          archived, encrypted: await encryptedRead
        }
      }
    })
  )

  return json({ success: true, data: rooms })
}

const createSchema = z.object({
  orgUnitId: z.string().min(1),
  name: z.string().min(1).max(200).optional(),
})

/** POST — create the room for an org unit (rows-plan.md S2.5). CouncilAdmin
 *  (ITAdmin inherits, lib/auth/index.ts role hierarchy). Imports ONLY
 *  room-admin, never matrix-client/synapse-admin directly (boundary rule
 *  no-messages-route-to-matrix-client, rules.ts:261). */
export const POST: RequestHandler = async (event) => {
  const user = event.locals.user as SessionUser | undefined
  if (!user) return json({ success: false, error: 'Unauthenticated' }, { status: 401 })
  if (!hasRole(user.roles, Role.CouncilAdmin)) {
    return json({ success: false, error: 'Forbidden' }, { status: 403 })
  }

  const parsed = createSchema.safeParse(await event.request.json())
  if (!parsed.success) {
    return json({ success: false, error: parsed.error.issues.map((i) => i.message).join(', ') }, { status: 400 })
  }

  try {
    const { roomId, report } = await createRoom(parsed.data.orgUnitId, {
      name: parsed.data.name, userId: user.id,
    })
    return json({ success: true, data: { roomId, report } }, { status: 201 })
  } catch (err) {
    return mapRoomError(err, {
      route: 'POST /api/messages/rooms', orgUnitId: parsed.data.orgUnitId, userId: user.id,
    })
  }
}
