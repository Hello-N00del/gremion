import { DOMParser } from '@xmldom/xmldom'
import { serviceEnv } from '$lib/server/env/service-env'
import { isOwnHref } from './dav-own-href'

export interface DavEntry {
  href: string
  displayName: string
  contentType: string | null
  contentLength: number | null
  lastModified: string
  etag: string | null
  isCollection: boolean
}

export interface CalendarInfo {
  href: string
  displayName: string
  color: string | null
  enabled: boolean
}

export interface CalendarEvent {
  uid: string
  href: string
  etag: string | null
  icsData: string
}

export interface GroupFolderResult {
  id: number
  mountPoint: string
}

/** A group folder as the instance-wide list reports it: the ids of the groups that may open it. */
export interface GroupFolderListing extends GroupFolderResult {
  groups: string[]
  /** group id -> the permission bits Nextcloud reports for it; a group the list gave without bits is absent */
  groupPermissions?: Record<string, number>
  /** the bytes its files take (negative: not scanned yet); absent when the list reports no number */
  size?: number
}

/** The last segment of a DAV href as a name: hrefs are percent-encoded, a name is not (used when the server sends no displayname). */
function nameOfHref(href: string): string {
  const last = href.split('/').filter(Boolean).pop() ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

/**
 * Typed error for a non-OK Nextcloud response. Carries the structured fields the
 * files API needs to instrument the intermittent "<!DOCTYPE … is not valid JSON"
 * failure (#161): the upstream status, the response Content-Type, a body snippet,
 * and whether that body is an HTML page (login/401/error) returned where JSON or
 * WebDAV XML was expected. `message` keeps the legacy
 * "Nextcloud <method> <path> → <status>: <snippet>" format so existing callers
 * (and the `/→ (40[34]):/` status-extraction regex in the files route) keep
 * working unchanged.
 */
export class NextcloudResponseError extends Error {
  readonly method: string
  readonly path: string
  readonly status: number
  readonly contentType: string | null
  readonly bodySnippet: string
  /** True when the upstream body looks like an HTML document (leading <!DOCTYPE
   *  or <html), or the Content-Type is text/html — the exact shape that makes a
   *  downstream `res.json()` throw "Unexpected token '<'". */
  readonly isHtml: boolean

  constructor(opts: {
    method: string
    path: string
    status: number
    contentType: string | null
    bodySnippet: string
  }) {
    super(`Nextcloud ${opts.method} ${opts.path} → ${opts.status}: ${opts.bodySnippet}`)
    this.name = 'NextcloudResponseError'
    this.method = opts.method
    this.path = opts.path
    this.status = opts.status
    this.contentType = opts.contentType
    this.bodySnippet = opts.bodySnippet
    this.isHtml =
      /^\s*<(?:!doctype|html)/i.test(opts.bodySnippet) ||
      (opts.contentType?.toLowerCase().includes('text/html') ?? false)
  }
}

/** Build a NextcloudResponseError from a failed Response (reads its body). */
async function responseError(method: string, path: string, res: Response): Promise<NextcloudResponseError> {
  const bodySnippet = await res
    .text()
    .then((t) => t.slice(0, 200))
    .catch(() => '')
  return new NextcloudResponseError({
    method,
    path,
    status: res.status,
    contentType: res.headers?.get('Content-Type') ?? null,
    bodySnippet,
  })
}

/** How long a request to the administration interfaces (OCS, group folders) waits for its answer. DAV requests carry
 *  file bytes and have no limit of their own. */
const ADMIN_TIMEOUT_MS = 60_000
/** For the calls that delete a folder or an account: Nextcloud deletes the files before it answers. */
const REMOVE_FILES_TIMEOUT_MS = 5 * 60_000
const ADMIN_PATHS = ['/ocs/', '/index.php/apps/groupfolders/']

export class NextcloudClient {
  constructor(
    private readonly baseUrl: string,
    private readonly adminUser: string,
    private readonly adminPassword: string,
    /** CalDAV per-user tokens: "user1:token1,user2:token2" */
    private readonly caldavUserTokens: string = '',
    /** WebDAV / Files per-user credentials: "user1:password1,user2:password2"
     *  Used because X-Nextcloud-User impersonation does not expose user files via WebDAV.
     *  Legacy/fallback path — the durable mechanism is the per-request OIDC bearer below. */
    private readonly webdavUserTokens: string = '',
    /** WI-5b durable per-user WebDAV auth: the logged-in user's Keycloak access
     *  token. When set, it is used as a `Bearer` for WebDAV (NC `user_oidc` validates
     *  it as that user), so no per-user app token needs minting/storing and every
     *  provisioned user is covered automatically. Falls back to webdavUserTokens
     *  when unset (e.g. system/admin contexts that have no user session). */
    private readonly webdavBearer: string = ''
  ) {}

  private authHeader(): string {
    return 'Basic ' + Buffer.from(this.adminUser + ':' + this.adminPassword).toString('base64')
  }

  /** Validate that the configured admin Basic credentials are accepted by
   *  Nextcloud. Used by the setup health check to surface a bad/empty
   *  NEXTCLOUD_ADMIN_PASSWORD distinctly from mere reachability. Returns false
   *  on any auth/transport failure rather than throwing, so the caller can
   *  treat it as a boolean probe. Calls GET ocs/v2.php/cloud/user (whoami) with
   *  admin Basic auth + OCS-APIRequest header. Nextcloud answers an
   *  authentication failure with HTTP 401 (and/or OCS meta statuscode 997), so
   *  both signals are checked. */
  async validateCredentials(timeoutMs = 3000): Promise<boolean> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const url = this.baseUrl.replace(/\/$/, '') + '/ocs/v2.php/cloud/user?format=json'
      const res = await fetch(url, {
        headers: {
          Authorization: this.authHeader(),
          'OCS-APIRequest': 'true',
          Accept: 'application/json'
        },
        signal: controller.signal
      })
      clearTimeout(timer)
      if (!res.ok) return false
      // Some Nextcloud versions return HTTP 200 with an OCS error envelope on
      // bad credentials — treat a non-2xx OCS meta statuscode as invalid.
      try {
        const body = (await res.json()) as { ocs?: { meta?: { statuscode?: number } } }
        const code = body.ocs?.meta?.statuscode
        if (code !== undefined && (code < 200 || code >= 300)) return false
      } catch {
        // Non-JSON 2xx body — accept HTTP-level success.
      }
      return true
    } catch {
      return false
    }
  }

  /** Look up a per-user auth header from a comma-separated "user:secret" string. */
  private lookupUserAuth(userId: string, tokenString: string): string | null {
    for (const entry of tokenString.split(',')) {
      const colon = entry.indexOf(':')
      if (colon < 1) continue
      const u = entry.slice(0, colon).trim()
      const t = entry.slice(colon + 1).trim()
      if (u === userId && t) return 'Basic ' + Buffer.from(`${u}:${t}`).toString('base64')
    }
    return null
  }

  /** Per-user CalDAV token (app password). */
  private userAuthHeader(userId: string): string | null {
    return this.lookupUserAuth(userId, this.caldavUserTokens)
  }

  /** Per-user WebDAV auth. Prefers the logged-in user's OIDC bearer (WI-5b —
   *  durable, covers every provisioned user); falls back to a configured app
   *  token, then null (caller decides). The bearer is always the current
   *  request's user, which is also the `userId` every files-route call passes. */
  private webdavUserAuth(userId: string): string | null {
    if (this.webdavBearer) return `Bearer ${this.webdavBearer}`
    return this.lookupUserAuth(userId, this.webdavUserTokens)
  }

  private async request(
    method: string,
    path: string,
    opts?: { headers?: Record<string, string>; body?: string; impersonate?: string; userAuth?: string; signal?: AbortSignal }
  ): Promise<Response> {
    const url = this.baseUrl.replace(/\/$/, '') + path
    const headers: Record<string, string> = {
      Authorization: opts?.userAuth ?? this.authHeader(),
      'OCS-APIRequest': 'true',
      ...opts?.headers
    }
    // X-Nextcloud-User only works for WebDAV files, not CalDAV — skip when userAuth is set
    if (opts?.impersonate && !opts.userAuth) {
      headers['X-Nextcloud-User'] = opts.impersonate
    }
    const signal = opts?.signal ?? (ADMIN_PATHS.some((p) => path.startsWith(p)) ? AbortSignal.timeout(ADMIN_TIMEOUT_MS) : undefined)
    const res = await fetch(url, { method, headers, body: opts?.body, signal })
    if (!res.ok) {
      throw await responseError(method, path, res)
    }
    return res
  }

  /**
   * An administration call that changes something; returns the data of the answer. The OCS v1 endpoints and the group
   * folder routes answer a refusal with HTTP 200 and name it in the answer, so the result code is read there: 100 and
   * 200 are success, as is a code in `alreadySo` (what the call asks for holds already). Anything else throws, an
   * answer without a code too. The error names `what` and the code and nothing else: a path can carry an account id,
   * and a text of the server could read as "not found", which the removal outbox passes over.
   */
  private async change(
    what: string,
    method: string,
    path: string,
    opts: { headers?: Record<string, string>; body?: string; signal?: AbortSignal; alreadySo?: readonly number[] } = {}
  ): Promise<unknown> {
    const res = await this.request(method, `${path}?format=json`, opts)
    const answer = (await res.json().catch(() => null)) as { ocs?: { meta?: { statuscode?: unknown }; data?: unknown } } | null
    const code = answer?.ocs?.meta?.statuscode
    if (typeof code !== 'number') throw new Error(`Nextcloud ${what}: the answer has no result code`)
    if (code !== 100 && code !== 200 && !opts.alreadySo?.includes(code)) throw new Error(`Nextcloud ${what} → OCS status ${code}`)
    return answer?.ocs?.data
  }

  async propfind(path: string, userId: string, depth: '0' | '1' = '1'): Promise<DavEntry[]> {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<D:propfind xmlns:D="DAV:" xmlns:oc="http://owncloud.org/ns">
  <D:prop>
    <D:displayname/>
    <D:getcontenttype/>
    <D:getcontentlength/>
    <D:getlastmodified/>
    <D:getetag/>
    <D:resourcetype/>
    <oc:size/>
  </D:prop>
</D:propfind>`
    const userAuth = this.webdavUserAuth(userId)
    const res = await this.request('PROPFIND', path, {
      headers: { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
      body,
      ...(userAuth ? { userAuth } : { impersonate: userId })
    })
    const xml = await res.text()
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    const responses = Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))
    const entries: DavEntry[] = []
    for (const resp of responses) {
      const href = resp.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent ?? ''
      // Skip the collection's own entry. Nextcloud may prefix hrefs with the configured
      // webroot (e.g. /cloud) and writes its own percent-encoding, so compare decoded paths.
      // Depth 0 asks about the path itself: there that entry is the answer.
      if (depth !== '0' && isOwnHref(href, path)) continue
      const propstat = resp.getElementsByTagNameNS('DAV:', 'propstat')[0]
      const prop = propstat?.getElementsByTagNameNS('DAV:', 'prop')[0]
      const resourcetype = prop?.getElementsByTagNameNS('DAV:', 'resourcetype')[0]
      const isCollection =
        (resourcetype?.getElementsByTagNameNS('DAV:', 'collection').length ?? 0) > 0
      const displayName =
        prop?.getElementsByTagNameNS('DAV:', 'displayname')[0]?.textContent ??
        nameOfHref(href)
      const contentType =
        prop?.getElementsByTagNameNS('DAV:', 'getcontenttype')[0]?.textContent ?? null
      const contentLengthStr =
        prop?.getElementsByTagNameNS('DAV:', 'getcontentlength')[0]?.textContent ?? null
      // A folder has no content length: Nextcloud reports what it holds as oc:size. Unknown stays null, never 0.
      const ocSizeStr = prop?.getElementsByTagNameNS('http://owncloud.org/ns', 'size')[0]?.textContent ?? null
      const sizeText = (contentLengthStr || ocSizeStr || '').trim()
      const contentLength = /^\d+$/.test(sizeText) ? parseInt(sizeText, 10) : null
      const lastModified =
        prop?.getElementsByTagNameNS('DAV:', 'getlastmodified')[0]?.textContent ?? ''
      const etag = prop?.getElementsByTagNameNS('DAV:', 'getetag')[0]?.textContent ?? null
      entries.push({ href, displayName, contentType, contentLength, lastModified, etag, isCollection })
    }
    return entries
  }

  /** False only where Nextcloud says this person may create no file in the folder at `path` (oc:permissions, the
   *  folder's own entry, has no C). An entry that reports none counts as yes: every write is Nextcloud's to decide. */
  async mayCreate(path: string, userId: string): Promise<boolean> {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<D:propfind xmlns:D="DAV:" xmlns:oc="http://owncloud.org/ns">
  <D:prop><oc:permissions/></D:prop>
</D:propfind>`
    const userAuth = this.webdavUserAuth(userId)
    const res = await this.request('PROPFIND', path, {
      headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      body,
      ...(userAuth ? { userAuth } : { impersonate: userId })
    })
    const doc = new DOMParser().parseFromString(await res.text(), 'text/xml')
    const permissions = doc.getElementsByTagNameNS('http://owncloud.org/ns', 'permissions')[0]?.textContent
    return !permissions || permissions.includes('C')
  }

  /** The bytes of the entry at `path` itself, of a file or of a whole folder. A folder that is not scanned yet
   *  is reported with a negative size and counts as 0; an answer that reports no size at all throws. */
  async sizeOf(path: string, userId: string): Promise<number> {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<D:propfind xmlns:D="DAV:" xmlns:oc="http://owncloud.org/ns">
  <D:prop><D:getcontentlength/><oc:size/></D:prop>
</D:propfind>`
    const userAuth = this.webdavUserAuth(userId)
    const res = await this.request('PROPFIND', path, {
      headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      body,
      ...(userAuth ? { userAuth } : { impersonate: userId })
    })
    const doc = new DOMParser().parseFromString(await res.text(), 'text/xml')
    const text = (
      doc.getElementsByTagNameNS('http://owncloud.org/ns', 'size')[0]?.textContent ||
      doc.getElementsByTagNameNS('DAV:', 'getcontentlength')[0]?.textContent ||
      ''
    ).trim()
    if (!/^-?\d+$/.test(text)) throw new Error('Nextcloud PROPFIND: no size is reported for the entry')
    return Math.max(0, Number(text))
  }

  async download(path: string, userId: string): Promise<Response> {
    const userAuth = this.webdavUserAuth(userId)
    return this.request('GET', path, userAuth ? { userAuth } : { impersonate: userId })
  }

  async upload(
    path: string,
    userId: string,
    body: BodyInit,
    contentType: string,
    opts: { onlyNew?: boolean; length?: number; mtime?: number } = {}
  ): Promise<void> {
    const url = this.baseUrl.replace(/\/$/, '') + path
    const userAuth = this.webdavUserAuth(userId)
    // The DOM typings lack `duplex`; widen only that one field so method, headers and body stay checked.
    const init: RequestInit & { duplex?: 'half' } = {
      method: 'PUT',
      headers: {
        Authorization: userAuth ?? this.authHeader(),
        'OCS-APIRequest': 'true',
        'Content-Type': contentType,
        ...(opts.onlyNew ? { 'If-None-Match': '*' } : {}),
        ...(opts.mtime !== undefined ? { 'X-OC-Mtime': String(opts.mtime) } : {}),
        // without it a stream goes up chunked, and Nextcloud keeps whatever arrived before the stream broke off.
        // For any other body fetch names the length itself.
        ...(opts.length !== undefined && body instanceof ReadableStream ? { 'Content-Length': String(opts.length) } : {}),
        ...(!userAuth ? { 'X-Nextcloud-User': userId } : {})
      },
      body,
      // Node fetch requires duplex for a streaming request body (as service-client.ts does).
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {})
    }
    const res = await fetch(url, init)
    if (!res.ok) {
      throw await responseError('PUT', path, res)
    }
  }

  async delete(path: string, userId: string): Promise<void> {
    const userAuth = this.webdavUserAuth(userId)
    await this.request('DELETE', path, userAuth ? { userAuth } : { impersonate: userId })
  }

  async move(fromPath: string, toPath: string, userId: string): Promise<void> {
    const destination = this.baseUrl.replace(/\/$/, '') + toPath
    const userAuth = this.webdavUserAuth(userId)
    await this.request('MOVE', fromPath, {
      headers: { Destination: destination, Overwrite: 'F' },
      ...(userAuth ? { userAuth } : { impersonate: userId })
    })
  }

  async copy(fromPath: string, toPath: string, userId: string): Promise<void> {
    const destination = this.baseUrl.replace(/\/$/, '') + toPath
    const userAuth = this.webdavUserAuth(userId)
    await this.request('COPY', fromPath, {
      headers: { Destination: destination, Overwrite: 'F' },
      ...(userAuth ? { userAuth } : { impersonate: userId })
    })
  }

  async mkcol(path: string, userId: string): Promise<void> {
    const userAuth = this.webdavUserAuth(userId)
    await this.request('MKCOL', path, userAuth ? { userAuth } : { impersonate: userId })
  }

  /** List all group folders known to this NC instance.
   *  NC returns an id-keyed object on older versions and an array on newer ones —
   *  both shapes are normalised; an empty install answers with an empty one of them.
   *  An answer that carries no list (a `null`/`false`/missing data field) or an OCS
   *  status other than 100/200 THROWS: an empty list means "there are no folders", and
   *  a caller that reads that from an answer it could not read would replace or adopt
   *  folders on a wrong premise (as listGroupMembers does for its answer). Every folder carries the ids of its groups:
   *  NC reports them as an object keyed by group id (group id -> permissions), or
   *  as an empty array for a folder nobody was granted on yet. The list spans the
   *  whole instance, so a caller that adopts a folder must check the groups too:
   *  the mount point alone does not tell whose folder it is. */
  async listGroupFolders(): Promise<GroupFolderListing[]> {
    const res = await this.request('GET', '/index.php/apps/groupfolders/folders?format=json')
    const json = (await res.json()) as { ocs?: { meta?: { statuscode?: number; message?: string }; data?: unknown } } | null
    const code = json?.ocs?.meta?.statuscode
    if (code !== undefined && code !== 100 && code !== 200) {
      throw new Error(`Nextcloud group folders → OCS status ${code}: ${json?.ocs?.meta?.message ?? ''}`.trim())
    }
    const data = json?.ocs?.data
    if (data === null || typeof data !== 'object') throw new Error('Nextcloud group folders → the answer has no folder list')
    const entries: Array<{ id: number; mount_point: string; groups?: unknown; size?: unknown }> = Array.isArray(data)
      ? data
      : Object.values(data)
    return entries.map((e) => {
      const size = finiteNumber(e.size)
      return {
        id: Number(e.id), mountPoint: e.mount_point, groups: groupIdsOf(e.groups), groupPermissions: groupPermissionsOf(e.groups),
        ...(size === undefined ? {} : { size })
      }
    })
  }

  /** The bytes every account of the instance uses in its own storage (group folders are not part of it), from
   *  one OCS call for all accounts; null for an account the answer reports no figure for. The answer also
   *  carries names and addresses: only the id and the figure are read, and nothing else is kept. */
  async userUsage(opts: { signal?: AbortSignal } = {}): Promise<Map<string, number | null>> {
    const res = await this.request('GET', '/ocs/v1.php/cloud/users/details?format=json', { signal: opts.signal })
    const json = (await res.json()) as {
      ocs?: { meta?: { statuscode?: number }; data?: { users?: unknown } | null }
    } | null
    const code = json?.ocs?.meta?.statuscode
    if (code !== undefined && code !== 100 && code !== 200) throw new Error(`Nextcloud user details: OCS status ${code}`)
    const users = json?.ocs?.data?.users
    if (users === null || typeof users !== 'object') throw new Error('Nextcloud user details: the answer has no users')
    const usage = new Map<string, number | null>()
    for (const [id, entry] of Object.entries(users)) {
      const used = finiteNumber((entry as { quota?: { used?: unknown } } | null)?.quota?.used)
      usage.set(id, used === undefined ? null : Math.max(0, used))
    }
    return usage
  }

  async createGroupFolder(mountPoint: string): Promise<GroupFolderResult> {
    const data = (await this.change('create group folder', 'POST', '/index.php/apps/groupfolders/folders', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `mountpoint=${encodeURIComponent(mountPoint)}`
    })) as { id: number; mount_point: string }
    return { id: data.id, mountPoint: data.mount_point }
  }

  async assignGroupFolderPermissions(
    folderId: number,
    groupId: string,
    permissions = 31
  ): Promise<void> {
    // 1. Add the group to the folder (groupfolders Folder#addGroup route).
    await this.change('add group to group folder', 'POST', `/index.php/apps/groupfolders/folders/${folderId}/groups`, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `group=${encodeURIComponent(groupId)}`
    })
    // 2. Set its permission level.
    await this.setGroupFolderPermissions(folderId, groupId, permissions)
  }

  /** Give a group folder a new mount point (groupfolders Folder#renameFolder route). The folder keeps its id, its groups and its files. */
  async renameGroupFolder(folderId: number, mountPoint: string): Promise<void> {
    await this.change('rename group folder', 'POST', `/index.php/apps/groupfolders/folders/${folderId}/mountpoint`, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `mountpoint=${encodeURIComponent(mountPoint)}`
    })
  }

  /** Set the permission level of a group that is already on the folder (groupfolders Folder#setPermissions route). */
  async setGroupFolderPermissions(folderId: number, groupId: string, permissions = 31): Promise<void> {
    await this.change(
      'set group folder permissions',
      'POST',
      `/index.php/apps/groupfolders/folders/${folderId}/groups/${encodeURIComponent(groupId)}`,
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `permissions=${permissions}` }
    )
  }

  /** Create a Nextcloud group via the OCS provisioning API. Idempotent: "the group exists" (102) is success. */
  async createGroup(groupId: string): Promise<void> {
    await this.change('create group', 'POST', '/ocs/v1.php/cloud/groups', {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `groupid=${encodeURIComponent(groupId)}`,
      alreadySo: [102]
    })
  }

  /** The user ids in one Nextcloud group (OCS provisioning API, Karenz p2 t16: the retained sink
   *  syncs its read group against the current role holders). The OCS v1 API answers an unknown
   *  group with HTTP 200 and a failure envelope (statuscode 101), and an answer without a `users`
   *  list is unreadable: both THROW, because "nobody is in the group" would make the caller add
   *  everyone and remove nobody on a wrong premise. */
  async listGroupMembers(groupId: string): Promise<string[]> {
    const res = await this.request('GET', `/ocs/v1.php/cloud/groups/${encodeURIComponent(groupId)}?format=json`)
    const json = (await res.json()) as {
      ocs?: { meta?: { statuscode?: number; message?: string }; data?: { users?: unknown } }
    }
    const code = json?.ocs?.meta?.statuscode
    if (code !== undefined && code !== 100 && code !== 200) {
      throw new Error(`Nextcloud group members → OCS status ${code}: ${json.ocs?.meta?.message ?? ''}`.trim())
    }
    const users = json?.ocs?.data?.users
    if (!Array.isArray(users)) throw new Error('Nextcloud group members → the answer has no users list')
    return users.map((u) => String(u))
  }

  /** A group that is gone already (101) is success: a teardown is repeated. */
  async deleteGroup(groupId: string): Promise<void> {
    await this.change('delete group', 'DELETE', `/ocs/v1.php/cloud/groups/${encodeURIComponent(groupId)}`, { alreadySo: [101] })
  }

  async addUserToGroup(userId: string, groupId: string): Promise<void> {
    await this.change('add account to group', 'POST', `/ocs/v1.php/cloud/users/${encodeURIComponent(userId)}/groups`, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `groupid=${encodeURIComponent(groupId)}`
    })
  }

  /** An account that is gone (103) is in no group: success. A person who is not in the group is answered with success
   *  by Nextcloud itself. A group it does not know (102) throws. */
  async removeUserFromGroup(userId: string, groupId: string): Promise<void> {
    await this.change('remove account from group', 'DELETE', `/ocs/v1.php/cloud/users/${encodeURIComponent(userId)}/groups`, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `groupid=${encodeURIComponent(groupId)}`,
      alreadySo: [103]
    })
  }

  /** Delete a Nextcloud account and its personal files (OCS provisioning API;
   *  TRD-196 erasure). Returns true when an account was deleted, false when there
   *  was none (OCS v2 answers 404), so a re-run is idempotent. Refuses the admin
   *  account and an empty id: a mis-resolved subject must never take the admin
   *  out. Group-folder content is not owned by the account and stays. */
  async deleteUser(userId: string): Promise<boolean> {
    if (userId.trim() === '') throw new Error('deleteUser: empty user id')
    if (userId === this.adminUser) throw new Error('deleteUser: refusing to delete the Nextcloud admin account')
    try {
      await this.change('delete account', 'DELETE', `/ocs/v2.php/cloud/users/${encodeURIComponent(userId)}`, {
        signal: AbortSignal.timeout(REMOVE_FILES_TIMEOUT_MS)
      })
      return true
    } catch (err) {
      if (err instanceof NextcloudResponseError && err.status === 404) return false
      throw err
    }
  }

  /** A folder that is gone already (404) is success: a teardown is repeated. */
  async deleteGroupFolder(folderId: number): Promise<void> {
    try {
      await this.change('delete group folder', 'DELETE', `/index.php/apps/groupfolders/folders/${folderId}`, {
        signal: AbortSignal.timeout(REMOVE_FILES_TIMEOUT_MS),
        alreadySo: [404]
      })
    } catch (err) {
      // A folder that is gone is answered with HTTP 404, and so is everything while the folder app is switched off. The
      // folder counts as gone only when the server lists its folders and this one is not among them.
      if (!(err instanceof NextcloudResponseError) || err.status !== 404) throw err
      if ((await this.listGroupFolders()).some((f) => f.id === folderId)) throw err
    }
  }

  /** Pre-create (or update) a Nextcloud account managed by the user_oidc app
   *  so a committee member has a working account before their first SSO login.
   *  `userId` is the raw Keycloak UUID. It is the NC user id when the provider
   *  named by `providerId` has --unique-uid=0 (the primary customer's provider,
   *  the default of NEXTCLOUD_OIDC_PROVIDER_ID); under a provider with unique-uid
   *  on, user_oidc derives the NC user id from the provider id and this id.
   *  The callers address the account by the raw id. Idempotent:
   *  user_oidc's createUser is create-or-update. */
  async provisionOidcUser(data: {
    providerId: number
    userId: string
    displayName?: string | null
    email?: string | null
  }): Promise<void> {
    await this.change('create account', 'POST', '/ocs/v2.php/apps/user_oidc/api/v1/user', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        providerId: data.providerId,
        userId: data.userId,
        displayName: data.displayName ?? undefined,
        email: data.email ?? undefined
      })
    })
  }

  async listCalendars(userId: string): Promise<CalendarInfo[]> {
    const path = `/remote.php/dav/calendars/${encodeURIComponent(userId)}/`
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<D:propfind xmlns:D="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:apple="http://apple.com/ns/ical/">
  <D:prop>
    <D:displayname/>
    <cal:calendar-enabled/>
    <apple:calendar-color/>
  </D:prop>
</D:propfind>`
    const res = await this.request('PROPFIND', path, {
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body,
      impersonate: userId,
      userAuth: this.userAuthHeader(userId) ?? undefined,
    })
    const xml = await res.text()
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    const responses = Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))
    const calendars: CalendarInfo[] = []
    for (const resp of responses) {
      const href = resp.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent ?? ''
      if (href === path) continue
      const prop = resp.getElementsByTagNameNS('DAV:', 'propstat')[0]
        ?.getElementsByTagNameNS('DAV:', 'prop')[0]
      const enabledText = prop
        ?.getElementsByTagNameNS('urn:ietf:params:xml:ns:caldav', 'calendar-enabled')[0]
        ?.textContent ?? '0'
      if (enabledText !== '1') continue
      const displayName = prop?.getElementsByTagNameNS('DAV:', 'displayname')[0]?.textContent ?? ''
      const color =
        prop?.getElementsByTagNameNS('http://apple.com/ns/ical/', 'calendar-color')[0]
          ?.textContent ?? null
      calendars.push({ href, displayName, color, enabled: true })
    }
    return calendars
  }

  async listEvents(
    calPath: string,
    userId: string,
    rangeStart: string,
    rangeEnd: string
  ): Promise<CalendarEvent[]> {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
  <D:prop>
    <D:getetag/>
    <C:calendar-data/>
  </D:prop>
  <C:filter>
    <C:comp-filter name="VCALENDAR">
      <C:comp-filter name="VEVENT">
        <C:time-range start="${rangeStart}" end="${rangeEnd}"/>
      </C:comp-filter>
    </C:comp-filter>
  </C:filter>
</C:calendar-query>`
    const res = await this.request('REPORT', calPath, {
      headers: {
        Depth: '1',
        'Content-Type': 'application/xml; charset=utf-8'
      },
      body,
      impersonate: userId,
      userAuth: this.userAuthHeader(userId) ?? undefined,
    })
    const xml = await res.text()
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    const responses = Array.from(doc.getElementsByTagNameNS('DAV:', 'response'))
    const events: CalendarEvent[] = []
    for (const resp of responses) {
      const href = resp.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent ?? ''
      const prop = resp.getElementsByTagNameNS('DAV:', 'propstat')[0]
        ?.getElementsByTagNameNS('DAV:', 'prop')[0]
      const etag = prop?.getElementsByTagNameNS('DAV:', 'getetag')[0]?.textContent ?? null
      const icsData =
        prop
          ?.getElementsByTagNameNS('urn:ietf:params:xml:ns:caldav', 'calendar-data')[0]
          ?.textContent ?? ''
      if (!icsData) continue
      const uidMatch = icsData.match(/^UID:(.+)$/m)
      const uid = uidMatch ? uidMatch[1].trim() : href.split('/').pop()?.replace('.ics', '') ?? ''
      events.push({ uid, href, etag, icsData })
    }
    return events
  }

  async getEvent(eventPath: string, userId: string): Promise<CalendarEvent> {
    const res = await this.request('GET', eventPath, {
      impersonate: userId,
      userAuth: this.userAuthHeader(userId) ?? undefined,
    })
    const icsData = await res.text()
    const etag = res.headers.get('ETag')
    const uidMatch = icsData.match(/^UID:(.+)$/m)
    const uid = uidMatch ? uidMatch[1].trim() : eventPath.split('/').pop()?.replace('.ics', '') ?? ''
    return { uid, href: eventPath, etag, icsData }
  }

  async createOrUpdateEvent(
    calPath: string,
    uid: string,
    userId: string,
    icsData: string
  ): Promise<void> {
    const eventPath = calPath.replace(/\/$/, '') + '/' + uid + '.ics'
    const url = this.baseUrl.replace(/\/$/, '') + eventPath
    const userAuth = this.userAuthHeader(userId)
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: userAuth ?? this.authHeader(),
        'OCS-APIRequest': 'true',
        'Content-Type': 'text/calendar; charset=utf-8',
        ...(!userAuth ? { 'X-Nextcloud-User': userId } : {})
      },
      body: icsData
    })
    if (!res.ok) {
      const snippet = await res.text().then((t) => t.slice(0, 200)).catch(() => '')
      throw new Error(`Nextcloud PUT event ${eventPath} → ${res.status}: ${snippet}`)
    }
  }

  async deleteEvent(eventPath: string, userId: string): Promise<void> {
    await this.request('DELETE', eventPath, {
      impersonate: userId,
      userAuth: this.userAuthHeader(userId) ?? undefined,
    })
  }

  /** Get the Nextcloud internal fileId for a WebDAV path.
   *  Uses PROPFIND Depth:0 with the {http://owncloud.org/ns}fileid property.
   *  Used by the collaborative editor (WOPI) flow to resolve a path to the
   *  numeric identifier that richdocuments expects. */
  async getFileId(path: string, userId: string): Promise<number> {
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<D:propfind xmlns:D="DAV:" xmlns:oc="http://owncloud.org/ns">
  <D:prop><oc:fileid/></D:prop>
</D:propfind>`
    const userAuth = this.webdavUserAuth(userId)
    const res = await this.request('PROPFIND', path, {
      headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      body,
      ...(userAuth ? { userAuth } : { impersonate: userId })
    })
    const xml = await res.text()
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    const fileIdEl = doc.getElementsByTagNameNS('http://owncloud.org/ns', 'fileid')[0]
    const fileId = parseInt(fileIdEl?.textContent ?? '', 10)
    if (isNaN(fileId)) {
      throw new Error(`Could not parse fileId from PROPFIND response for ${path}`)
    }
    return fileId
  }

  /** Create a short-lived direct-edit session via richdocuments OCS API.
   *  Returns the Nextcloud direct-view page URL (single-use token embedded in path).
   *  fileId must come from getFileId(). Calls as the user (per-user token). */
  async getDirectEditUrl(fileId: number, userId: string): Promise<string> {
    const userAuth = this.webdavUserAuth(userId)
    const res = await this.request(
      'POST',
      '/ocs/v2.php/apps/richdocuments/api/v1/document?format=json',
      {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `fileId=${fileId}`,
        ...(userAuth ? { userAuth } : { impersonate: userId })
      }
    )
    const data = (await res.json()) as { ocs?: { data?: { url?: string } } }
    const url = data.ocs?.data?.url
    if (!url) throw new Error('createDirect: missing url in response')
    return url
  }

  /** Resolve a full browser-ready Collabora editor URL for the given file.
   *
   * Nextcloud's createDirect API returns a single-use page URL that is blocked
   * by Nextcloud's own CSP when embedded in an iframe from a different origin.
   * This method fetches that page server-side (consuming the one-time token),
   * extracts the WOPI token and urlsrc from the embedded initial state, and
   * constructs the direct Collabora URL that the browser CAN embed.
   *
   * `opts.publicOrigin` is the origin the person's browser has for this app
   * (the customer host). Nextcloud stores the host of the request that mints
   * the WOPI token and hands it to Collabora as the target of every message the
   * editor posts to its page (save, close, UI_Close). That request is this
   * server-side fetch, which names Nextcloud by its in-network name, so without
   * the origin Collabora posts to `http://nextcloud` and the browser drops each
   * message. The origin travels as X-Forwarded-Host / X-Forwarded-Proto, which
   * Nextcloud honours from a trusted proxy (the state network) once no
   * overwritehost pins the host (docker/nextcloud/hooks/before-starting/
   * pin-editor-origin.sh). Nextcloud answers a host that is not one of its
   * trusted domains with HTTP 400 (a page without editor state is handled the
   * same way); the page fetch is then repeated without the origin so editing
   * still opens. A failure of createDirect itself (Nextcloud down) is not
   * retried.
   *
   * richdocuments keeps ONE public_wopi_url, the primary host's, so `doc.urlsrc` names that host
   * for every customer, and the browser of a customer on another host may not frame it
   * (frame-src 'self'). With `opts.publicOrigin` the origin of `urlsrc` is therefore replaced by it
   * (see onOrigin); without it the URL is returned as Nextcloud gave it.
   *
   * Returns { editorUrl, tokenTtl } where:
   *   - editorUrl: full Collabora URL with WOPISrc + access_token + access_token_ttl
   *   - tokenTtl:  Unix seconds timestamp when the WOPI token expires */
  async getCollaboraEditorUrl(
    fileId: number,
    userId: string,
    opts: { publicOrigin?: string } = {}
  ): Promise<{ editorUrl: string; tokenTtl: number }> {
    // a value that is set but is not a bare http(s) origin never reaches Nextcloud and never names the editor host
    if (opts.publicOrigin && !isBareOrigin(opts.publicOrigin)) {
      throw new Error('getCollaboraEditorUrl: publicOrigin is not a bare http(s) origin (scheme, host, optional port)')
    }
    const forwarded = forwardedOriginHeaders(opts.publicOrigin)
    let state: EditorState
    if (Object.keys(forwarded).length === 0) {
      state = await this.fetchEditorState(fileId, userId, {})
    } else {
      try {
        state = await this.fetchEditorState(fileId, userId, forwarded)
      } catch (err) {
        if (!(err instanceof EditorPageError)) throw err
        console.warn(
          `Nextcloud editor page refused the public origin ${opts.publicOrigin} (${err instanceof Error ? err.message : 'unknown error'}); opening the editor without it. Is the host one of Nextcloud's trusted_domains?`
        )
        state = await this.fetchEditorState(fileId, userId, {})
      }
    }
    const { doc, callbackUrl } = state

    const wopiSrc =
      callbackUrl.replace(/\/$/, '') +
      `/index.php/apps/richdocuments/wopi/files/${doc.fileId}`

    const urlsrc = opts.publicOrigin ? onOrigin(doc.urlsrc, opts.publicOrigin) : doc.urlsrc

    const editorUrl =
      `${urlsrc}WOPISrc=${encodeURIComponent(wopiSrc)}` +
      `&access_token=${encodeURIComponent(doc.token)}` +
      `&access_token_ttl=${doc.token_ttl * 1000}`

    return { editorUrl, tokenTtl: doc.token_ttl }
  }

  /** One round of createDirect and the direct-view fetch. The direct token is single-use, so a
   *  repeat needs a fresh one. */
  private async fetchEditorState(
    fileId: number,
    userId: string,
    extraHeaders: Record<string, string>
  ): Promise<EditorState> {
    const directUrl = await this.getDirectEditUrl(fileId, userId)

    const pageRes = await fetch(
      directUrl,
      Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : undefined
    )
    if (!pageRes.ok) {
      const snippet = await pageRes.text().then((t) => t.slice(0, 200)).catch(() => '')
      throw new EditorPageError(`Nextcloud direct view page → ${pageRes.status}: ${snippet}`)
    }
    const html = await pageRes.text()

    const doc = extractInitialState<EditorState['doc']>(html, 'richdocuments-document')
    const callbackUrl = extractInitialState<string>(html, 'richdocuments-wopi_callback_url')

    if (!doc?.token || !doc?.urlsrc || !doc?.fileId || !callbackUrl) {
      throw new EditorPageError('Collabora editor data missing from Nextcloud direct view page')
    }
    return { doc, callbackUrl }
  }
}

