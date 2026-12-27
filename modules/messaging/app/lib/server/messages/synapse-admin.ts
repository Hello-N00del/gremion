import { getTenant } from '$lib/server/tenant/context'
import { serviceEnv } from '$lib/server/env/service-env'
import { resolveSecret } from '$lib/server/tenant/secrets'
import { parseFiles } from './files/file-events'
import { __resetBotRateLimitForTests, forgetBotRateLimit, liftBotRateLimit } from './bot-rate-limit'

interface SynapseErrorBody {
  errcode?: string
  error?: string
}

class SynapseError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly errcode: string
  ) {
    super(message)
    this.name = 'SynapseError'
  }
}

// The address of a file in the chat server: mxc://<server>/<media id>.
const FILE_ADDRESS = /^mxc:\/\/([^/]+)\/([A-Za-z0-9_-]+)$/
// The chat server makes ids of 24 characters. A longer one than this is no file of it.
const MAX_MEDIA_ID = 128
const REMOVALS_AT_ONCE = 5
// An erasure waits for the chat server to take the account out of its rooms, which it does on its own.
const LEAVE_CHECKS = 40
const LEAVE_PAUSE_MS = 500

class SynapseAdminClient {
  private readonly baseUrl: string
  private readonly adminToken: string
  private readonly serverName: string

  constructor(baseUrl: string, adminToken: string, serverName: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.adminToken = adminToken
    this.serverName = serverName
  }

