// Keycloak Admin REST API client (KC 26.1 — do NOT upgrade, see Wave 1 gotchas)
// Uses client-credentials grant; Auth.js cannot do service-account flows.
import { resolveSecret } from '$lib/server/tenant/secrets'
import { getTenant, type TenantContext } from '$lib/server/tenant/context'
import { createWithNeutralUsername } from '$lib/server/tenant/provisioner/neutral-username'

export interface KcUser {
  readonly id: string
  readonly username: string
  readonly email: string
  readonly firstName: string
  readonly lastName: string
  readonly enabled: boolean
  readonly emailVerified: boolean
  readonly attributes?: Readonly<Record<string, readonly string[]>>
  readonly createdTimestamp?: number
}

export interface KcGroup {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly attributes?: Readonly<Record<string, readonly string[]>>
  /** Present on KC 23+: 0 means a leaf, so its children need no request. */
  readonly subGroupCount?: number
}

export interface KcRole {
  readonly id: string
  readonly name: string
  readonly description?: string
}

export interface KcCredential {
  readonly type: 'password'
  readonly value: string
  readonly temporary: boolean
}

export interface KcUserCreate {
  readonly username: string
  readonly email: string
  readonly firstName?: string
  readonly lastName?: string
  readonly enabled: boolean
  readonly emailVerified: boolean
  readonly credentials?: readonly KcCredential[]
}

export interface KcUserUpdate {
  readonly firstName?: string
  readonly lastName?: string
  readonly enabled?: boolean
  readonly attributes?: Record<string, string[]>
}

export interface ListUsersOptions {
  readonly first?: number
  readonly max?: number
  readonly search?: string
  /** Exact-username lookup (`username=<v>&exact=true`); wins over `search`. */
  readonly username?: string
  readonly exact?: boolean
  readonly enabled?: boolean
}

export interface KeycloakAdminClientOptions {
  /** Per-request budget for every outbound Keycloak fetch (token + admin). */
  readonly timeoutMs?: number
}

/** F1-FIX-01 (K1#8/#38): one hung Keycloak call must not stall a scheduler tick. */
const DEFAULT_TIMEOUT_MS = 15_000

interface TokenCache {
  token: string
  expiresAt: number
}

/**
 * F1-FIX-01 (H03): every id spliced into a realm-admin REST path goes through
 * this. SvelteKit hands route handlers the DECODED param and fetch() collapses
 * `..` segments, so a raw `../clients/x` would steer the service-account token
 * to any admin endpoint. encodeURIComponent turns `/`, `?`, `#` and `%` into
 * data; the bare dot segments survive encoding, so they are rejected outright.
 */
function seg(id: string): string {
  if (typeof id !== 'string' || id === '' || id === '.' || id === '..') {
    throw new KcInvalidIdError()
  }
  return encodeURIComponent(id)
}

/**
 * A non-2xx answer from the Keycloak admin API. `status` is the HTTP status, so
 * callers branch on it (`err instanceof KcAdminError && err.status === 404`)
 * instead of searching the message, which echoes the response body. The message
 * text is unchanged ("Keycloak Admin API error: <status> <body>"): other clients
 * in the repo parse that text.
 */
export class KcAdminError extends Error {
  readonly status: number

  constructor(status: number, body: string) {
    super(`Keycloak Admin API error: ${status} ${body}`)
    this.name = 'KcAdminError'
    this.status = status
  }
}

/** An id that cannot be a single admin-path segment (empty, `.`, `..`, not a string). */
export class KcInvalidIdError extends Error {
  constructor() {
    super('Invalid Keycloak id')
    this.name = 'KcInvalidIdError'
  }
}

/**
 * An invite-path condition that is not an HTTP answer, or an HTTP answer Keycloak's own text would only blur. `code` is stable and is what a caller
 * branches on; the message is the code and nothing else (never an address, a name or Keycloak's raw text), and nothing is chained as `cause`.
 */
export type KcInviteCode =
  /** more than one account answers to the address: never the first one */
  | 'ambiguous_email'
  /** a redirect address that is not https, carries credentials or cannot be parsed */
  | 'redirect_uri_invalid'
  /** Keycloak answered with something that is not the shape this call needs */
  | 'unexpected_response'
  /** the user was created but the answer carried no usable id */
  | 'no_user_id'

export class KcInviteError extends Error {
  readonly code: KcInviteCode

