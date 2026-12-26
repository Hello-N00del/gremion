import { describe, it, expect, vi } from 'vitest'
import { NextcloudClient } from './nextcloud-client'
import { isNotFound } from '$lib/server/governance/provisioning/not-found'

/** What Nextcloud answers to an administration call that went through. */
const DONE = JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100, message: 'OK' }, data: [] } })

function clientWithFetch(fetchImpl: typeof fetch) {
  vi.stubGlobal('fetch', fetchImpl)
  return new NextcloudClient('http://nc', 'admin', 'pw')
}

describe('NextcloudClient group methods', () => {
  it('createGroup posts the group id to the OCS endpoint', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: String(init.body) })
      return new Response(DONE, { status: 200 })
    }) as typeof fetch)
    await c.createGroup('ou-123')
    expect(calls[0].url).toContain('/ocs/v1.php/cloud/groups')
    expect(calls[0].body).toContain('groupid=ou-123')
  })

  it('addUserToGroup targets the user/groups OCS endpoint', async () => {
    const calls: string[] = []
    const c = clientWithFetch((async (url: string) => {
      calls.push(String(url))
      return new Response(DONE, { status: 200 })
    }) as typeof fetch)
    await c.addUserToGroup('user-1', 'ou-123')
    expect(calls[0]).toContain('/ocs/v1.php/cloud/users/user-1/groups')
  })
})