  private async apiRequest(
    method: string,
    path: string,
    body?: unknown
  ): Promise<unknown> {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.adminToken}`,
        'Content-Type': 'application/json'
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    if (!res.ok) {
      let errBody: SynapseErrorBody = {}
      try {
        errBody = await res.json()
      } catch {
        // ignore parse error
      }
      throw new SynapseError(
        errBody.error ?? `Synapse ${method} ${path} → ${res.status}`,
        res.status,
        errBody.errcode ?? 'M_UNKNOWN'
      )
    }
    if (res.status === 204) return null
    return res.json()
  }

  // Validate that the configured SYNAPSE_ADMIN_TOKEN is accepted by a Synapse
  // admin endpoint. Used by the setup health check to surface a bad/empty token
  // distinctly from mere reachability. Returns false on any auth/transport
  // failure rather than throwing, so the caller can treat it as a boolean probe.
  // GET /_synapse/admin/v1/rooms?limit=1 requires a valid admin token.
  async validateCredentials(timeoutMs = 3000): Promise<boolean> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const res = await fetch(`${this.baseUrl}/_synapse/admin/v1/rooms?limit=1`, {
        headers: { Authorization: `Bearer ${this.adminToken}` },
        signal: controller.signal
      })
      clearTimeout(timer)
      return res.ok
    } catch {
      return false
    }
  }

  // Creates or updates a Matrix user (idempotent — safe to call on re-provisioning).
  // PUT /_synapse/admin/v2/users/@{localpart}:{serverName}
  async createUser(localpart: string, displayName: string): Promise<void> {
    const userId = `@${localpart}:${this.serverName}`
    await this.apiRequest('PUT', `/_synapse/admin/v2/users/${encodeURIComponent(userId)}`, {
      displayname: displayName,
      deactivated: false
    })
  }

  // #257-1: returns the list of member user-ids in roomId (joined + invited),
  // via the Synapse Admin API. Used to authorize LiveKit publish-token minting
  // so a caller can only obtain a token for a room it actually belongs to.
  // GET /_synapse/admin/v1/rooms/{roomId}/members → { members: string[], total }
  async getRoomMembers(roomId: string): Promise<string[]> {
    const res = await this.apiRequest(
      'GET',
      `/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/members`
    )
    return (res as { members?: string[] }).members ?? []
  }

  // #257-1: true iff userId is a member of roomId. Fails CLOSED — any admin-API
  // error (room not found, transport failure) yields false so a publish token is
  // never minted on an unverifiable membership.
  async isRoomMember(roomId: string, userId: string): Promise<boolean> {
    try {
      const members = await this.getRoomMembers(roomId)
      return members.includes(userId)
    } catch {
      return false
    }
  }

  // Deletes the caller's OWN Synapse device via the admin API. Used during mobile
  // OLM key recovery (the DELETE /api/auth/matrix-device route). Preserves that
  // route's EXACT semantics — on a non-2xx it throws with the Synapse error body's
  // `error` (or `Synapse <status>`), which the route maps to a 502; a network error
  // propagates as-is. userId = @{localpart}:{serverName} (this.serverName is the
  // tenant's server name: its own
  // services.synapseServerName, else the shared SYNAPSE_SERVER_NAME). Deliberately does NOT go
  // through apiRequest() so the thrown message matches the pre-seam route verbatim.
  // DELETE /_synapse/admin/v2/users/{userId}/devices/{deviceId}
  async deleteDevice(localpart: string, deviceId: string): Promise<void> {
    const userId = `@${localpart}:${this.serverName}`
    const res = await fetch(
      `${this.baseUrl}/_synapse/admin/v2/users/${encodeURIComponent(userId)}/devices/${encodeURIComponent(deviceId)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${this.adminToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({})
      }
    )
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(err.error ?? `Synapse ${res.status}`)
    }
  }

  // #370: all server room ids (GET /_synapse/admin/v1/rooms?limit=100). Folds the
  // matrix-token + messages/rooms routes' inline admin fetch behind the seam so
  // SYNAPSE_ADMIN_TOKEN (+ MATRIX_URL) stay in the backend — and it uses THIS
  // tenant's baseUrl/adminToken (own value first, shared value second). Used
  // to auto-join a fresh user to every room on first login. Degrades to [] on any
  // failure (mirrors the routes' prior `if (!res.ok) return []`, extended to also
  // swallow transport errors so a Synapse hiccup can never 500 the room list).
  async listAllRoomIds(): Promise<string[]> {
    try {
      const res = await this.apiRequest('GET', '/_synapse/admin/v1/rooms?limit=100')
      return ((res as { rooms?: Array<{ room_id: string }> }).rooms ?? []).map((r) => r.room_id)
    } catch {
      return []
    }
  }

  // Force-joins userId to roomId using the Admin API.
  // POST /_synapse/admin/v1/join/{roomId}
  async forceJoinRoom(roomId: string, userId: string): Promise<void> {
    try {
      await this.apiRequest('POST', `/_synapse/admin/v1/join/${encodeURIComponent(roomId)}`, {
        user_id: userId
      })
    } catch (err) {
      // Idempotent: Synapse errors if the user is already joined. Re-provisioning
      // (and reseeding onto leftover rooms) must treat "already a member" as success.
      if (err instanceof Error && /already in the room/i.test(err.message)) return
      throw err
    }
  }

  // Deactivates a Matrix user (does not delete messages).
  // PUT /_synapse/admin/v2/users/{userId}  body: { deactivated: true }
  async deactivateUser(userId: string): Promise<void> {
    await this.apiRequest('PUT', `/_synapse/admin/v2/users/${encodeURIComponent(userId)}`, {
      deactivated: true
    })
  }

  // TRD-196 (GDPR erasure): the name and the picture of the chat account go, what was written stays and stays
  // readable for the others, also for people who join a room later. So the account is switched off WITHOUT the
  // erase flag of the chat server, which would hide an erased sender's events from everybody who was not in the
  // room when they were sent. The profile is cleared once the account has left its rooms, because a profile
  // change sends a join into every room the account is still in. Every step can be repeated, so a run that
  // stopped halfway ends the same. true = a user was processed, false = Synapse does not know the user (404).
  // POST /_synapse/admin/v1/deactivate/{userId}  body: { erase: false }
  // GET /_synapse/admin/v1/users/{userId}/joined_rooms  GET, PUT /_synapse/admin/v2/users/{userId}
  async eraseUser(localpart: string, opts: { pauseMs?: number } = {}): Promise<boolean> {
    if (localpart.trim() === '' || /[@:]/.test(localpart)) {
      throw new Error('eraseUser: expected a bare Matrix localpart')
    }
    const userId = `@${localpart}:${this.serverName}`
    try {
      await this.apiRequest('POST', `/_synapse/admin/v1/deactivate/${encodeURIComponent(userId)}`, { erase: false })
    } catch (err) {
      if (err instanceof SynapseError && err.status === 404) return false
      throw err
    }
    await this.waitUntilLeft(userId, opts.pauseMs ?? LEAVE_PAUSE_MS)
    const path = `/_synapse/admin/v2/users/${encodeURIComponent(userId)}`
    const account = (await this.apiRequest('GET', path)) as { avatar_url?: unknown }
    // The picture first: once it is off the profile, a repeat would not find it any more.
    const picture = typeof account.avatar_url === 'string' ? account.avatar_url : null
    if ((await this.removeFilesOf(userId, [picture])) > 0) {
      throw new Error('Synapse: the picture of the account could not be removed')
    }
    await this.apiRequest('PUT', path, { displayname: '', avatar_url: '' })
    return true
  }

  private async waitUntilLeft(userId: string, pauseMs: number): Promise<void> {
    const path = `/_synapse/admin/v1/users/${encodeURIComponent(userId)}/joined_rooms`
    for (let check = 0; check < LEAVE_CHECKS; check++) {
      const res = (await this.apiRequest('GET', path)) as { joined_rooms?: unknown[] }
      if (res.joined_rooms?.length === 0) return
      await new Promise((resolve) => setTimeout(resolve, pauseMs))
    }
    throw new Error('Synapse: the account has not left its rooms yet, so the erasure has to be repeated')
  }

  // Get a Matrix access token for any user via admin API.
  // POST /_synapse/admin/v1/users/{userId}/login
  // `validUntilMs` (epoch ms) makes the homeserver itself end the token; without it the body is empty,
  // as it always was. The endpoint takes no device_id and the token belongs to no device (a device-less
  // token): a client that needs a device, for end-to-end encryption keys, cannot use it.
  async getUserLoginToken(localpart: string, opts: { validUntilMs?: number } = {}): Promise<string> {
    const userId = `@${localpart}:${this.serverName}`
    const res = await this.apiRequest(
      'POST',
      `/_synapse/admin/v1/users/${encodeURIComponent(userId)}/login`,
      opts.validUntilMs === undefined ? {} : { valid_until_ms: opts.validUntilMs }
    )
    return (res as { access_token: string }).access_token
  }

  // Make sure @localpart:server exists, WITHOUT touching an existing account: no display name is
  // overwritten and a deactivated (erased) account is not reactivated, which createUser's PUT
  // (displayname + deactivated:false) would do. A missing account is created by that same idempotent
  // PUT, so two callers racing each other are harmless. Returns 'deactivated' for an account that
  // was deactivated; the caller must not mint a login for it.
  // GET, then PUT, /_synapse/admin/v2/users/{userId}
  async ensureUser(localpart: string, displayName?: string): Promise<'ok' | 'deactivated'> {
    const userId = `@${localpart}:${this.serverName}`
    const path = `/_synapse/admin/v2/users/${encodeURIComponent(userId)}`
    let existing: { deactivated?: unknown } | null = null
    try {
      existing = (await this.apiRequest('GET', path)) as { deactivated?: unknown }
    } catch (err) {
      if (!(err instanceof SynapseError && err.status === 404)) throw err
    }
    if (existing) return existing.deactivated === true ? 'deactivated' : 'ok'
    await this.apiRequest('PUT', path, { ...(displayName ? { displayname: displayName } : {}), deactivated: false })
    return 'ok'
  }

  // Whether the chat account exists and is not deactivated. Read only: true only when the field says
  // exactly false, false for an unknown account (404), and any other failure throws.
  // GET /_synapse/admin/v2/users/{userId}
  async isAccountActive(userId: string): Promise<boolean> {
    try {
      const account = (await this.apiRequest('GET', `/_synapse/admin/v2/users/${encodeURIComponent(userId)}`)) as {
        deactivated?: unknown
      } | null
      return account?.deactivated === false
    } catch (err) {
      if (err instanceof SynapseError && err.status === 404) return false
      throw err
    }
  }

  // Kicks userId from roomId.
  // POST /_matrix/client/v3/rooms/{roomId}/kick  as admin bot
  async kickFromRoom(roomId: string, userId: string, reason = ''): Promise<void> {
    await liftBotRateLimit(this.baseUrl, this.adminToken)
    try {
      await this.apiRequest('POST', `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/kick`, {
        user_id: userId,
        reason
      })
    } catch (err) {
      if (err instanceof SynapseError && err.status === 429) forgetBotRateLimit(this.baseUrl, this.adminToken)
      throw err
    }
  }

  /** The media id of an address of a file of this server; null for every other address. */
  private ownMediaId(mxc: string | null): string | null {
    const [, server, id] = (mxc === null ? null : FILE_ADDRESS.exec(mxc)) ?? []
    return server === this.serverName && id !== undefined && id.length <= MAX_MEDIA_ID ? id : null
  }

  private mediaPath(mxc: string): string {
    const id = this.ownMediaId(mxc)
    if (id === null) throw new Error('not the address of a file of this server')
    return `/_synapse/admin/v1/media/${encodeURIComponent(this.serverName)}/${encodeURIComponent(id)}`
  }

  /** The chat account that uploaded a file of this server; null when it has none or the file is unknown.
   *  GET /_synapse/admin/v1/media/{server}/{id} */
  async getFileUploader(mxc: string): Promise<string | null> {
    try {
      const res = (await this.apiRequest('GET', this.mediaPath(mxc))) as { media_info?: { user_id?: unknown } }
      const uploader = res.media_info?.user_id
      return typeof uploader === 'string' ? uploader : null
    } catch (err) {
      if (err instanceof SynapseError && err.status === 404) return null
      throw err
    }
  }

  /** Removes a file of this server; one that is gone counts as removed. A file the chat server cannot delete from
   *  its storage stays, and the answer is still 200, with a count of nothing: only a count of one is a removal.
   *  DELETE /_synapse/admin/v1/media/{server}/{id} */
  async deleteFile(mxc: string): Promise<void> {
    try {
      const res = (await this.apiRequest('DELETE', this.mediaPath(mxc))) as { total?: unknown } | null
      if (res?.total !== 1) throw new Error('Synapse: the file was not removed')
    } catch (err) {
      if (!(err instanceof SynapseError && err.status === 404)) throw err
    }
  }

  /** Removes those of the named files that `sender` uploaded and answers how many could not be removed.
   *
   *  A message can name any address, so the uploader is looked at: without that, somebody could name the file of
   *  another person in a message of their own and remove it by deleting that message.
   *
   *  The content of a message is free, so only a file of this server counts, when a request for it fails or its
   *  removal is answered with nothing removed. An address that is unreadable, names another server, is unknown here
   *  or is the file of somebody else is skipped and not counted: it can never be removed, and a repeat could never
   *  succeed. `onFailure` is told the error and the address of each counted one. */
  async removeFilesOf(
    sender: string,
    mxcs: ReadonlyArray<string | null>,
    onFailure?: (error: unknown, mxc: string) => void
  ): Promise<number> {
    const own = [...new Set(mxcs)].filter((mxc): mxc is string => this.ownMediaId(mxc) !== null)
    let next = 0
    let failed = 0
    const work = async () => {
      while (next < own.length) {
        const mxc = own[next++]!
        try {
          if ((await this.getFileUploader(mxc)) === sender) await this.deleteFile(mxc)
        } catch (err) {
          failed++
          onFailure?.(err, mxc)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(REMOVALS_AT_ONCE, own.length) }, work))
    return failed
  }

  /** The addresses the messages of a room name, by sender; none for a room the chat server does not know. The
   *  messages are read, because the list of media the chat server offers for a room sees only the first file of a
   *  message with several.
   *  GET /_synapse/admin/v1/rooms/{roomId}/messages */
  private async roomFiles(roomId: string): Promise<Map<string, Array<string | null>>> {
    const files = new Map<string, Array<string | null>>()
    const params = new URLSearchParams({
      dir: 'b',
      limit: '100',
      // A message with several files has its first one at the top, so the filter finds it too.
      filter: JSON.stringify({ types: ['m.room.message'], contains_url: true })
    })
    const path = `/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/messages`
    const seen = new Set<string>()
    for (;;) {
      let page: { chunk?: Array<{ type?: unknown; sender?: unknown; content?: unknown }>; end?: string }
      try {
        page = (await this.apiRequest('GET', `${path}?${params}`)) as typeof page
      } catch (err) {
        if (err instanceof SynapseError && err.status === 404) return files
        throw err
      }
      for (const { type, sender, content } of page.chunk ?? []) {
        if (type !== 'm.room.message' || typeof sender !== 'string') continue
        const parsed = parseFiles(content)
        if (!parsed) continue
        const named = files.get(sender) ?? []
        files.set(sender, named)
        for (const file of parsed.files) named.push(file.mxc)
      }
      // Only a missing end is the last page: a page can be empty with more to come.
      if (!page.end) return files
      if (seen.has(page.end)) throw new Error('Synapse: the list of messages of the room does not move on')
      seen.add(page.end)
      params.set('from', page.end)
    }
  }

  // Deletes a room: removes its files, blocks re-joins and purges its history. The chat server keeps the files of
  // a purged room, so they go first; while one cannot be removed the room stays, its messages still name the
  // files, and the same deletion can be repeated.
  // DELETE /_synapse/admin/v1/rooms/{roomId}
  async deleteRoom(roomId: string): Promise<void> {
    let failed = 0
    // The caller reads out of the cause whether the chat server was away.
    let first: unknown
    const keep = (err: unknown) => {
      first ??= err
    }
    // One sender after the other, so that the limit of removeFilesOf holds for the room.
    for (const [sender, mxcs] of await this.roomFiles(roomId)) failed += await this.removeFilesOf(sender, mxcs, keep)
    // No number in the text: the caller reads a status out of the message of an error.
    if (failed > 0) {
      throw new Error('Synapse: a file of the room could not be removed, so the room is kept', { cause: first })
    }
    await this.apiRequest('DELETE', `/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}`, {
      block: true,
      purge: true
    })
  }

  // FLOW-MSG-001 (TASK-009 lane B): room-admin overview + archive-fallback primitives.

  // Room details (name, joined_members, canonical_alias, …) for the admin
  // overview. Returns null on 404 (room purged/never existed) rather than
  // throwing, mirroring MatrixClient.getRoomIdByAlias's 404-tolerant read.
  // GET /_synapse/admin/v1/rooms/{roomId}
  async getRoomDetails(roomId: string): Promise<Record<string, unknown> | null> {
    try {
      return (await this.apiRequest(
        'GET', `/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}`
      )) as Record<string, unknown>
    } catch (err) {
      if (err instanceof SynapseError && err.status === 404) return null
      throw err
    }
  }

  // Paginated room search (used by the overview to list archived rooms via
  // their #stura-archiv-<slug>-<timestamp> alias search term). Follows
  // `next_batch` until Synapse stops returning one, accumulating every page's
  // `rooms` into a single array.
  // GET /_synapse/admin/v1/rooms?search_term={term}&from={from}
  async searchRooms(term: string): Promise<Array<Record<string, unknown>>> {
    const rooms: Array<Record<string, unknown>> = []
    let from: number | undefined
    for (;;) {
      const params = new URLSearchParams({ search_term: term })
      if (from !== undefined) params.set('from', String(from))
      const res = (await this.apiRequest(
        'GET', `/_synapse/admin/v1/rooms?${params}`
      )) as { rooms?: Array<Record<string, unknown>>; next_batch?: number }
      rooms.push(...(res.rooms ?? []))
      if (res.next_batch === undefined) break
      from = res.next_batch
    }
    return rooms
  }

  // FLOW-MSG-001 (TASK-009 fu1 defect 1): full paginated room listing, no
  // search_term. Synapse's search_term only filters by "room name, canonical
  // alias and room id" (element-hq synapse docs/admin_api/rooms.md) — an
  // archived room whose only alias lives in the room directory (never made
  // canonical) is invisible to it, so findArchivedRooms can no longer use
  // searchRooms() to find them (see that method above; kept for its other
  // callers/tests, not deleted). This instead scans every room on the
  // server, unfiltered, so the caller can apply its OWN trust boundary
  // (creator === admin bot) rather than relying on Synapse's text search.
  // Follows `next_batch` until Synapse stops returning one — no silent
  // 100-room cap, matching searchRooms' own pagination.
  // GET /_synapse/admin/v1/rooms[?from={from}]
  async listRooms(): Promise<
    Array<{ room_id: string; creator?: string; name?: string; canonical_alias?: string | null }>
  > {
    const rooms: Array<{ room_id: string; creator?: string; name?: string; canonical_alias?: string | null }> = []
    let from: number | undefined
    for (;;) {
      const params = new URLSearchParams()
      if (from !== undefined) params.set('from', String(from))
      const qs = params.toString()
      const res = (await this.apiRequest(
        'GET', `/_synapse/admin/v1/rooms${qs ? `?${qs}` : ''}`
      )) as {
        rooms?: Array<{ room_id: string; creator?: string; name?: string; canonical_alias?: string | null }>
        next_batch?: number
      }
      rooms.push(...(res.rooms ?? []))
      // LOW (TASK-009 fu1 round 2 verifier): real Synapse omits next_batch on
      // the last page, so this cannot loop forever against Synapse itself —
      // but nothing guarded against a misbehaving proxy/homeserver echoing
      // back a non-numeric or non-advancing next_batch, which would spin this
      // loop forever inside a single overview request. Stop paginating the
      // moment next_batch isn't a real forward step.
      if (typeof res.next_batch !== 'number' || res.next_batch <= (from ?? 0)) break
      from = res.next_batch
    }
    return rooms
  }

  // Grants userId (the admin bot, in the archive/rename fallback path) room-
  // admin power (PL100) in roomId. Used when the bot created a room but is no
  // longer PL100 (a legacy room, a demo seed) and a rename/archive would
  // otherwise be rejected with M_FORBIDDEN.
  // POST /_synapse/admin/v1/rooms/{roomId}/make_room_admin
  async makeRoomAdmin(roomId: string, userId: string): Promise<void> {
    await this.apiRequest(
      'POST', `/_synapse/admin/v1/rooms/${encodeURIComponent(roomId)}/make_room_admin`,
      { user_id: userId }
    )
  }
}

