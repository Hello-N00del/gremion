import { getMatrixClient } from './matrix-client'
import { matrixBaseUrl } from './matrix-endpoint'
import { getSynapseAdmin } from './synapse-admin'
import { identitySlug } from './matrix-namespace'
import { stripTenantPrefix } from '$lib/components/messaging/sender-label'
import { livekitRoomNamespace, livekitServerUrl, mintToken, roomNameFromMatrixId } from './livekit-client'

export interface OpenIDToken {
  access_token: string
  token_type: string
  matrix_server_name?: string
}

export interface SfuRequest {
  room: string
  openid_token: OpenIDToken
  device_id?: string
}

export interface SfuResponse {
  url: string
  jwt: string
}

// The homeserver the OpenID token is validated against: the tenant's own
// registry services.matrixUrl first, then the deployment-wide MATRIX_URL.
function matrixUrl(): string {
  return matrixBaseUrl()
}

/**
 * Validates a Matrix OpenID token via Synapse's federation userinfo endpoint.
 * Returns the Matrix user ID (sub) or throws if invalid.
 */
export async function validateOpenIDToken(token: string): Promise<string> {
  const url = `${matrixUrl()}/_matrix/federation/v1/openid/userinfo?access_token=${encodeURIComponent(token)}`
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`OpenID token validation failed: ${res.status}`)
  }
  const data = (await res.json()) as { sub?: string }
  if (!data.sub) throw new Error('OpenID userinfo missing sub claim')
  return data.sub
}

/**
 * Derives a LiveKit room name from a Matrix room identifier.
 * Handles room IDs (!abc:server), aliases (#name:server), and bare names.
 * P2.1b T7 (D-LIVEKIT): every branch carries the current tenant's namespace
 * prefix `t.<slug>.`.
 * A bare name already carrying the OWN tenant's prefix is not double-prefixed.
 */
export function livekitRoomName(matrixRoom: string): string {
  if (matrixRoom.startsWith('!')) {
    return roomNameFromMatrixId(matrixRoom) // namespaced inside
  }
  const ns = livekitRoomNamespace()
  if (matrixRoom.startsWith('#')) {
    // Extract localpart from alias: #localpart:server → localpart
    const localpart = matrixRoom.slice(1).split(':')[0]
    return `${ns}${localpart}`
  }
  if (ns !== '' && matrixRoom.startsWith(ns)) return matrixRoom
  return `${ns}${matrixRoom}`
}

/**
 * #257-1: thrown when the validated caller is not a member of the requested
 * Matrix room. Callers map this to a 403 (vs. 502 for transport/mint errors).
 */
export class RoomMembershipError extends Error {
  constructor(message = 'caller is not a member of the requested room') {
    super(message)
    this.name = 'RoomMembershipError'
  }
}

/**
 * #257-1: resolve the caller-supplied `body.room` to a canonical Matrix room id
 * so membership can be checked against Synapse. Room IDs (`!id:server`) are used
 * verbatim; aliases (`#alias:server`) are resolved via the directory; anything
 * else (a bare LiveKit room name with no Matrix identity) cannot be membership-
 * verified and is treated as unresolvable (fail-closed at the call site).
 */
async function resolveMatrixRoomId(room: string): Promise<string | null> {
  if (room.startsWith('!')) return room
  if (room.startsWith('#')) {
    try {
      return await getMatrixClient().getRoomIdByAlias(room)
    } catch {
      return null
    }
  }
  return null
}

/**
 * The name a call participant is shown under: the localpart of the Matrix id. With
 * MATRIX_IDENTITY=namespaced the request customer's slug in front of it is dropped (an id of another
 * customer keeps its prefix); legacy ids such as max.mustermann are shown unchanged.
 */
export function livekitDisplayName(matrixUserId: string): string {
  return stripTenantPrefix(matrixUserId.split(':')[0].replace('@', ''), identitySlug())
}

/**
 * The LiveKit identity of a publisher. Element Call asks `/sfu/get` with its device id and shows and plays
 * another person only under `<user_id>:<device_id>`, the identity it computes from that person's call
 * membership. A device id with a colon could read as part of a user id and is not taken.
 */
function participantIdentity(matrixUserId: string, deviceId: unknown): string {
  return typeof deviceId === 'string' && /^[A-Za-z0-9._=-]{1,255}$/.test(deviceId) ? `${matrixUserId}:${deviceId}` : matrixUserId
}

/**
 * Validates the OpenID token, verifies the caller is a MEMBER of the requested
 * Matrix room (#257-1), then mints a LiveKit JWT for the room. Throws
 * RoomMembershipError when the caller is not a confirmed member so any
 * authenticated Matrix user can no longer obtain a publish token for an
 * arbitrary room they do not belong to.
 */
export async function handleSfuRequest(body: SfuRequest): Promise<SfuResponse> {
  const matrixUserId = await validateOpenIDToken(body.openid_token.access_token)

  // #257-1: gate publish-token minting on confirmed room membership. The room
  // is resolved to its Matrix room id and the validated identity is checked
  // against Synapse's member list (fail-closed: unresolvable room or non-member
  // → reject).
  const matrixRoomId = await resolveMatrixRoomId(body.room)
  if (!matrixRoomId || !(await getSynapseAdmin().isRoomMember(matrixRoomId, matrixUserId))) {
    throw new RoomMembershipError()
  }

  // Derive the LiveKit room from the SAME resolved room id the membership check ran on.
  // Building it from the alias text would let a member of room A name an alias whose
  // localpart collides with room B's LiveKit room name and publish into B's call.
  const roomName = roomNameFromMatrixId(matrixRoomId)

  const jwt = await mintToken({
    roomName,
    identity: participantIdentity(matrixUserId, body.device_id),
    displayName: livekitDisplayName(matrixUserId),
    canPublish: true,
  })

  return { url: livekitServerUrl(), jwt }
}

export function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  }
}