describe('NextcloudClient groupfolders methods', () => {
  it('createGroupFolder POSTs to index.php (not ocs/v2.php) and parses OCS-wrapped response', async () => {
    const calls: Array<{ url: string; method: string; body: string }> = []
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: String(init.method), body: String(init.body) })
      return new Response(
        JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100, message: 'OK', totalitems: '', itemsperpage: '' }, data: { id: 42, mount_point: 'StuRa/Finanzen', quota: -3, acl: false, acl_default_no_permission: false, size: 0, groups: [], group_details: [], manage: [] } } }),
        { status: 200 }
      )
    }) as typeof fetch)
    const result = await c.createGroupFolder('StuRa/Finanzen')
    expect(calls[0].method).toBe('POST')
    expect(calls[0].url).toContain('/index.php/apps/groupfolders/folders')
    expect(calls[0].url).not.toContain('/ocs/v2.php/apps/groupfolders/')
    expect(result).toEqual({ id: 42, mountPoint: 'StuRa/Finanzen' })
  })

  it('listGroupFolders returns the group ids of each folder, from the array shape and the id-keyed shape', async () => {
    const rows = [
      { id: 1, mount_point: 'Vorstand', groups: { 'ou-a': 31, 'ou-b': 1 } },
      { id: 2, mount_point: 'Leer', groups: [] }
    ]
    const answer = (data: unknown) => (async () => new Response(JSON.stringify({ ocs: { data } }), { status: 200 })) as unknown as typeof fetch
    const expected = [
      { id: 1, mountPoint: 'Vorstand', groups: ['ou-a', 'ou-b'], groupPermissions: { 'ou-a': 31, 'ou-b': 1 } },
      { id: 2, mountPoint: 'Leer', groups: [], groupPermissions: {} }
    ]
    expect(await clientWithFetch(answer(rows)).listGroupFolders()).toEqual(expected)
    expect(await clientWithFetch(answer({ '1': rows[0], '2': rows[1] })).listGroupFolders()).toEqual(expected)
    // a list that was read and is empty, in either shape, is a genuinely empty install
    expect(await clientWithFetch(answer([])).listGroupFolders()).toEqual([])
    expect(await clientWithFetch(answer({})).listGroupFolders()).toEqual([])
  })

  it('listGroupFolders throws when the answer carries no readable list, instead of reporting no folders', async () => {
    const reply = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch
    const failure = { ocs: { meta: { status: 'failure', statuscode: 997, message: 'Not authorised' }, data: [] } }
    await expect(clientWithFetch(reply(failure)).listGroupFolders()).rejects.toThrow('997')
    await expect(clientWithFetch(reply({ ocs: { meta: { statuscode: 100 }, data: null } })).listGroupFolders()).rejects.toThrow('no folder list')
    await expect(clientWithFetch(reply({ ocs: { meta: { statuscode: 100 }, data: false } })).listGroupFolders()).rejects.toThrow('no folder list')
    await expect(clientWithFetch(reply({ ocs: { meta: { statuscode: 100 } } })).listGroupFolders()).rejects.toThrow('no folder list')
    await expect(clientWithFetch(reply({})).listGroupFolders()).rejects.toThrow('no folder list')
  })

  it('assignGroupFolderPermissions first addGroup then setPermissions (two POST requests)', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const v21AddGroupResponse = JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100, message: 'OK' }, data: { success: true, folder: { id: 42, mount_point: 'StuRa/Finanzen', quota: -3, acl: false, acl_default_no_permission: false, size: 0, groups: { 'ou-finanzen': 31 }, group_details: { 'ou-finanzen': { displayName: 'ou-finanzen', permissions: 31, type: 'group' } }, manage: [] } } } })
    const v21SetPermsResponse = JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100, message: 'OK' }, data: { success: true, folder: { id: 42, mount_point: 'StuRa/Finanzen', quota: -3, acl: false, acl_default_no_permission: false, size: 0, groups: { 'ou-finanzen': 31 }, group_details: { 'ou-finanzen': { displayName: 'ou-finanzen', permissions: 31, type: 'group' } }, manage: [] } } } })
    let callIndex = 0
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: String(init.body) })
      return new Response(callIndex++ === 0 ? v21AddGroupResponse : v21SetPermsResponse, { status: 200 })
    }) as typeof fetch)
    await c.assignGroupFolderPermissions(42, 'ou-finanzen', 31)
    // Must make exactly 2 requests
    expect(calls).toHaveLength(2)
    // Request 1: addGroup — POST /folders/{id}/groups with group= in body
    expect(calls[0].url).toContain('/index.php/apps/groupfolders/folders/42/groups')
    expect(calls[0].url).not.toMatch(/\/groups\/[^/]/)  // no group id in path
    expect(calls[0].body).toContain('group=ou-finanzen')
    // Request 2: setPermissions — POST /folders/{id}/groups/{group} with permissions= in body
    expect(calls[1].url).toContain('/index.php/apps/groupfolders/folders/42/groups/ou-finanzen')
    expect(calls[1].body).toContain('permissions=31')
    // Neither should use the OCS v2 path
    expect(calls[0].url).not.toContain('/ocs/v2.php/apps/groupfolders/')
    expect(calls[1].url).not.toContain('/ocs/v2.php/apps/groupfolders/')
  })

  it('setGroupFolderPermissions sends only the permissions request for one group of a folder', async () => {
    const calls: Array<{ url: string; body: string }> = []
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: String(init.body) })
      return new Response(JSON.stringify({ ocs: { meta: { statuscode: 100 }, data: { success: true } } }), { status: 200 })
    }) as typeof fetch)
    await c.setGroupFolderPermissions(42, 'ou-finanzen', 31)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain('/index.php/apps/groupfolders/folders/42/groups/ou-finanzen')
    expect(calls[0].body).toContain('permissions=31')
  })

  it('renameGroupFolder POSTs the new mount point to the folder\'s mountpoint route, by folder id', async () => {
    const calls: Array<{ url: string; method: string; body: string }> = []
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: String(init.method), body: String(init.body) })
      return new Response(JSON.stringify({ ocs: { meta: { statuscode: 100 }, data: { success: true } } }), { status: 200 })
    }) as typeof fetch)
    await c.renameGroupFolder(42, 'Präsidium (k1-0a1b2c3d)')
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].url).toBe('http://nc/index.php/apps/groupfolders/folders/42/mountpoint?format=json')
    expect(calls[0].url).not.toContain('/ocs/v2.php/apps/groupfolders/')
    expect(calls[0].body).toBe(`mountpoint=${encodeURIComponent('Präsidium (k1-0a1b2c3d)')}`)
  })

  it('deleteGroupFolder sends DELETE to index.php groupfolders route', async () => {
    const calls: Array<{ url: string; method: string }> = []
    const v21DeleteResponse = JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100, message: 'OK' }, data: { success: true } } })
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: String(init.method) })
      return new Response(v21DeleteResponse, { status: 200 })
    }) as typeof fetch)
    await c.deleteGroupFolder(42)
    expect(calls[0].method).toBe('DELETE')
    expect(calls[0].url).toContain('/index.php/apps/groupfolders/folders/42')
    expect(calls[0].url).not.toContain('/ocs/v2.php/apps/groupfolders/')
  })
})