// Per-tenant keyed admin-client registry (Map<tenantId, instance>), lazily instantiated
// on first access per tenant. Every tenant builds field by field: its registry `services`
// value (matrix_space url/adminTokenRef/serverName) first, then the deployment-wide shared
// value through serviceEnv (MATRIX_URL, SYNAPSE_ADMIN_TOKEN, SYNAPSE_SERVER_NAME). Fail-closed outside ALS.
const _adminByTenant = new Map<string, SynapseAdminClient>()

export function getSynapseAdmin(): SynapseAdminClient {
  const ctx = getTenant()
  const existing = _adminByTenant.get(ctx.id)
  if (existing) return existing
  const svc = ctx.services
  const client = new SynapseAdminClient(
    svc?.matrixUrl ?? serviceEnv('MATRIX_URL') ?? 'http://matrix:8008',
    svc?.synapseAdminTokenRef ? resolveSecret(svc.synapseAdminTokenRef) : (serviceEnv('SYNAPSE_ADMIN_TOKEN') ?? ''),
    svc?.synapseServerName ?? serviceEnv('SYNAPSE_SERVER_NAME') ?? 'localhost'
  )
  _adminByTenant.set(ctx.id, client)
  return client
}

/** Drop a tenant's cached Synapse admin client (T8 evictTenantRuntime). */
export function evictSynapseAdmin(tenantId: string): void {
  _adminByTenant.delete(tenantId)
}

/** Test-only: clear the per-tenant admin-client registry. */
export function __resetSynapseAdminForTests(): void {
  _adminByTenant.clear()
  __resetBotRateLimitForTests()
}

export const synapseAdmin = new Proxy({} as SynapseAdminClient, {
  get(_target, prop) {
    return getSynapseAdmin()[prop as keyof SynapseAdminClient]
  }
})