  constructor(code: KcInviteCode) {
    super(`Keycloak invite call refused: ${code}`)
    this.name = 'KcInviteError'
    this.code = code
  }
}

/**
 * A 409 on create: `user_exists` (an account with this address already exists) or `username_taken` (another account holds the username).
 * A KcAdminError (status 409), so callers that branch on the status keep working; its body is empty.
 */
export class KcUserExistsError extends KcAdminError {
  readonly code: 'user_exists' | 'username_taken'

  constructor(code: 'user_exists' | 'username_taken') {
    super(409, '')
    this.code = code
  }
}

/**
 * fetch() with the per-request budget, naming the call when it times out so a
 * hung Keycloak request is attributable ("Keycloak GET /groups/<id> timed out
 * after 15000ms"). The query string is dropped from the name. Every other
 * failure is rethrown unchanged.
 */
async function kcFetch(timeoutMs: number, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      const method = init.method ?? 'GET'
      let path = url
      try {
        path = new URL(url).pathname
      } catch {
        path = url.split('?')[0] ?? url
      }
      // Admin calls are named by the path under the realm, not the realm prefix.
      const adminMarker = '/admin/realms/'
      const at = path.indexOf(adminMarker)
      if (at !== -1) {
        const rest = path.slice(at + adminMarker.length)
        path = rest.slice(rest.indexOf('/') === -1 ? rest.length : rest.indexOf('/'))
      }
      throw new Error(`Keycloak ${method} ${path} timed out after ${timeoutMs}ms`, { cause: err })
    }
    throw err
  }
}

/** Page size and hard ceiling for `listRealmRoleMembers` (a runaway-loop guard, far above any council). */
const ROLE_MEMBER_PAGE = 200
const ROLE_MEMBER_MAX = 100_000
const SUBGROUP_PAGE = 100
const SUBGROUP_MAX = 10_000

/** Error class name for a log line; never the message (it can carry response bodies). */
function errClass(err: unknown): string {
  return err instanceof Error ? err.name : typeof err
}

/** A redirect address the invite mail may carry: https, no credentials, parseable. Returned as given (its normalised form is Keycloak's to check). */
function checkedRedirectUri(raw: string): string {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new KcInviteError('redirect_uri_invalid')
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.hash !== '') throw new KcInviteError('redirect_uri_invalid')
  return raw
}

export class KeycloakAdminClient {
  private readonly adminUrl: string
  private readonly realm: string
  private readonly clientId: string
  private readonly clientSecret: string
  private readonly timeoutMs: number
  private tokenCache: TokenCache | null = null
  private tokenInflight: Promise<string> | null = null