describe('NextcloudClient.provisionOidcUser', () => {
  it('POSTs the provider id and user details as JSON to the user_oidc OCS endpoint', async () => {
    const calls: Array<{ url: string; method: string; body: string; headers: Record<string, string> }> = []
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({
        url: String(url),
        method: String(init.method),
        body: String(init.body),
        headers: init.headers as Record<string, string>
      })
      return new Response(
        JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 200 }, data: { user_id: 'uuid-9' } } }),
        { status: 200 }
      )
    }) as typeof fetch)
    await c.provisionOidcUser({
      providerId: 1, userId: 'uuid-9', displayName: 'Max Muster', email: 'max@stura.de'
    })
    expect(calls[0].method).toBe('POST')
    expect(calls[0].url).toContain('/ocs/v2.php/apps/user_oidc/api/v1/user')
    expect(calls[0].headers['Content-Type']).toBe('application/json')
    const body = JSON.parse(calls[0].body)
    expect(body).toMatchObject({
      providerId: 1, userId: 'uuid-9', displayName: 'Max Muster', email: 'max@stura.de'
    })
  })
})

describe('NextcloudClient.deleteUser (TRD-196 erasure)', () => {
  it('DELETEs the OCS v2 user endpoint and reports true', async () => {
    const calls: Array<{ url: string; method: string }> = []
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: String(init.method) })
      return new Response(JSON.stringify({ ocs: { meta: { statuscode: 200 } } }), { status: 200 })
    }) as typeof fetch)
    await expect(c.deleteUser('0b5f/user 1')).resolves.toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('DELETE')
    expect(calls[0].url).toContain('/ocs/v2.php/cloud/users/0b5f%2Fuser%201')
  })

  it('treats a 404 (account already gone) as success: false, so a re-run is idempotent', async () => {
    const c = clientWithFetch((async () => new Response('{}', { status: 404 })) as typeof fetch)
    await expect(c.deleteUser('gone')).resolves.toBe(false)
  })

  it('propagates any other failure', async () => {
    const c = clientWithFetch((async () => new Response('boom', { status: 500 })) as typeof fetch)
    await expect(c.deleteUser('u')).rejects.toThrow(/500/)
  })

  it('never deletes the admin account or an empty id, and does not call Nextcloud', async () => {
    const fetchSpy = vi.fn()
    const c = clientWithFetch(fetchSpy as unknown as typeof fetch)
    await expect(c.deleteUser('admin')).rejects.toThrow(/admin/)
    await expect(c.deleteUser('  ')).rejects.toThrow(/empty/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('NextcloudClient.listGroupMembers (Karenz p2 t16: retained sink membership sync)', () => {
  it('GETs the OCS group endpoint with an encoded id and returns the member ids', async () => {
    const calls: Array<{ url: string; method: string }> = []
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), method: String(init.method) })
      return new Response(
        JSON.stringify({ ocs: { meta: { status: 'ok', statuscode: 100 }, data: { users: ['u-1', 'u-2'] } } }),
        { status: 200 }
      )
    }) as typeof fetch)
    await expect(c.listGroupMembers('gremion-retained-t 1')).resolves.toEqual(['u-1', 'u-2'])
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('GET')
    expect(calls[0].url).toContain('/ocs/v1.php/cloud/groups/gremion-retained-t%201')
    expect(calls[0].url).toContain('format=json')
  })

  it('an empty group is an empty list', async () => {
    const c = clientWithFetch((async () =>
      new Response(JSON.stringify({ ocs: { meta: { statuscode: 100 }, data: { users: [] } } }), { status: 200 })) as typeof fetch)
    await expect(c.listGroupMembers('g')).resolves.toEqual([])
  })

  it('an OCS error envelope on HTTP 200 (group not found, 101) throws instead of reading as an empty group', async () => {
    const c = clientWithFetch((async () =>
      new Response(JSON.stringify({ ocs: { meta: { status: 'failure', statuscode: 101, message: 'The requested group could not be found' }, data: [] } }), { status: 200 })) as typeof fetch)
    await expect(c.listGroupMembers('g')).rejects.toThrow(/101/)
  })

  it('a body without a users list throws: an unreadable answer must not look like "nobody is in the group"', async () => {
    const c = clientWithFetch((async () => new Response(JSON.stringify({ ocs: { meta: { statuscode: 100 }, data: {} } }), { status: 200 })) as typeof fetch)
    await expect(c.listGroupMembers('g')).rejects.toThrow(/users/)
  })

  it('propagates an HTTP failure', async () => {
    const c = clientWithFetch((async () => new Response('boom', { status: 500 })) as typeof fetch)
    await expect(c.listGroupMembers('g')).rejects.toThrow(/500/)
  })
})

