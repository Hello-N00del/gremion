// @vitest-environment node
// A listing says when nothing can be created in the folder, so that the page offers no upload there. Real route and
// real in-process client against a stand-in for Nextcloud on loopback, which reports oc:permissions for a folder.
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ url: '' }))

vi.mock('$lib/server/env/service-env', () => ({
  serviceEnv: (name: string) =>
    ({ NEXTCLOUD_URL: h.url, NEXTCLOUD_ADMIN_USER: 'admin', NEXTCLOUD_ADMIN_PASSWORD: 'pw' })[name],
}))
vi.mock('$lib/server/files/unit-folders', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/files/unit-folders')>()),
  resolveAddress: async (p: string) => ({ path: p, unit: null }),
}))

import { GET } from './+server'

/** What the folder's own entry reports; null = the property is not reported. 'fails' answers 500. */
let permissions: string | null | 'fails' = null

const server = createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    const asked = req.headers.depth === '0'
    if (asked && permissions === 'fails') return void res.writeHead(500).end()
    const own = permissions === null || permissions === 'fails' ? '<oc:permissions/>' : `<oc:permissions>${permissions}</oc:permissions>`
    const prop = asked ? own : '<d:resourcetype><d:collection/></d:resourcetype>'
    res.writeHead(207, { 'content-type': 'application/xml' }).end(
      `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns">` +
        `<d:response><d:href>${req.url}/</d:href><d:propstat><d:prop>${prop}</d:prop></d:propstat></d:response></d:multistatus>`,
    )
  })
})

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
  h.url = `http://localhost:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.close()
})
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

async function listing() {
  const url = new URL('http://localhost/api/files/Archiv?list=1')
  const locals = { user: { id: 'kc-sub-alice', roles: ['member'] }, accessToken: 'tok' }
  const res = (await GET({ params: { path: 'Archiv' }, locals, url, request: new Request(url) } as never)) as Response
  return res.json()
}

describe('the listing of a folder', () => {
  it('says that nothing can be created in a folder that may only be read', async () => {
    permissions = 'SRGDNVW'
    expect(await listing()).toEqual({ success: true, files: [], can_create: false })
  })

  it.each([
    ['one the person may write in', 'RGDNVCK' as const],
    ['one Nextcloud reports no permissions for', null],
    ['one whose permissions cannot be read', 'fails' as const],
  ])('says nothing of it for %s', async (_name, value) => {
    permissions = value
    expect(await listing()).toEqual({ success: true, files: [] })
  })
})
