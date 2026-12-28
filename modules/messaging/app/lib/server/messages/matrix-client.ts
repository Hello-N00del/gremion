import { callEventsOf, type CallEvent } from '$lib/components/call-events'
import { env } from '$env/dynamic/private'
import { error } from '@sveltejs/kit'
import { currentTenantId, getTenant } from '$lib/server/tenant/context'
import { assertIssMatch } from '$lib/server/tenant/iss-match'
import { verifyBearerJwtResult } from '$lib/server/jwt-verify'
import { REFRESH_GRACE_MS } from '$lib/auth/refresh-grace'
import { serviceEnv } from '$lib/server/env/service-env'
import { resolveSecret } from '$lib/server/tenant/secrets'
import { isShowableName } from '$lib/components/messaging/sender-label'
import { chatUnavailable, TENANT_MARKER_TYPE, matrixIdentityMode, matrixLocalpart } from './matrix-namespace'
import { __resetChatIdentityGuardForTests, assertNamespacedChatReady, refuseExpiredLogin } from './chat-identity-guard'
import { getSynapseAdmin } from './synapse-admin'
import { __resetBotRateLimitForTests, forgetBotRateLimit, liftBotRateLimit, retryAfterMs } from './bot-rate-limit'
import { parseFiles, type MessageFile, type StoredFile } from './files/file-events'
import { findOwn, findSent, SEND_ID } from './send-once'
import {
  isPollType,
  parsePollStart,
  POLL_END,
  POLL_RESPONSE,
  POLL_START,
  readPoll,
  readPollEndIds,
  type PollData,
  type PollInfo
} from './polls/poll-events'
import { m } from '$lib/i18n/paraglide/messages.js'

// Cache Matrix access tokens per Keycloak user sub.
// Avoids a /login round-trip on every API request and prevents 429s.
interface CachedMatrixToken {
  matrixToken: string
  // Fixed TTL from mint time; independent of the Keycloak JWT exp
  expiresAt: number
  // The chat id of the account behind the token, once it was asked (getUserId).
  userId?: string
}
// A Matrix token is cached for this long from mint time. It is deliberately NOT
// bound to the Keycloak access-token exp: every Keycloak rotation would otherwise
// force a fresh org.matrix.login.jwt login, and all web users log in from the one
// app-server address, so Synapse's per-address login rate limit answers 429 and
// each login creates a new device.
const MATRIX_TOKEN_TTL_MS = 3_600_000
// An app-minted token (namespaced identity) is ended by the homeserver at mint time + the TTL; the
// cache hands it out until this long before that, so a request never starts on a token about to die.
const MATRIX_TOKEN_EXPIRY_MARGIN_MS = 60_000
const matrixTokenCache = new Map<string, CachedMatrixToken>()
// In-flight login promises per cache key — prevents concurrent cache misses from
// all firing a /login request simultaneously (thundering herd on server restart).
const matrixTokenInflight = new Map<string, Promise<string>>()

// Rate limit for the "unread counts degraded" log line (see readUnreadCounts).
const UNREAD_FAILURE_LOG_INTERVAL_MS = 60_000
let lastUnreadFailureLog = 0

/** Synapse rejected this user token (admin logout, device deletion, expiry):
 *  401, or errcode M_UNKNOWN_TOKEN. */
function isDeadTokenResponse(status: number, errcode: unknown): boolean {
  return status === 401 || errcode === 'M_UNKNOWN_TOKEN'
}

/** Evict every cached Matrix token equal to `token`, so the next request
 *  re-exchanges instead of failing until the 1 h TTL. Admin/bot tokens never
 *  appear in the cache, so passing one is a harmless no-op. */
export function evictMatrixToken(token: string): void {
  if (!token) return
  for (const [key, entry] of matrixTokenCache) {
    if (entry.matrixToken === token) matrixTokenCache.delete(key)
  }
}