describe('NextcloudClient upload', () => {
  // Node's fetch builds a Request from the init; a ReadableStream body without `duplex: 'half'`
  // makes that constructor throw. The stub does exactly that construction, unmocked.
  const realRequestFetch = (async (url: string, init: RequestInit) => {
    new Request(url, init)
    return new Response(null, { status: 201 })
  }) as unknown as typeof fetch

  it('sends a ReadableStream body: the request init carries duplex half', async () => {
    const c = clientWithFetch(realRequestFetch)
    const body = new ReadableStream<Uint8Array>({
      start(ctl) {
        ctl.enqueue(new Uint8Array([1, 2, 3]))
        ctl.close()
      }
    })
    await expect(c.upload('/remote.php/dav/files/u-1/a.pdf', 'u-1', body, 'application/pdf')).resolves.toBeUndefined()
  })

  it('names the date of the file, only when given one', async () => {
    const sent: Array<string | undefined> = []
    const c = clientWithFetch((async (_url: string, init: RequestInit) => {
      sent.push((init.headers as Record<string, string>)['X-OC-Mtime'])
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch)
    await c.upload('/remote.php/dav/files/u-1/a.txt', 'u-1', 'hello', 'text/plain', { mtime: 1262304000 })
    await c.upload('/remote.php/dav/files/u-1/a.txt', 'u-1', 'hello', 'text/plain')
    expect(sent).toEqual(['1262304000', undefined])
  })

  it('a plain string body does not get a duplex option', async () => {
    const inits: RequestInit[] = []
    const c = clientWithFetch((async (_url: string, init: RequestInit) => {
      inits.push(init)
      return new Response(null, { status: 201 })
    }) as unknown as typeof fetch)
    await c.upload('/remote.php/dav/files/u-1/a.txt', 'u-1', 'hello', 'text/plain')
    expect('duplex' in inits[0]).toBe(false)
  })
})

describe('NextcloudClient propfind names', () => {
  it('names an entry by the DECODED last segment of its href when the server sends no displayname', async () => {
    const xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">' +
  '<d:response><d:href>/remote.php/dav/files/u-1/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
  '<d:response><d:href>/remote.php/dav/files/u-1/Pr%C3%A4sidium%20(abc)/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
  '<d:response><d:href>/remote.php/dav/files/u-1/100%25%20sicher.txt</d:href><d:propstat><d:prop><d:resourcetype/></d:prop></d:propstat></d:response>' +
  '</d:multistatus>'
    const c = clientWithFetch((async () => new Response(xml, { status: 207 })) as unknown as typeof fetch)
    const entries = await c.propfind('/remote.php/dav/files/u-1/', 'u-1')
    expect(entries.map((e) => e.displayName)).toEqual(['Pr\u00e4sidium (abc)', '100% sicher.txt'])
  })
})

describe('NextcloudClient propfind sizes', () => {
  const xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">' +
    '<d:response><d:href>/remote.php/dav/files/u-1/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
    '<d:response><d:href>/remote.php/dav/files/u-1/Ordner/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype><oc:size>20480</oc:size></d:prop></d:propstat></d:response>' +
    '<d:response><d:href>/remote.php/dav/files/u-1/Leer/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
    '<d:response><d:href>/remote.php/dav/files/u-1/a.txt</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>12</d:getcontentlength></d:prop></d:propstat></d:response>' +
    '</d:multistatus>'

  it('asks Nextcloud for the folder size and reports it; a folder with no reported size is null, a file keeps its length', async () => {
    const bodies: string[] = []
    const c = clientWithFetch((async (_url: string, init: RequestInit) => {
      bodies.push(typeof init.body === 'string' ? init.body : '')
      return new Response(xml, { status: 207 })
    }) as unknown as typeof fetch)
    const entries = await c.propfind('/remote.php/dav/files/u-1/', 'u-1')
    expect(bodies[0]).toContain('oc:size')
    const size = (name: string) => entries.find((e) => e.displayName === name)?.contentLength
    expect(size('Ordner')).toBe(20480)
    expect(size('Leer')).toBeNull()
    expect(size('a.txt')).toBe(12)
  })
})

// The reads behind the per-customer storage limit (storage-limit.ts).
describe('NextcloudClient storage figures', () => {
  const json = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch

  it('listGroupFolders reports the size of a folder, and leaves it out when there is no number', async () => {
    const rows = [
      { id: 1, mount_point: 'a', groups: [], size: 12 },
      { id: 2, mount_point: 'b', groups: [], size: '34' },
      { id: 3, mount_point: 'c', groups: [], size: -1 },
      { id: 4, mount_point: 'd', groups: [] },
      { id: 5, mount_point: 'e', groups: [], size: 'much' },
      { id: 6, mount_point: 'f', groups: [], size: null },
    ]
    const folders = await clientWithFetch(json({ ocs: { data: rows } })).listGroupFolders()
    expect(folders.map((f) => f.size)).toEqual([12, 34, -1, undefined, undefined, undefined])
  })

  it('userUsage asks for all accounts at once and answers the bytes of each, null where none is reported', async () => {
    const calls: Array<{ url: string; signal: unknown }> = []
    const users = {
      a: { id: 'a', quota: { used: 5 }, email: 'a@example.org' },
      b: { id: 'b' },
      c: { id: 'c', quota: [] },
      d: { id: 'd', quota: { used: -3 } },
      e: { id: 'e', quota: { used: 'x' } },
    }
    const c = clientWithFetch((async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), signal: init.signal })
      return new Response(JSON.stringify({ ocs: { meta: { statuscode: 100 }, data: { users } } }), { status: 200 })
    }) as typeof fetch)
    const abort = new AbortController()
    const usage = await c.userUsage({ signal: abort.signal })
    expect([...usage]).toEqual([['a', 5], ['b', null], ['c', null], ['d', 0], ['e', null]])
    expect(calls).toEqual([{ url: 'http://nc/ocs/v1.php/cloud/users/details?format=json', signal: abort.signal }])
  })

  it('userUsage throws on a refused or unreadable answer instead of reporting nobody', async () => {
    const reply = (body: unknown) => clientWithFetch(json(body)).userUsage()
    await expect(reply({ ocs: { meta: { statuscode: 997 }, data: { users: {} } } })).rejects.toThrow('997')
    await expect(reply({ ocs: { meta: { statuscode: 100 }, data: null } })).rejects.toThrow('no users')
    await expect(reply({ ocs: { meta: { statuscode: 100 }, data: {} } })).rejects.toThrow('no users')
    await expect(reply({})).rejects.toThrow('no users')
  })

  const entry = (props: string) =>
    `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns"><d:response><d:href>/x</d:href><d:propstat><d:prop>${props}</d:prop></d:propstat></d:response></d:multistatus>`
  const sized = (props: string, calls: Array<{ method: string; depth: string; auth: string }> = []) => {
    vi.stubGlobal('fetch', (async (_url: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>
      calls.push({ method: String(init.method), depth: h.Depth, auth: h.Authorization })
      return new Response(entry(props), { status: 207 })
    }) as typeof fetch)
    return new NextcloudClient('http://nc', 'admin', 'pw', '', '', 'tok').sizeOf('/remote.php/dav/files/u/x', 'u')
  }

  it('sizeOf reads the size of the entry itself, of a file and of a folder, with the caller bearer', async () => {
    const calls: Array<{ method: string; depth: string; auth: string }> = []
    expect(await sized('<d:getcontentlength>7</d:getcontentlength><oc:size>7</oc:size>', calls)).toBe(7)
    expect(await sized('<d:getcontentlength/><oc:size>4096</oc:size>', calls)).toBe(4096)
    expect(await sized('<d:getcontentlength>9</d:getcontentlength>', calls)).toBe(9)
    expect(calls[0]).toEqual({ method: 'PROPFIND', depth: '0', auth: 'Bearer tok' })
  })

  it('sizeOf counts a folder that is not scanned yet as 0 and throws only when no size is reported at all', async () => {
    expect(await sized('<oc:size>-1</oc:size>')).toBe(0)
    await expect(sized('<d:getcontentlength/>')).rejects.toThrow('no size')
  })
})