  constructor(
    adminUrl: string,
    realm: string,
    clientId: string,
    clientSecret: string,
    opts?: KeycloakAdminClientOptions,
  ) {
    this.adminUrl = adminUrl
    this.realm = realm
    this.clientId = clientId
    this.clientSecret = clientSecret
    this.timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  /** Validate that the configured admin client credentials are accepted by
   *  Keycloak (client-credentials grant succeeds). Used by the setup health
   *  check to surface a bad/empty KEYCLOAK_ADMIN_CLIENT_SECRET distinctly from
   *  mere reachability. Returns false on any auth/transport failure rather than
   *  throwing, so the caller can treat it as a boolean probe. */
  async validateCredentials(timeoutMs = 3000): Promise<boolean> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const res = await fetch(
        `${this.adminUrl}/realms/${this.realm}/protocol/openid-connect/token`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: this.clientId,
            client_secret: this.clientSecret
          }).toString(),
          signal: controller.signal
        }
      )
      clearTimeout(timer)
      return res.ok
    } catch {
      return false
    }
  }

  private getToken(): Promise<string> {
    if (this.tokenCache && Date.now() < this.tokenCache.expiresAt - 30_000) {
      return Promise.resolve(this.tokenCache.token)
    }
    // Single-flight: concurrent callers on a cold/expired cache share one
    // token request instead of each hitting the token endpoint.
    this.tokenInflight ??= this.fetchToken().finally(() => {
      this.tokenInflight = null
    })
    return this.tokenInflight
  }

  private async fetchToken(): Promise<string> {
    const res = await kcFetch(
      this.timeoutMs,
      `${this.adminUrl}/realms/${this.realm}/protocol/openid-connect/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.clientId,
          client_secret: this.clientSecret
        }).toString()
      }
    )

    if (!res.ok) {
      const body = await res.text()
      throw new Error(`Keycloak token fetch failed: ${res.status} ${body}`)
    }

    const data = await res.json() as { access_token: string; expires_in: number }
    this.tokenCache = {
      token: data.access_token,
      expiresAt: Date.now() + data.expires_in * 1000
    }
    return this.tokenCache.token
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.getToken()
    const res = await kcFetch(this.timeoutMs, `${this.adminUrl}/admin/realms/${this.realm}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    })

    if (!res.ok) {
      const text = await res.text()
      throw new KcAdminError(res.status, text)
    }

    // 204 No Content — return empty
    if (res.status === 204) return undefined as T

    return res.json() as Promise<T>
  }

  /** POST that answers 201 + Location; returns the trailing id. Path is
   *  already encoded by the caller. */
  private async postCreate(path: string, body: unknown, what: string): Promise<string> {
    const token = await this.getToken()
    const res = await kcFetch(this.timeoutMs, `${this.adminUrl}/admin/realms/${this.realm}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })

    if (!res.ok) {
      const text = await res.text()
      throw new KcAdminError(res.status, text)
    }

    const location = res.headers.get('Location') ?? ''
    const id = location.split('/').at(-1) ?? ''
    if (!id) throw new Error(`Keycloak ${what}: no Location header in response`)
    return id
  }

  /**
   * The invite-path request: the same call as `request`, but a refusal carries the status ONLY. Keycloak's answer to a user call names the user
   * (the address, the username), and these errors reach logs and audit text. With `classify409` a 409 is told apart (the text is read for that and
   * goes no further).
   */
  private async requestQuiet(method: string, path: string, body?: unknown, opts: { classify409?: boolean } = {}): Promise<{ body: unknown; location: string | null }> {
    const token = await this.getToken()
    const res = await kcFetch(this.timeoutMs, `${this.adminUrl}/admin/realms/${this.realm}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const raw = await res.text()
    if (!res.ok) {
      if (res.status === 409 && opts.classify409) throw new KcUserExistsError(/same username/i.test(raw) ? 'username_taken' : 'user_exists')
      throw new KcAdminError(res.status, '')
    }
    let parsed: unknown = undefined
    if (raw !== '') {
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw new KcInviteError('unexpected_response')
      }
    }
    return { body: parsed, location: res.headers.get('Location') }
  }

  async listUsers(opts?: ListUsersOptions): Promise<readonly KcUser[]> {
    const params = new URLSearchParams()
    params.set('first', String(opts?.first ?? 0))
    params.set('max', String(opts?.max ?? 25))
    if (opts?.username) {
      params.set('username', opts.username)
      if (opts.exact) params.set('exact', 'true')
    } else if (opts?.search) {
      params.set('search', opts.search)
    }
    if (opts?.enabled !== undefined) params.set('enabled', String(opts.enabled))
    return this.request<KcUser[]>('GET', `/users?${params}`)
  }

  async getUser(id: string): Promise<KcUser> {
    try {
      return await this.request<KcUser>('GET', `/users/${seg(id)}`)
    } catch (err) {
      // Status, not message text: a 500 whose body mentions "404" is not a miss.
      // The Error('User not found') sentinel is what the erasure paths match.
      if (err instanceof KcAdminError && err.status === 404) throw new Error('User not found')
      throw err
    }
  }

  async createUser(data: KcUserCreate): Promise<string> {
    return this.postCreate('/users', data, 'createUser')
  }

  async updateUser(id: string, data: KcUserUpdate): Promise<void> {
    return this.request<void>('PUT', `/users/${seg(id)}`, data)
  }

  /**
   * Change ONLY firstName and lastName of one user. A Keycloak user PUT replaces
   * the user from the body it is given: omitted e-mail, username, attributes or
   * required actions can be blanked or reset. So this reads the stored user and
   * writes it back whole (what the admin console does) with the two names
   * replaced. A user that cannot be read is never written (getUser throws
   * 'User not found' on a 404). Read-then-write is not atomic: a concurrent
   * admin edit between the two calls is overwritten; acceptable for a person's
   * own name.
   */
  async updateUserNames(id: string, names: { readonly firstName: string; readonly lastName: string }): Promise<void> {
    const stored = await this.getUser(id)
    return this.request<void>('PUT', `/users/${seg(id)}`, {
      ...stored,
      firstName: names.firstName,
      lastName: names.lastName,
    })
  }

  /**
   * Is the required action `alias` (e.g. UPDATE_EMAIL) registered AND enabled in
   * this realm? A realm that does not know the action (404) answers false; any
   * other failure rejects so the caller picks its own default.
   */
  async isRequiredActionEnabled(alias: string): Promise<boolean> {
    try {
      const action = await this.request<{ enabled?: boolean }>('GET', `/authentication/required-actions/${seg(alias)}`)
      return action?.enabled === true
    } catch (err) {
      if (err instanceof KcAdminError && err.status === 404) return false
      throw err
    }
  }

  async deleteUser(id: string): Promise<void> {
    return this.request<void>('DELETE', `/users/${seg(id)}`)
  }

  async listUserGroups(id: string): Promise<readonly KcGroup[]> {
    return this.request<KcGroup[]>('GET', `/users/${seg(id)}/groups`)
  }

  async addUserToGroup(userId: string, groupId: string): Promise<void> {
    return this.request<void>('PUT', `/users/${seg(userId)}/groups/${seg(groupId)}`)
  }

  async removeUserFromGroup(userId: string, groupId: string): Promise<void> {
    return this.request<void>('DELETE', `/users/${seg(userId)}/groups/${seg(groupId)}`)
  }

  async listUserRoles(id: string): Promise<readonly KcRole[]> {
    // /composite: EFFECTIVE realm roles (direct + composite + group-inherited), so
    // the member-status rank check sees roles granted through groups/composites.
    return this.request<KcRole[]>('GET', `/users/${seg(id)}/role-mappings/realm/composite`)
  }

  /** The realm roles mapped to the user DIRECTLY (no composite, group or default-role inheritance): what removeRealmRoles can take away. */
  async listDirectRealmRoles(id: string): Promise<readonly KcRole[]> {
    return this.request<KcRole[]>('GET', `/users/${seg(id)}/role-mappings/realm`)
  }

  async assignRoles(userId: string, roles: readonly KcRole[]): Promise<void> {
    return this.request<void>('POST', `/users/${seg(userId)}/role-mappings/realm`, [...roles])
  }

  /**
   * Removes the DIRECT realm-role mappings of these roles (`DELETE /users/{id}/role-mappings/realm`). A role the user only holds
   * through a group or a composite is not removed by this; the realm projection (user management) reads the effective set and manages
   * direct mappings only.
   */
  async removeRealmRoles(userId: string, roles: readonly KcRole[]): Promise<void> {
    return this.request<void>('DELETE', `/users/${seg(userId)}/role-mappings/realm`, [...roles])
  }

  /**
   * Adds required actions the user does not have yet (CONFIGURE_TOTP); the ones already there stay. Writes nothing when none is new. A Keycloak
   * user PUT replaces the user from the body it is given (see updateUserNames), so the stored user is read and written back whole.
   */
  async addRequiredActions(userId: string, actions: readonly string[]): Promise<void> {
    const stored = await this.request<Record<string, unknown> & { requiredActions?: string[] }>('GET', `/users/${seg(userId)}`)
    const have = stored.requiredActions ?? []
    const merged = [...new Set([...have, ...actions])]
    if (merged.length === have.length) return
    return this.request<void>('PUT', `/users/${seg(userId)}`, { ...stored, requiredActions: merged })
  }

  /** Ends every session of the user (a token that still carries a removed role stops working). */
  async logoutUser(userId: string): Promise<void> {
    return this.request<void>('POST', `/users/${seg(userId)}/logout`)
  }

  async listRealmRoles(): Promise<readonly KcRole[]> {
    return this.request<KcRole[]>('GET', '/roles')
  }

  /**
   * Every user holding the realm role DIRECTLY (`GET /roles/{name}/users`; group
   * or composite inheritance is not followed, matching what the member admin
   * assigns). Keycloak pages this endpoint, so it is read in pages of
   * ROLE_MEMBER_PAGE until a short page. Any failing page rejects the whole call:
   * a caller that mails the result must never act on a silently partial list.
   */
  async listRealmRoleMembers(roleName: string): Promise<readonly KcUser[]> {
    const base = `/roles/${seg(roleName)}/users`
    const all: KcUser[] = []
    for (let first = 0; first < ROLE_MEMBER_MAX; first += ROLE_MEMBER_PAGE) {
      const page = await this.request<KcUser[]>('GET', `${base}?first=${first}&max=${ROLE_MEMBER_PAGE}`)
      all.push(...page)
      if (page.length < ROLE_MEMBER_PAGE) return all
    }
    throw new Error(`Keycloak role ${roleName} has more than ${ROLE_MEMBER_MAX} members`)
  }

  /**
   * The realm groups that carry the realm role (`GET /roles/{name}/groups`): their members, and the members of their subgroups, hold the role
   * by inheritance. Paged like the members; any failing page rejects the whole call (a caller that grants from the result must never act on a
   * silently partial list).
   */
  async listRealmRoleGroups(roleName: string): Promise<readonly KcGroup[]> {
    const base = `/roles/${seg(roleName)}/groups`
    const all: KcGroup[] = []
    for (let first = 0; first < ROLE_MEMBER_MAX; first += ROLE_MEMBER_PAGE) {
      const page = await this.request<KcGroup[]>('GET', `${base}?first=${first}&max=${ROLE_MEMBER_PAGE}&briefRepresentation=true`)
      all.push(...page)
      if (page.length < ROLE_MEMBER_PAGE) return all
    }
    throw new Error(`Keycloak role ${roleName} is carried by more than ${ROLE_MEMBER_MAX} groups`)
  }

  /**
   * Sends the account-action mail. Without `opts` this is exactly the request it always was. `lifespanSeconds`, `clientId` and `redirectUri` become query
   * parameters (`lifespan`, `client_id`, `redirect_uri`, in that order). A `redirectUri` is only accepted as an https address without credentials: the
   * caller decides which one (Keycloak itself checks it against the client's registered redirect addresses).
   */
  async executeActionsEmail(userId: string, actions: readonly string[], opts?: { lifespanSeconds?: number; clientId?: string; redirectUri?: string }): Promise<void> {
    if (opts === undefined) return this.request<void>('PUT', `/users/${seg(userId)}/execute-actions-email`, [...actions])
    const query = new URLSearchParams()
    if (opts.lifespanSeconds !== undefined) {
      if (!Number.isInteger(opts.lifespanSeconds) || opts.lifespanSeconds <= 0) throw new RangeError('executeActionsEmail: lifespanSeconds must be a positive whole number')
      query.set('lifespan', String(opts.lifespanSeconds))
    }
    if (opts.clientId !== undefined) query.set('client_id', opts.clientId)
    if (opts.redirectUri !== undefined) {
      if (opts.clientId === undefined) throw new KcInviteError('redirect_uri_invalid')
      query.set('redirect_uri', checkedRedirectUri(opts.redirectUri))
    }
    const qs = query.toString()
    await this.requestQuiet('PUT', `/users/${seg(userId)}/execute-actions-email${qs === '' ? '' : `?${qs}`}`, [...actions])
  }

  /**
   * The account with exactly this address, or null. Keycloak's `exact=true` is not trusted: every answer is compared again in lower case. More than
   * one account for one address is an error with a code (`ambiguous_email`), never the first one.
   */
  async findUserByEmail(email: string): Promise<KcUser | null> {
    const wanted = email.trim().toLowerCase()
    if (wanted === '') return null
    const answer = await this.requestQuiet('GET', `/users?email=${encodeURIComponent(wanted)}&exact=true`)
    if (!Array.isArray(answer.body)) throw new KcInviteError('unexpected_response')
    const hits = (answer.body as KcUser[]).filter((u) => typeof u?.email === 'string' && u.email.toLowerCase() === wanted)
    if (hits.length > 1) throw new KcInviteError('ambiguous_email')
    return hits[0] ?? null
  }

  /**
   * Creates an account for an invitation and returns its id (from the Location header). A random, neutral username (neutral-username.ts; people
   * sign in with their address), enabled, e-mail not verified, the required actions as given. Attribute: `locale` only. The realm template turns internationalization on, which (by Keycloak's own rule
   * for the user profile) should make `locale` a managed attribute that is kept; unmanaged attributes are off (the default), so nothing else is written.
   * That the attribute is KEPT is not proven here: a read-back of a user created this way on a real realm is owed after deploy. A 409 becomes
   * KcUserExistsError: `user_exists` for the address, which never makes a second account; `username_taken` only when every drawn username was held.
   */
  async createInvitedUser(i: { email: string; firstName: string; lastName: string; locale: 'de' | 'en'; requiredActions: readonly string[] }): Promise<string> {
    const email = i.email.trim().toLowerCase()
    const answer = await createWithNeutralUsername(
      (username) =>
        this.requestQuiet(
          'POST',
          '/users',
          {
            username,
            email,
            firstName: i.firstName,
            lastName: i.lastName,
            enabled: true,
            emailVerified: false,
            requiredActions: [...i.requiredActions],
            attributes: { locale: [i.locale] },
          },
          { classify409: true },
        ),
      async (err) => {
        if (!(err instanceof KcUserExistsError) || err.code !== 'username_taken') return false
        // Keycloak checks the username first: a name clash while an account holds this address is `user_exists`.
        if ((await this.findUserByEmail(email)) !== null) throw new KcUserExistsError('user_exists')
        return true
      },
    )
    const id = (answer.location ?? '').split('/').at(-1) ?? ''
    if (id === '' || id === '.' || id === '..' || id.includes('?') || id.includes('#')) throw new KcInviteError('no_user_id')
    return id
  }

  /**
   * Does the account hold any credential (a password, a second factor)? FAILS CLOSED: a read that fails, or an answer that is not a list, is an
   * error and never "none" (the invite flow decides on this whether to send a mail to an account that may already be in use).
   */
  async hasCredentials(userId: string): Promise<boolean> {
    const answer = await this.requestQuiet('GET', `/users/${seg(userId)}/credentials`)
    if (!Array.isArray(answer.body)) throw new KcInviteError('unexpected_response')
    return answer.body.length > 0
  }

  async listGroups(): Promise<readonly KcGroup[]> {
    return this.request<KcGroup[]>('GET', '/groups')
  }

  /**
   * Every group of the realm at every depth, as one flat list ordered by path
   * (the recipient picker needs bodies, which are subgroups). A failure on the
   * top-level read throws; a definite answer from Keycloak (an HTTP error) on
   * one group's children skips that branch only (logged with the group id and
   * the error class, never silently). Any other failure (a timeout, a refused
   * connection) stops the walk and returns what was read, because every further
   * call would cost a full timeout. Bounded by depth and total size (a cut is
   * logged once), and each id is visited once.
   */
  async listGroupTree(): Promise<readonly KcGroup[]> {
    const MAX_DEPTH = 6
    const MAX_GROUPS = 500
    const out = new Map<string, KcGroup>()
    let truncated = false
    let halted = false
    const visit = async (level: readonly KcGroup[], parentPath: string, depth: number): Promise<void> => {
      for (const g of level) {
        if (out.size >= MAX_GROUPS) {
          truncated = true
          return
        }
        if (out.has(g.id)) continue
        const path = g.path || `${parentPath}/${g.name}`
        out.set(g.id, { ...g, path })
        if (g.subGroupCount === 0) continue
        if (depth >= MAX_DEPTH) {
          if (g.subGroupCount === undefined || g.subGroupCount > 0) truncated = true
          continue
        }
        if (halted) continue // keep the groups already listed, read no more children
        try {
          await visit(await this.listSubGroups(g.id), path, depth + 1)
        } catch (err) {
          // best-effort: keep this group, skip its branch, leave a trace
          const definite = err instanceof KcAdminError || err instanceof KcInvalidIdError
          if (!definite) {
            halted = true
            truncated = true
          }
          const status = err instanceof KcAdminError ? ` status=${err.status}` : ''
          console.warn(
            `[keycloak-admin] group tree: children of ${g.id} not read (${errClass(err)}${status})`,
          )
        }
      }
    }
    await visit(await this.listGroups(), '', 1)
    if (truncated) {
      console.warn(
        `[keycloak-admin] group tree truncated at ${MAX_GROUPS} groups / depth ${MAX_DEPTH}; some groups are missing from the list`,
      )
    }
    return [...out.values()].sort((a, b) => a.path.localeCompare(b.path))
  }

  /**
   * Direct children of a group (one level). Used to adopt an existing same-name
   * subgroup so re-provisioning is idempotent against leftover Keycloak state.
   * Keycloak pages this endpoint at 10 by default, so it is read in pages of
   * SUBGROUP_PAGE until a short page; a failing page rejects the whole call.
   */
  async listSubGroups(parentId: string): Promise<readonly KcGroup[]> {
    const base = `/groups/${seg(parentId)}/children`
    const all: KcGroup[] = []
    for (let first = 0; first < SUBGROUP_MAX; first += SUBGROUP_PAGE) {
      const page = await this.request<KcGroup[]>('GET', `${base}?first=${first}&max=${SUBGROUP_PAGE}`)
      all.push(...page)
      if (page.length < SUBGROUP_PAGE) return all
    }
    throw new Error(`Keycloak group ${parentId} has more than ${SUBGROUP_MAX} subgroups`)
  }

  async getGroup(id: string): Promise<KcGroup> {
    // A missing group surfaces as KcAdminError(status 404); callers branch on it.
    return this.request<KcGroup>('GET', `/groups/${seg(id)}`)
  }

  async createGroup(name: string): Promise<string> {
    return this.postCreate('/groups', { name }, 'createGroup')
  }

  async createSubgroup(parentId: string, name: string): Promise<string> {
    return this.postCreate(`/groups/${seg(parentId)}/children`, { name }, 'createSubgroup')
  }

  /** Puts an existing group under another parent: Keycloak moves a group that is posted with its id to a parent's children. The quiet request:
   *  a move answers with no body, and a refusal names the status only (Keycloak's text names the group). */
  async moveGroup(parentId: string, childId: string, name: string): Promise<void> {
    seg(childId) // it travels in the body: checked like an id that travels in the path
    await this.requestQuiet('POST', `/groups/${seg(parentId)}/children`, { id: childId, name })
  }

  async updateGroup(id: string, data: { name?: string; attributes?: Record<string, string[]> }): Promise<void> {
    return this.request<void>('PUT', `/groups/${seg(id)}`, data)
  }

  async deleteGroup(id: string): Promise<void> {
    return this.request<void>('DELETE', `/groups/${seg(id)}`)
  }

  async listGroupMembers(id: string): Promise<readonly KcUser[]> {
    return this.request<KcUser[]>('GET', `/groups/${seg(id)}/members`)
  }

  /** Returns all members of a Keycloak group. Fetches up to 1000 users (typical group size for a student union). */
  async getGroupMembers(groupId: string): Promise<readonly KcUser[]> {
    return this.request<KcUser[]>(
      'GET',
      `/groups/${seg(groupId)}/members?first=0&max=1000`
    )
  }

  async setGroupAttribute(groupId: string, key: string, value: string): Promise<void> {
    const group = await this.getGroup(groupId)
    const existing = group.attributes ?? {}
    // Immutable merge — never mutate the fetched group object
    const merged: Record<string, string[]> = { ...existing as Record<string, string[]>, [key]: [value] }
    return this.updateGroup(groupId, { attributes: merged })
  }

  /** #164: true iff the user has an OTP (TOTP) credential enrolled in Keycloak. */
  async hasOtpCredential(userId: string): Promise<boolean> {
    const creds = await this.request<Array<{ type: string }>>('GET', `/users/${seg(userId)}/credentials`)
    return creds.some((c) => c.type === 'otp')
  }
}