/** A number, or a string that spells one; anything else is no figure. */
function finiteNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isFinite(n) ? n : undefined
}

/** The permission bits of a group folder's `groups` field when it is an id -> permissions object; none otherwise. */
function groupPermissionsOf(groups: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (groups && typeof groups === 'object' && !Array.isArray(groups)) {
    for (const [id, bits] of Object.entries(groups)) {
      const n = typeof bits === 'number' ? bits : typeof bits === 'string' && bits.trim() !== '' ? Number(bits) : NaN
      if (Number.isFinite(n)) out[id] = n
    }
  }
  return out
}

/** The group ids of a group folder's `groups` field: the keys of the id -> permissions object, or the
 *  strings of a plain list. An empty array (how PHP serialises an empty map) or anything else is none. */
function groupIdsOf(groups: unknown): string[] {
  if (Array.isArray(groups)) return groups.filter((g): g is string => typeof g === 'string')
  if (groups && typeof groups === 'object') return Object.keys(groups)
  return []
}

/** The direct-view page answered with an error or without editor state (as opposed to createDirect failing). */
class EditorPageError extends Error {}

interface EditorState {
  doc: { token: string; token_ttl: number; urlsrc: string; fileId: string }
  callbackUrl: string
}

/** X-Forwarded-Host and X-Forwarded-Proto for an origin the browser has. Empty when the value is
 *  not an http(s) origin with a plain host: an empty or malformed value never reaches Nextcloud. */