describe('NextcloudClient time limits', () => {
  /** A client whose calls record the signal they were sent with; `limits` holds the time limits that were made. */
  function recording(answer: (signal: AbortSignal | undefined) => Promise<Response> = async () => new Response(DONE, { status: 200 })) {
    const signals: Array<AbortSignal | undefined> = []
    const limits: Array<{ ms: number; abort: AbortController }> = []
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      const abort = new AbortController()
      limits.push({ ms, abort })
      return abort.signal
    })
    const client = clientWithFetch((async (_url: string, init: RequestInit) => {
      signals.push(init.signal ?? undefined)
      return answer(init.signal ?? undefined)
    }) as typeof fetch)
    return { client, signals, limits }
  }

  it('a request to the administration interfaces ends after a minute without an answer', async () => {
    const r = recording((signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('timed out')))))
    const pending = r.client.listGroupMembers('ou-1')
    expect(r.limits.map((l) => l.ms)).toEqual([60_000])
    r.limits[0]!.abort.abort()
    await expect(pending).rejects.toThrow('timed out')
    vi.restoreAllMocks()
  })

  it('a change of membership and a group folder request have the limit too', async () => {
    const r = recording()
    await r.client.addUserToGroup('user-1', 'ou-1')
    await r.client.removeUserFromGroup('user-1', 'ou-1')
    await r.client.renameGroupFolder(7, 'Finance')
    expect(r.limits.map((l) => l.ms)).toEqual([60_000, 60_000, 60_000])
    expect(r.signals).toEqual(r.limits.map((l) => l.abort.signal))
    vi.restoreAllMocks()
  })

  // Nextcloud deletes the files before it answers
  it('removing a group folder or an account is given longer', async () => {
    const r = recording()
    await r.client.deleteGroupFolder(7)
    await r.client.deleteUser('user-1')
    expect(r.limits.map((l) => l.ms)).toEqual([300_000, 300_000])
    expect(r.signals).toEqual(r.limits.map((l) => l.abort.signal))
    vi.restoreAllMocks()
  })

  // a limit on the request would also cut off the bytes that are still on their way
  it('a download of a file has none', async () => {
    const r = recording()
    await r.client.download('/remote.php/dav/files/user-1/a.pdf', 'user-1')
    expect(r.signals).toEqual([undefined])
    expect(r.limits).toEqual([])
    vi.restoreAllMocks()
  })
})