// Per-tenant admin-client registry (D-JWKS/#256-6, P2.1b T6): keyed by the
// CANONICAL tenant.id — realm names are not unique across tenants (two tenants
// may share a realm), so the realm must not be the cache key.
const _adminByTenantId = new Map<string, KeycloakAdminClient>()

export function getKeycloakAdminClient(
  tenant: Pick<TenantContext, 'id' | 'realmName' | 'kcAdminUrl' | 'kcClientId' | 'kcClientSecretRef'>,
): KeycloakAdminClient {
  const existing = _adminByTenantId.get(tenant.id)
  if (existing) return existing
  const client = new KeycloakAdminClient(
    tenant.kcAdminUrl, tenant.realmName, tenant.kcClientId, resolveSecret(tenant.kcClientSecretRef),
  )
  _adminByTenantId.set(tenant.id, client)
  return client
}

/** Drop a tenant's cached admin client (tenant suspend/delete, T8 eviction). */
export function evictKeycloakAdminClient(tenantId: string): void {
  _adminByTenantId.delete(tenantId)
}

/** Test seam: clear the per-tenant admin cache. */
export function __resetKcAdminCache(): void {
  _adminByTenantId.clear()
}

/** For callers already inside a resolved TenantContext (ALS). */
export function getKeycloakAdminClientForCurrentTenant(): KeycloakAdminClient {
  return getKeycloakAdminClient(getTenant())
}