export function forwardedOriginHeaders(origin: string | undefined): Record<string, string> {
  if (!origin) return {}
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return {}
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return {}
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(url.host)) return {}
  return { 'X-Forwarded-Host': url.host, 'X-Forwarded-Proto': url.protocol.slice(0, -1) }
}

/** An http(s) origin and nothing else: scheme, plain host, optional port. No userinfo, path, query or
 *  fragment, and exactly what `URL.origin` would print (so no trailing slash). */
function isBareOrigin(origin: string): boolean {
  if (Object.keys(forwardedOriginHeaders(origin)).length === 0) return false
  try {
    return new URL(origin).origin === origin
  } catch {
    return false
  }
}

/** Collabora's path on every host: the /office router (net.service_root). */
const OFFICE_PATH = '/office/'

/** `urlsrc` with its origin replaced by `origin`; path, query and fragment are kept. The path must be
 *  below /office/ once the URL parser has resolved dot segments: anything else is not Collabora's
 *  address and is refused, never sent on to another host. `origin` is a bare origin (isBareOrigin). */
function onOrigin(urlsrc: string, origin: string): string {
  let parsed: URL
  try {
    parsed = new URL(urlsrc)
  } catch {
    throw new Error('Nextcloud editor state: urlsrc is not an absolute URL; expected an address below /office/')
  }
  if (!parsed.pathname.startsWith(OFFICE_PATH)) {
    throw new Error('Nextcloud editor state: urlsrc is not below /office/; refusing to move it to the request host')
  }
  // the primary host asking for itself keeps the URL byte for byte
  if (parsed.origin === origin) return urlsrc
  // everything after the authority is kept as Nextcloud wrote it: URL.search drops a bare trailing
  // "?", and the caller appends its parameters straight onto it
  const authority = /^[a-z][a-z0-9+.-]*:\/\/[^/\\?#]*/i.exec(urlsrc)
  const rest = authority ? urlsrc.slice(authority[0].length) : ''
  if (!rest.startsWith('/')) {
    throw new Error('Nextcloud editor state: urlsrc has no path below /office/; refusing to move it to the request host')
  }
  return origin + rest
}

/** Extract and JSON-parse a Nextcloud initial-state value from HTML.
 *  Initial states are encoded as base64 JSON in hidden input fields. */
function extractInitialState<T>(html: string, key: string): T | null {
  const match = html.match(
    new RegExp(`id="initial-state-${key.replace(/[-[\]{}()*+?.\\^$|]/g, '\\$&')}" value="([^"]+)"`)
  )
  if (!match) return null
  try {
    return JSON.parse(Buffer.from(match[1], 'base64').toString('utf-8')) as T
  } catch {
    return null
  }
}

/**
 * Build a NextcloudClient. Pass `webdavBearer` (the logged-in user's Keycloak
 * access token, from `locals.accessToken`) on per-user file requests so WebDAV
 * authenticates as that user via OIDC bearer (WI-5b). System/admin contexts
 * (provisioning, newsletter, protocol publishing) omit it and keep admin Basic.
 */
export function createNextcloudClient(opts: { webdavBearer?: string } = {}): NextcloudClient {
  return new NextcloudClient(
    serviceEnv('NEXTCLOUD_URL') ?? 'http://nextcloud',
    serviceEnv('NEXTCLOUD_ADMIN_USER') ?? 'admin',
    serviceEnv('NEXTCLOUD_ADMIN_PASSWORD') ?? '',
    serviceEnv('NEXTCLOUD_CALDAV_USER_TOKENS') ?? '',
    serviceEnv('NEXTCLOUD_USER_TOKENS') ?? '',
    opts.webdavBearer ?? ''
  )
}