/** Decode a JWT payload without verifying the signature (server-side only). */
function decodeJwtPayload(jwt: string): Record<string, unknown> {
  try {
    const part = jwt.split('.')[1] ?? ''
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf-8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

export interface MatrixRoom {
  roomId: string
  name: string
  topic?: string
  unreadCount: number
  lastMessageTs: number
}

export interface MatrixMessage {
  eventId: string
  sender: string
  senderDisplayName: string
  type: string
  body: string
  url?: string // proxied URL, never mxc://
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

/** One event as read by getEvent: who sent it, its event type, and whether it is redacted. */
export interface MatrixEventInfo {
  sender: string
  type: string
  deleted: boolean
  /** Who redacted it, set beside `deleted` when the chat server says it. */
  redactedBy?: string
  /** The files of a message that has some, with their address in the chat server; not set when redacted. */
  files?: StoredFile[]
}

/** A file of the chat server as it is passed on. */
export interface MediaDownload {
  body: ReadableStream<Uint8Array>
  /** The length of the file; null when the chat server does not say it. */
  size: number | null
  contentType: string
}

// A timeline event as Synapse serves it. A redacted one has an empty content and
// unsigned.redacted_because; a redaction names its target in redacts (top level or content).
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
    ts: e.origin_server_ts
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

export interface SyncResponse {
  nextBatch: string
  /** Rooms the person left or was removed from since the batch before. */
  leftRooms?: string[]
  rooms: {
    roomId: string
    events: MatrixMessage[]
    unreadCount: number
    /** Ids of events redacted in this batch, empty when there is none. */
    redactions: string[]
    /** Events a running call window may be told about, on live batches only (components/call-events.ts). */
    callEvents?: CallEvent[]
    /** Ids of polls with a vote or an end in this batch, empty when there is none. */
    pollUpdates: string[]
    /** Set only when the chat server cut this timeline off (more happened than the batch holds): where the
     *  history before the batch begins, a `from` for the history. */
    cutOffAt?: string
  }[]
  /** Set only when the per-room unread counts could not be read: the zeros are then a fallback, not a measurement. */
  countsDegraded?: true
}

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

class MatrixClient {
  private readonly baseUrl: string
  private readonly adminToken: string
  private readonly adminBotUserId: string

  constructor(url: string, token: string, botId: string) {
    this.baseUrl = url.replace(/\/$/, '')
    this.adminToken = token
    this.adminBotUserId = botId
  }

  private async cs(
    method: string,
    path: string,
    token: string,
    body?: unknown
  ): Promise<unknown> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (token) headers['Authorization'] = `Bearer ${token}`
    const res = await fetch(this.baseUrl + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; errcode?: string }
      if (token && isDeadTokenResponse(res.status, err.errcode)) evictMatrixToken(token)
      throw new Error(`Matrix ${method} ${path} → ${res.status}: ${err.error ?? ''}`)
    }
    if (res.status === 204) return null
    return res.json()
  }

  // Exchange Keycloak access token for a Matrix access token.
  // Pass deviceId to reuse an existing Synapse device — prevents OLM state churn.
  // Caches the result per user+device; deduplicates concurrent inflight requests
  // for the same user (prevents thundering herd on server restart).
  async getMatrixToken(keycloakJwt: string, deviceId?: string): Promise<string> {
    // MATRIX_IDENTITY=namespaced: the app mints the token itself and ignores deviceId (see mintNamespacedToken).
    if (matrixIdentityMode() === 'namespaced') return this.mintNamespacedToken(keycloakJwt)
    const payload = decodeJwtPayload(keycloakJwt)
    const sub = (payload.sub as string | undefined) ?? keycloakJwt.slice(-20)
    const keycloakExp = typeof payload.exp === 'number' ? payload.exp * 1000 : 0
    const tenantId = currentTenantId()
    const subKey = deviceId ? `${sub}:${deviceId}` : sub
    const cacheKey = `${tenantId}|${subKey}`

    // Check cache first — a valid cached Matrix token can still be used even if
    // the Keycloak JWT has since expired (Matrix token lives up to 1 hour).
    const cached = matrixTokenCache.get(cacheKey)
    if (cached && Date.now() < cached.expiresAt) {
      return cached.matrixToken
    }

    // Deduplicate concurrent logins for the same user — return the same promise.
    const inflight = matrixTokenInflight.get(cacheKey)
    if (inflight) return inflight

    // No cached token — require a valid Keycloak JWT to exchange for a new one
    if (keycloakExp > 0 && Date.now() >= keycloakExp) {
      throw new Error('Keycloak JWT is expired — session refresh required')
    }

    const loginBody: Record<string, unknown> = {
      type: 'org.matrix.login.jwt',
      token: keycloakJwt
    }
    // Passing device_id causes Synapse to reuse the existing device rather than
    // creating a new one — keeps OLM key material stable across token refreshes.
    if (deviceId) loginBody.device_id = deviceId

    const loginPromise = this.cs('POST', '/_matrix/client/v3/login', '', loginBody)
      .then((res) => {
        const matrixToken = (res as { access_token: string }).access_token
        matrixTokenCache.set(cacheKey, { matrixToken, expiresAt: Date.now() + MATRIX_TOKEN_TTL_MS })
        return matrixToken
      })
      .finally(() => {
        matrixTokenInflight.delete(cacheKey)
      })

    matrixTokenInflight.set(cacheKey, loginPromise)
    return loginPromise
  }

  // The chat id behind a token of this cache: asked once per token and kept beside it, so that marking a
  // caller's own messages takes no further sign-in.
  async getUserId(userToken: string): Promise<string> {
    const held = [...matrixTokenCache.values()].find((entry) => entry.matrixToken === userToken)
    if (held?.userId) return held.userId
    const res = (await this.cs('GET', '/_matrix/client/v3/account/whoami', userToken)) as { user_id?: string }
    const userId = res.user_id ?? ''
    if (held && userId) held.userId = userId
    return userId
  }

  // MATRIX_IDENTITY=namespaced: Matrix token of a customer's member, minted by the app.
  //
  //   1. whose token is it: the JWT must name THIS request's customer as its issuer, must not be
  //      expired for longer than the refresh grace, and must verify (signature, issuer, audience)
  //      against that customer's key set. The claims are only read from the verified payload, so the
  //      exchange does not depend on the caller having verified the token, whatever route it came
  //      through. It must carry the username the account is named after;
  //   2. may chat run at all (chat-identity-guard.ts);
  //   3. the account `<slug>.<escaped username>` is created if missing (never reactivated, never
  //      renamed), then the Synapse admin API issues a login for it that the homeserver itself ends at
  //      now + MATRIX_TOKEN_TTL_MS (valid_until_ms).
  //
  // That endpoint takes no device_id and the token belongs to no device (device-less), so there is NO
  // device continuity and `deviceId` is ignored. The checks of step 1 run before the cache is read, so a
  // cached token is never handed to a token expired past the grace or to a token of another customer.
  private async mintNamespacedToken(keycloakJwt: string): Promise<string> {
    const tenant = getTenant()
    const claimed = decodeJwtPayload(keycloakJwt)
    if (!assertIssMatch({ tokenIss: typeof claimed.iss === 'string' ? claimed.iss : undefined, tenantIssuer: tenant.issuer })) {
      throw error(403, m['server.signDoesNotBelong']())
    }
    // A session whose refresh failed for a transient reason keeps its expired access token for
    // REFRESH_GRACE_MS (auth.ts), and the legacy exchange serves a cached Matrix token in that window. This
    // exchange accepts the token for as long: the signature check below carries the same clock tolerance.
    // Past the grace the client gets a 401 (it does not retry; the session layer refreshes on the next request).
    const claimedExp = typeof claimed.exp === 'number' ? claimed.exp * 1000 : 0
    if (claimedExp > 0 && Date.now() >= claimedExp + REFRESH_GRACE_MS) refuseExpiredLogin()
    const verified = await verifyBearerJwtResult(keycloakJwt, tenant, { clockToleranceSeconds: REFRESH_GRACE_MS / 1000 })
    if (!verified.ok) {
      if (verified.reason === 'keys_unavailable') {
        // Not a forged token: the customer's key set could not be read. Chat is unavailable until it can; the
        // cause (tenant id, error code and the short reason the verifier hands back; never the token) goes to
        // the server log.
        const reason = verified.detail ? `: ${verified.detail}` : ''
        console.error(`[chat-identity] chat refused: key set of tenant ${tenant.id} unavailable (${verified.code}${reason})`)
        throw error(503, chatUnavailable())
      }
      throw error(403, m['server.signCouldNotBe']())
    }
    const payload = verified.payload
    const username = typeof payload.preferred_username === 'string' ? payload.preferred_username : ''
    if (username === '') throw error(403, m['server.signLacksUserName']())
    const localpart = matrixLocalpart(tenant.slug, username)

    await assertNamespacedChatReady(this.baseUrl)

    const cacheKey = `${tenant.id}|${localpart}`
    const cached = matrixTokenCache.get(cacheKey)
    if (cached && Date.now() < cached.expiresAt) return cached.matrixToken
    const inflight = matrixTokenInflight.get(cacheKey)
    if (inflight) return inflight

    const displayName = typeof payload.name === 'string' && isShowableName(payload.name) ? payload.name.trim() : undefined
    const admin = getSynapseAdmin()
    const mint = (async () => {
      if ((await admin.ensureUser(localpart, displayName)) === 'deactivated') {
        throw error(403, m['server.chatAccountDeactivated']())
      }
      const validUntilMs = Date.now() + MATRIX_TOKEN_TTL_MS
      const matrixToken = await admin.getUserLoginToken(localpart, { validUntilMs })
      matrixTokenCache.set(cacheKey, { matrixToken, expiresAt: validUntilMs - MATRIX_TOKEN_EXPIRY_MARGIN_MS })
      return matrixToken
    })().finally(() => {
      matrixTokenInflight.delete(cacheKey)
    })
    matrixTokenInflight.set(cacheKey, mint)
    return mint
  }

  // Resolve a room alias (e.g. "#stura-vorstand:srv") to its room id.
  // Returns the room_id on 200, null on 404 (alias not registered), and lets
  // genuinely-unexpected errors surface. Used by provisioning to adopt a room
  // that survived a Postgres wipe instead of minting a duplicate.
  async getRoomIdByAlias(alias: string): Promise<string | null> {
    const res = await fetch(
      `${this.baseUrl}/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
      { headers: { Authorization: `Bearer ${this.adminToken}` } }
    )
    if (res.status === 404) return null
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(
        `Matrix GET directory/room/${alias} → ${res.status}: ${(err as { error?: string }).error ?? ''}`
      )
    }
    return (await res.json() as { room_id: string }).room_id
  }

  // Create a room as the admin bot and return its roomId.
  // When `aliasLocalpart` is given (the localpart only — without the leading '#'
  // and without the ':server' suffix), the room is created with that canonical
  // alias so future reseeds can adopt it via getRoomIdByAlias. If the alias is
  // already taken (M_ROOM_IN_USE — a race or a legacy room), the existing room
  // is resolved and returned instead of throwing.
  // `opts.tenantId` (namespaced identity only): the room is created with the initial state event
  // org.gremion.tenant { tenant_id }, and a room found behind a taken alias is adopted only when it
  // carries that marker (roomBelongsToTenant); without `opts` the call is what it always was.
  async createRoom(name: string, topic: string, aliasLocalpart?: string, opts: { tenantId?: string } = {}): Promise<string> {
    const body: Record<string, unknown> = {
      name,
      topic,
      preset: 'private_chat',
      // Allow all members (PL 0) to publish their own RTC call membership and
      // E2EE key-exchange events. Without this override, the room's default
      // state_default of 50 blocks regular users from joining a call.
      // invite 50 (the private_chat preset says 0): who is in the room follows the unit's membership,
      // so inviting is left to the admin account that creates the room (level 100) and to whoever it
      // gives that level.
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
    if (opts.tenantId) {
      body.initial_state = [{ type: TENANT_MARKER_TYPE, state_key: '', content: { tenant_id: opts.tenantId } }]
    }

    await liftBotRateLimit(this.baseUrl, this.adminToken)
    const res = await fetch(this.baseUrl + '/_matrix/client/v3/createRoom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.adminToken}` },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as { errcode?: string; error?: string; retry_after_ms?: unknown }
      // Alias already registered (race or legacy room) — adopt that room rather
      // than failing the reseed.
      if (err.errcode === 'M_ROOM_IN_USE' && aliasLocalpart) {
        const serverName = this.adminBotUserId.split(':')[1] ?? ''
        const existing = await this.getRoomIdByAlias(`#${aliasLocalpart}:${serverName}`)
        if (existing) {
          if (opts.tenantId && !(await this.roomBelongsToTenant(existing, opts.tenantId))) {
            throw new Error(`Matrix room alias #${aliasLocalpart} is held by a room that does not belong to this tenant (${opts.tenantId}); not adopted`)
          }
          return existing
        }
      }
      const failure = new Error(`Matrix POST /_matrix/client/v3/createRoom → ${res.status}: ${err.error ?? ''}`)
      if (res.status !== 429) throw failure
      forgetBotRateLimit(this.baseUrl, this.adminToken)
      // the provisioning reads the time and keeps the unit's row for it
      throw Object.assign(failure, { retryAfterMs: retryAfterMs(res, err) })
    }
    return (await res.json() as { room_id: string }).room_id
  }

  // Namespaced identity: does this room carry the org.gremion.tenant marker of `tenantId`, written by
  // the admin bot (a room member cannot write it: state events need power level 50)? A room without
  // the marker, with another customer's, or with one somebody else wrote is not this tenant's.
  async roomBelongsToTenant(roomId: string, tenantId: string): Promise<boolean> {
    const marker = await this.getRoomStateEvent(roomId, TENANT_MARKER_TYPE)
    if (!marker || marker.sender === '' || marker.sender !== this.adminBotUserId) return false
    const content = marker.content as { tenant_id?: unknown } | null
    return typeof content?.tenant_id === 'string' && content.tenant_id === tenantId
  }

  // Invite a user to a room as the admin bot. IDEMPOTENT: Synapse returns
  // M_FORBIDDEN with an "already in the room" / "already invited" message when
  // the target is already a member or has a pending invite — that is a success
  // for our purposes (we only want to guarantee membership), so it is swallowed.
  // Any other failure is thrown. Mirrors createRoom's fetch + error style.
  async inviteUser(roomId: string, userId: string): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/invite`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.adminToken}` },
        body: JSON.stringify({ user_id: userId }),
      }
    )
    if (res.ok) return
    const err = (await res.json().catch(() => ({}))) as { errcode?: string; error?: string }
    // Already a member / already invited — nothing to do.
    if (err.errcode === 'M_FORBIDDEN' && /already (in the room|invited)/i.test(err.error ?? '')) {
      return
    }
    throw new Error(
      `Matrix POST rooms/${roomId}/invite → ${res.status}: ${err.error ?? ''}`
    )
  }

  // Join a room (or alias) with the USER's own token, so the caller becomes a
  // full member before the embedded call starts. IDEMPOTENT: re-joining a room
  // the user is already in is a Synapse no-op (returns 200), so this is safe to
  // call on every meeting-room request.
  async joinRoom(userToken: string, roomIdOrAlias: string): Promise<void> {
    await this.cs(
      'POST',
      `/_matrix/client/v3/join/${encodeURIComponent(roomIdOrAlias)}`,
      userToken,
      {}
    )
  }

  // Read a room's m.room.name state with the USER's own token. Returns the name,
  // or null when the room carries no name state or the read fails (callers fall
  // back to the room id). SECURITY (design v11 review): this goes through
  // this.baseUrl — the client is tenant-keyed, so the per-user token minted by
  // getMatrixToken (valid ONLY on this tenant's homeserver) is never transmitted
  // to another tenant's Synapse. A URL built from serviceEnv('MATRIX_URL')
  // alone would ignore a tenant's own services.matrixUrl.
  async getRoomName(userToken: string, roomId: string): Promise<string | null> {
    try {
      const res = (await this.cs(
        'GET',
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.name`,
        userToken
      )) as { name?: string }
      return res.name ?? null
    } catch {
      return null
    }
  }

  // Count unread *message* notifications per room.
  //
  // Synapse's per-room `notification_count` (returned by /sync) counts every
  // notifying event — including the `m.room.member` invite that fires the
  // `invite_for_me` push rule. Provisioning invites every member to their
  // org-unit rooms, so each such room carried one lingering invite notification,
  // inflating the "unread" badge by exactly one per room the user had unread
  // activity in (11 demo messages showed as 15). The /notifications endpoint
  // exposes per-event detail, so we count only unread message events — which is
  // what an "unread chat" badge is meant to reflect.
  //
  // Degrades to an empty map on any error so a /notifications hiccup can never
  // break sync() (and therefore the shell badge / messages page).
  // Public: also consumed by GET /api/messages/rooms (#188) to populate the
  // per-room unread badge on the initial room list, not only by sync().
  async unreadMessageCountsByRoom(userToken: string): Promise<Map<string, number>> {
    return (await this.readUnreadCounts(userToken)).counts
  }

  // Same read, but it says whether the /notifications call answered. sync() needs that: an
  // empty map from a failed call looks exactly like "nothing unread", and a caller that caches
  // the total would pin the badge to 0.
  private async readUnreadCounts(
    userToken: string
  ): Promise<{ counts: Map<string, number>; degraded: boolean }> {
    const counts = new Map<string, number>()
    let degraded = false
    try {
      const raw = (await this.cs(
        'GET',
        '/_matrix/client/v3/notifications?limit=1000',
        userToken
      )) as { notifications?: Array<{ room_id?: string; read?: boolean; event?: RawTimelineEvent }> }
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
    } catch (e) {
      // Not rethrown — see method docs (graceful degradation to 0) — but not silent either: a
      // persistent failure would otherwise show every badge as 0 with no trace. One line a minute;
      // the message holds the method, path and status, never the token.
      degraded = true
      const now = Date.now()
      if (now - lastUnreadFailureLog >= UNREAD_FAILURE_LOG_INTERVAL_MS) {
        lastUnreadFailureLog = now
        console.warn('[messages] /notifications read failed; unread counts degraded:', e instanceof Error ? e.message : 'unknown error')
      }
    }
    return { counts, degraded }
  }

  // Long-poll sync.
  async sync(userToken: string, since?: string): Promise<SyncResponse> {
    const params = new URLSearchParams({ timeout: '30000', filter: since ? LIVE_SYNC_FILTER : FIRST_SYNC_FILTER })
    if (since) params.set('since', since)
    const raw = await this.cs(
      'GET',
      `/_matrix/client/v3/sync?${params}`,
      userToken
    ) as {
      next_batch: string
      rooms?: {
        join?: Record<string, {
          timeline?: { events?: RawTimelineEvent[]; limited?: boolean; prev_batch?: string }
          unread_notifications?: { notification_count?: number }
          state?: { events?: RawTimelineEvent[] }
        }>
        leave?: Record<string, unknown>
      }
    }

    // Per-room unread *message* counts (excludes the invite_for_me membership
    // notification that Synapse's notification_count would otherwise add).
    const { counts: messageUnread, degraded } = await this.readUnreadCounts(userToken)

    const rooms: SyncResponse['rooms'] = []
    for (const [roomId, room] of Object.entries(raw.rooms?.join ?? {})) {
      const timeline = room.timeline?.events ?? []
      // Not on the first batch: it names the whole state, and the call window reads that itself.
      const callEvents = since ? callEventsOf(roomId, [...(room.state?.events ?? []), ...timeline]) : []
      rooms.push({
        roomId,
        events: timeline.flatMap(toEntries),
        unreadCount: messageUnread.get(roomId) ?? 0,
        redactions: redactedIds(timeline),
        pollUpdates: updatedPollIds(timeline),
        ...(callEvents.length > 0 ? { callEvents } : {}),
        ...(room.timeline?.limited && room.timeline.prev_batch ? { cutOffAt: room.timeline.prev_batch } : {})
      })
    }
    const leftRooms = Object.keys(raw.rooms?.leave ?? {})
    return {
      nextBatch: raw.next_batch,
      rooms,
      ...(leftRooms.length > 0 ? { leftRooms } : {}),
      ...(degraded ? { countsDegraded: true } : {}),
    }
  }

  async getMessages(
    userToken: string,
    roomId: string,
    from?: string
  ): Promise<{ messages: MatrixMessage[]; end: string }> {
    const params = new URLSearchParams({ dir: 'b', limit: '50', filter: HISTORY_FILTER })
    if (from) params.set('from', from)
    const raw = await this.cs(
      'GET',
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages?${params}`,
      userToken
    ) as { chunk: RawTimelineEvent[]; end: string }

    const messages = raw.chunk.flatMap(toEntries)
    return { messages, end: raw.end }
  }

  // Read one event with the USER's own token; null when there is none (404).
  async getEvent(userToken: string, roomId: string, eventId: string): Promise<MatrixEventInfo | null> {
    return this.readEvent(userToken, roomId, eventId)
  }

  // Redact an event with the USER's own token, so the homeserver decides whether they may.
  async redactEvent(userToken: string, roomId: string, eventId: string, reason?: string): Promise<void> {
    await this.redact(userToken, roomId, eventId, reason)
  }

  // Moderation: the same read and redaction as the admin bot. Not part of the backend port.
  async getEventAsAdmin(roomId: string, eventId: string): Promise<MatrixEventInfo | null> {
    return this.readEvent(this.adminToken, roomId, eventId)
  }

  async redactEventAsAdmin(roomId: string, eventId: string, reason?: string): Promise<void> {
    await this.redact(this.adminToken, roomId, eventId, reason)
  }

  private async readEvent(token: string, roomId: string, eventId: string): Promise<MatrixEventInfo | null> {
    const event = await this.fetchEvent(token, roomId, eventId)
    if (!event) return null
    const redaction = event.unsigned?.redacted_because as { sender?: unknown } | undefined
    const info = {
      sender: typeof event.sender === 'string' ? event.sender : '',
      type: typeof event.type === 'string' ? event.type : '',
      deleted: Boolean(redaction),
      ...(typeof redaction?.sender === 'string' ? { redactedBy: redaction.sender } : {})
    }
    const parsed = info.type === 'm.room.message' && !info.deleted ? parseFiles(event.content) : null
    return parsed ? { ...info, files: parsed.files } : info
  }

  // Not through cs(): a 404 is an answer here, not a failure.
  private async fetchEvent(token: string, roomId: string, eventId: string): Promise<RawTimelineEvent | null> {
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/event/${encodeURIComponent(eventId)}`
    const res = await fetch(this.baseUrl + path, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` }
    })
    if (res.status === 404) return null
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string; errcode?: string }
      if (isDeadTokenResponse(res.status, err.errcode)) evictMatrixToken(token)
      throw new Error(`Matrix GET ${path} → ${res.status}: ${err.error ?? ''}`)
    }
    return (await res.json()) as RawTimelineEvent
  }

  // A poll with all its votes, read with the USER's own token; null when the event is no poll to show.
  async getPoll(userToken: string, roomId: string, eventId: string): Promise<PollData | null> {
    const room = encodeURIComponent(roomId)
    const relations = `/_matrix/client/v1/rooms/${room}/relations/${encodeURIComponent(eventId)}/m.reference`
    return readPoll(
      await this.fetchEvent(userToken, roomId, eventId),
      (query) => this.cs('GET', `${relations}?${query}`, userToken),
      () => this.cs('GET', `/_matrix/client/v3/rooms/${room}/state/m.room.power_levels/`, userToken)
    )
  }

  // The ids of a poll's ends, also when its start is redacted. Only the end events are asked for.
  async getPollEndIds(userToken: string, roomId: string, eventId: string): Promise<string[]> {
    const room = encodeURIComponent(roomId)
    const ends = `/_matrix/client/v1/rooms/${room}/relations/${encodeURIComponent(eventId)}/m.reference/${POLL_END}`
    return readPollEndIds(
      await this.fetchEvent(userToken, roomId, eventId),
      (query) => this.cs('GET', `${ends}?${query}`, userToken),
      () => this.cs('GET', `/_matrix/client/v3/rooms/${room}/state/m.room.power_levels/`, userToken)
    )
  }

  // And the same as the admin bot, for moderation. Not part of the backend port.
  async getPollEndIdsAsAdmin(roomId: string, eventId: string): Promise<string[]> {
    return this.getPollEndIds(this.adminToken, roomId, eventId)
  }

  // For the job that carries out a poll with an action (poll-actions/worker.ts), which has no person's token: the
  // poll with its votes, and the message about it, as the admin bot. The job first checks that the room is still
  // the committee's. Not part of the backend port.
  async getPollAsAdmin(roomId: string, eventId: string): Promise<PollData | null> {
    return this.getPoll(this.adminToken, roomId, eventId)
  }

  async sendMessageAsAdmin(roomId: string, content: Record<string, unknown>, txnId: string): Promise<string> {
    return this.sendMessage(this.adminToken, roomId, content, txnId)
  }

  private async redact(token: string, roomId: string, eventId: string, reason?: string): Promise<void> {
    const txnId = crypto.randomUUID()
    await this.cs(
      'PUT',
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/redact/${encodeURIComponent(eventId)}/${txnId}`,
      token,
      reason ? { reason } : {}
    )
  }

  async sendMessage(
    userToken: string,
    roomId: string,
    content: Record<string, unknown>,
    txnId?: string,
    firstTry?: boolean
  ): Promise<string> {
    return this.sendOnce(userToken, roomId, 'm.room.message', content, txnId, firstTry)
  }

  // With a send id the event carries it as its key (send-once.ts). The key is looked up first, unless the caller says
  // that this is the first try: nothing in the room can carry a new id, and the read would only cost time and could
  // fail. It is the transaction id as well, so that two sends at the same time under one token make one event.
  private async sendOnce(
    userToken: string,
    roomId: string,
    type: string,
    content: Record<string, unknown>,
    txnId?: string,
    firstTry?: boolean
  ): Promise<string> {
    if (!txnId) return this.send(userToken, roomId, type, content)
    if (!firstTry) {
      const path = `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages`
      const sent = await findSent((query) => this.cs('GET', `${path}?${query}`, userToken), await this.getUserId(userToken), txnId, type)
      if (sent) return sent
    }
    return this.send(userToken, roomId, type, { ...content, [SEND_ID]: txnId }, txnId)
  }

  // Whether one of the newest messages of the person holds one of the files, read with their own token.
  async holdsFile(userToken: string, roomId: string, mxcs: string[]): Promise<boolean> {
    const path = `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages`
    const found = await findOwn(
      (query) => this.cs('GET', `${path}?${query}`, userToken),
      await this.getUserId(userToken),
      (content) => parseFiles(content)?.files.some((file) => file.mxc !== null && mxcs.includes(file.mxc))
    )
    return found !== null
  }

  // Send a poll start, vote or end with the USER's own token; no other event type leaves here.
  async sendPollEvent(userToken: string, roomId: string, type: string, content: Record<string, unknown>, txnId?: string, firstTry?: boolean): Promise<string> {
    if (!isPollType(type)) throw new Error('Not a poll event type')
    return this.sendOnce(userToken, roomId, type, content, txnId, firstTry)
  }

  private async send(
    userToken: string,
    roomId: string,
    type: string,
    content: unknown,
    txnId: string = crypto.randomUUID()
  ): Promise<string> {
    const res = await this.cs(
      'PUT',
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(type)}/${encodeURIComponent(txnId)}`,
      userToken,
      content
    )
    return (res as { event_id: string }).event_id
  }

  // Without a name the address of the upload has none either.
  async uploadMedia(
    userToken: string,
    data: ArrayBuffer,
    mimeType: string,
    filename: string
  ): Promise<string> {
    const query = filename ? `?${new URLSearchParams({ filename })}` : ''
    const res = await fetch(
      `${this.baseUrl}/_matrix/media/v3/upload${query}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${userToken}`,
          'Content-Type': mimeType
        },
        body: data
      }
    )
    if (!res.ok) {
      const { errcode } = (await res.json().catch(() => ({}))) as { errcode?: string }
      if (isDeadTokenResponse(res.status, errcode)) evictMatrixToken(userToken)
      // The errcode tells the daily amount of a person from another refusal.
      throw new Error(`Media upload failed: ${res.status}${errcode ? ` ${errcode}` : ''}`)
    }
    const json = await res.json()
    return (json as { content_uri: string }).content_uri
  }

  // A file of the chat server as a stream, never held whole; null when the chat server no longer has it.
  async downloadMedia(mxcUri: string): Promise<MediaDownload | null> {
    // SSRF guard: only allow mxc:// URIs
    if (!mxcUri.startsWith('mxc://')) {
      throw new Error('Invalid mxc URI: must start with mxc://')
    }
    const withoutScheme = mxcUri.slice('mxc://'.length)
    const [serverName, mediaId] = withoutScheme.split('/')
    if (!serverName || !mediaId) throw new Error('Invalid mxc URI format')

    // Authenticated media (MSC3916, Synapse ≥1.156): the legacy unauthenticated
    // /_matrix/media/v3/download 404s once media is auth-gated. The CS-API
    // /_matrix/client/v1/media/download endpoint requires an access token (which
    // we already send) and serves the same bytes.
    const url = `${this.baseUrl}/_matrix/client/v1/media/download/${encodeURIComponent(serverName)}/${encodeURIComponent(mediaId)}`
    // Asked uncompressed, so that Content-Length is the length of the file.
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${this.adminToken}`, 'Accept-Encoding': 'identity' }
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
      contentType: res.headers.get('Content-Type') ?? 'application/octet-stream'
    }
  }

  async getJoinedRooms(userToken: string): Promise<string[]> {
    const res = await this.cs('GET', '/_matrix/client/v3/joined_rooms', userToken)
    return (res as { joined_rooms: string[] }).joined_rooms
  }

  async sendTyping(
    userToken: string,
    roomId: string,
    userId: string,
    typing: boolean
  ): Promise<void> {
    await this.cs(
      'PUT',
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/typing/${encodeURIComponent(userId)}`,
      userToken,
      { typing, timeout: typing ? 30000 : 0 }
    )
  }

  // Advance the user's read markers in a room to `eventId`, clearing its unread
  // notification count. Sets both `m.fully_read` (the fully-read marker that
  // persists the user's read position) and `m.read` (the read receipt that
  // resets the per-room notification_count which sync()/loadUnread sum into the
  // shell + sidebar badge). Posting both keeps the badge and the room's read
  // position consistent — opening a room therefore clears its unread.
  async setReadMarker(userToken: string, roomId: string, eventId: string): Promise<void> {
    await this.cs(
      'POST',
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/read_markers`,
      userToken,
      { 'm.fully_read': eventId, 'm.read': eventId }
    )
  }

  // The admin bot's own Matrix user id (@localpart:server) — needed by
  // room-admin's make_room_admin fallback so the bot can be granted PL100.
  getAdminBotUserId(): string {
    return this.adminBotUserId
  }

  // FLOW-MSG-001 (TASK-009 lane B): room-admin state/alias primitives. All run
  // as the admin bot (never a per-user token) — room administration (create/
  // rename/archive/delete) is an admin action, not a member action.

  // Read one state event (state_key defaults to "", the room-global slot most
  // custom events — including org.gremion.room.archived — use). Returns the
  // parsed content, or null when the event is absent (404 — e.g. an active
  // room has no archive marker yet). A non-404 failure propagates.
  async getRoomState(roomId: string, eventType: string, stateKey = ''): Promise<unknown> {
    // LOW (round-1 deferred, r1-kernel-nav-roomsB2): every current caller
    // passes a constant eventType, so this was never exploitable in
    // practice — encoded anyway so a future caller can't turn an
    // unvalidated eventType into a path-injection primitive.
    const res = await fetch(
      `${this.baseUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(eventType)}/${encodeURIComponent(stateKey)}`,
      { method: 'GET', headers: { Authorization: `Bearer ${this.adminToken}` } }
    )
    if (res.status === 404) return null
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(
        `Matrix GET rooms/${roomId}/state/${eventType} → ${res.status}: ${(err as { error?: string }).error ?? ''}`
      )
    }
    return res.json()
  }

  // TASK-009 verifier FIX item 1: read one state event as a FULL event
  // (?format=event, supported since Synapse 1.124) so the caller can check
  // WHO sent it — the content-only read above cannot. Returns null on 404
  // (absent); a non-404 failure propagates. A body without a string `sender`
  // (a server that ignored format=event) comes back with sender '' so no
  // sender check can ever pass on it (fail closed).
  async getRoomStateEvent(
    roomId: string, eventType: string, stateKey = ''
  ): Promise<{ sender: string; content: unknown } | null> {
    const res = await fetch(
      `${this.baseUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(eventType)}/${encodeURIComponent(stateKey)}?format=event`,
      { method: 'GET', headers: { Authorization: `Bearer ${this.adminToken}` } }
    )
    if (res.status === 404) return null
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(
        `Matrix GET rooms/${roomId}/state/${eventType}?format=event → ${res.status}: ${(err as { error?: string }).error ?? ''}`
      )
    }
    const body = (await res.json()) as { sender?: unknown; content?: unknown }
    return {
      sender: typeof body?.sender === 'string' ? body.sender : '',
      content: body?.content ?? null,
    }
  }

  // Write one state event as the admin bot.
  async setRoomState(
    roomId: string, eventType: string, stateKey: string, content: unknown
  ): Promise<void> {
    await this.cs(
      'PUT',
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(eventType)}/${encodeURIComponent(stateKey)}`,
      this.adminToken,
      content
    )
  }

  // Point a canonical alias at roomId (idempotent overwrite — used both to
  // (re)assert #stura-<slug> on create and to mint the #stura-archiv-<slug>-
  // <timestamp> alias on archive).
  async putRoomAlias(alias: string, roomId: string): Promise<void> {
    await this.cs(
      'PUT',
      `/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
      this.adminToken,
      { room_id: roomId }
    )
  }

  // Remove a canonical alias. A 404 (already gone — a retry after a partial
  // failure, or the alias was never set) counts as success, mirroring
  // getRoomIdByAlias's 404-tolerant read.
  async deleteRoomAlias(alias: string): Promise<void> {
    const res = await fetch(
      `${this.baseUrl}/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${this.adminToken}` } }
    )
    if (res.status === 404 || res.ok) return
    const err = await res.json().catch(() => ({}))
    throw new Error(
      `Matrix DELETE directory/room/${alias} → ${res.status}: ${(err as { error?: string }).error ?? ''}`
    )
  }
}

// Per-tenant keyed client registry (Map<tenantId, instance>). Every tenant builds field by
// field: its registry `services` value (matrix_space url/adminTokenRef/adminBotUserId)
// first, then the deployment-wide shared value (serviceEnv for the URL and admin token). Fail-closed: callers
// outside a runWithTenant scope throw (context.ts contract) — every route runs
// inside tenantResolveHandle and every worker tick inside forEachActiveTenant.
const _clientByTenant = new Map<string, MatrixClient>()

export function getMatrixClient(): MatrixClient {
  const ctx = getTenant()
  const existing = _clientByTenant.get(ctx.id)
  if (existing) return existing
  const svc = ctx.services
  const client = new MatrixClient(
    svc?.matrixUrl ?? serviceEnv('MATRIX_URL') ?? 'http://matrix:8008',
    svc?.synapseAdminTokenRef ? resolveSecret(svc.synapseAdminTokenRef) : (serviceEnv('SYNAPSE_ADMIN_TOKEN') ?? ''),
    svc?.synapseAdminBotUserId ?? env.SYNAPSE_ADMIN_BOT_USER_ID ?? ''
  )
  _clientByTenant.set(ctx.id, client)
  return client
}

/** Drop a tenant's cached client AND its token/inflight cache entries
 *  (tenant suspend/delete — wired by T8's evictTenantRuntime). */
export function evictMatrixClient(tenantId: string): void {
  _clientByTenant.delete(tenantId)
  const prefix = `${tenantId}|`
  for (const key of matrixTokenCache.keys()) {
    if (key.startsWith(prefix)) matrixTokenCache.delete(key)
  }
  for (const key of matrixTokenInflight.keys()) {
    if (key.startsWith(prefix)) matrixTokenInflight.delete(key)
  }
}

export const matrixClient = new Proxy({} as MatrixClient, {
  get(_target, prop) {
    return getMatrixClient()[prop as keyof MatrixClient]
  }
})

/** Test-only: clear the per-tenant client registry + token/inflight caches. */
export function __resetMatrixCachesForTests(): void {
  __resetChatIdentityGuardForTests()
  __resetBotRateLimitForTests()
  _clientByTenant.clear()
  matrixTokenCache.clear()
  matrixTokenInflight.clear()
}