// Nextcloud names the result of an OCS call in the answer. Its v1 endpoints and the group folder routes answer HTTP 200
// for a refusal too.
describe('NextcloudClient administration changes read the result code of the answer', () => {
  const answering = (body: string) => {
    const calls: string[] = []
    const client = clientWithFetch((async (url: string) => {
      calls.push(String(url))
      return new Response(body, { status: 200 })
    }) as typeof fetch)
    return { client, calls }
  }
  const coded = (statuscode: number) =>
    JSON.stringify({ ocs: { meta: { status: statuscode === 100 ? 'ok' : 'failure', statuscode, message: 'group not found' }, data: [] } })

  const changes: Array<[string, (c: NextcloudClient) => Promise<unknown>]> = [
    ['createGroup', (c) => c.createGroup('ou-1')],
    ['deleteGroup', (c) => c.deleteGroup('ou-1')],
    ['addUserToGroup', (c) => c.addUserToGroup('account-7', 'ou-1')],
    ['removeUserFromGroup', (c) => c.removeUserFromGroup('account-7', 'ou-1')],
    ['createGroupFolder', (c) => c.createGroupFolder('Finance')],
    ['assignGroupFolderPermissions', (c) => c.assignGroupFolderPermissions(7, 'ou-1')],
    ['setGroupFolderPermissions', (c) => c.setGroupFolderPermissions(7, 'ou-1')],
    ['renameGroupFolder', (c) => c.renameGroupFolder(7, 'Finance')],
    ['deleteGroupFolder', (c) => c.deleteGroupFolder(7)],
    ['provisionOidcUser', (c) => c.provisionOidcUser({ providerId: 1, userId: 'account-7' })],
    ['deleteUser', (c) => c.deleteUser('account-7')]
  ]

  it.each(changes)('%s throws for a failure code on HTTP 200, naming the code and neither the account nor the text of the server', async (_name, change) => {
    const { client, calls } = answering(coded(105))
    const failure = await change(client).then(() => null, (e: unknown) => e as Error)
    expect(failure?.message).toMatch(/OCS status 105$/)
    expect(failure?.message).not.toContain('account-7')
    expect(failure?.message).not.toContain('group not found')
    // the removal outbox and a teardown pass an error over that says what was to be removed is not there
    expect(isNotFound(failure)).toBe(false)
    // one request: nothing is done on top of a refusal
    expect(calls).toHaveLength(1)
  })

  it.each(changes)('%s does not take an answer without a result code for done', async (_name, change) => {
    for (const body of ['', '<ocs></ocs>', '<!DOCTYPE html><title>Login</title>', '{}']) {
      await expect(change(answering(body).client), body).rejects.toThrow('the answer has no result code')
    }
  })

  it.each(changes)('%s asks for a JSON answer and takes 100 and 200 as success', async (_name, change) => {
    for (const statuscode of [100, 200]) {
      const { client, calls } = answering(coded(statuscode))
      await change(client)
      expect(calls.length).toBeGreaterThan(0)
      for (const url of calls) expect(url).toContain('?format=json')
    }
  })

  const alreadySo: Array<[string, number, (c: NextcloudClient) => Promise<unknown>]> = [
    ['createGroup of a group that exists', 102, (c) => c.createGroup('ou-1')],
    ['deleteGroup of a group that is gone', 101, (c) => c.deleteGroup('ou-1')],
    ['removeUserFromGroup of an account that is gone', 103, (c) => c.removeUserFromGroup('account-7', 'ou-1')],
    ['deleteGroupFolder of a folder that is gone', 404, (c) => c.deleteGroupFolder(7)]
  ]
  // The group folder app answers a folder it does not know with HTTP 404 and no result code. So does a server whose
  // folder app is switched off, or a wrong address: only the list of folders tells them apart.
  describe('deleteGroupFolder answered with HTTP 404', () => {
    const page = () => new Response('<!DOCTYPE html><title>Not found</title>', { status: 404, headers: { 'content-type': 'text/html' } })
    const client = (deletion: () => Response, list: () => Response) =>
      clientWithFetch((async (_url: string, init: RequestInit) => (init.method === 'DELETE' ? deletion() : list())) as typeof fetch)
    const unknown = () => new Response('{"message":"Groupfolder not found"}', { status: 404 })
    const folders = (...ids: number[]) => () =>
      new Response(JSON.stringify({ ocs: { meta: { statuscode: 100 }, data: ids.map((id) => ({ id, mount_point: `F${id}`, groups: {} })) } }))

    it('is a success when the server lists its folders and this one is not among them', async () => {
      await expect(client(unknown, folders(3, 8)).deleteGroupFolder(7)).resolves.toBeUndefined()
    })
    it('is a failure when the folder is still listed', async () => {
      await expect(client(unknown, folders(3, 7)).deleteGroupFolder(7)).rejects.toThrow(/404/)
    })
    it('is a failure when the folders cannot be listed: the folder app is switched off, or the address is wrong', async () => {
      await expect(client(page, page).deleteGroupFolder(7)).rejects.toThrow(/404/)
    })
    it('is a failure with any other status, without asking for the list', async () => {
      const list = vi.fn(folders(3))
      await expect(client(() => new Response('{}', { status: 403 }), list).deleteGroupFolder(7)).rejects.toThrow(/403/)
      expect(list).not.toHaveBeenCalled()
    })
  })

  it.each(alreadySo)('%s is a success (code %i)', async (_name, statuscode, change) => {
    await expect(change(answering(coded(statuscode)).client)).resolves.toBeUndefined()
  })

  // the group, not the person, is what is missing there: the recorded group is wrong, and that is to be seen
  it('a removal from a group Nextcloud does not know is not done', async () => {
    await expect(answering(coded(102)).client.removeUserFromGroup('account-7', 'ou-1')).rejects.toThrow('OCS status 102')
  })
})
