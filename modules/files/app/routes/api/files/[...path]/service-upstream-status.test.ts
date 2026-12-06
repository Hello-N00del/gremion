// FILES_BACKEND=service: the kernel talks to the files leaf, which relays a Nextcloud refusal as its own 502.
// The route has to tell a 404 ("not there") and a 412 ("that name is taken") from an outage by the status the
// leaf relays in a FIELD of that 502 body (upstreamStatus). It used to read it out of the error text, which the
// client keeps to 200 characters: with a long path the status was cut off and a taken name became a 502.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ backend: undefined as unknown, fetchImpl: undefined as unknown }))
vi.mock('$lib/server/files/backend/resolve', () => ({ resolveFilesBackendOr503: () => h.backend }))

import { GET, PATCH } from './+server'
import { ServiceFilesClient } from '$lib/server/files/backend/service-client'
import { upstreamStatus } from '$lib/server/files/upstream-failure'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

const UID = '3f0c9c1e-6a53-4f6e-9a3b-2f4a1c7d8e90'
// a path of well over 200 characters, as a deep folder tree has
const DEEP = Array.from({ length: 14 }, (_, i) => `Unterordner-mit-langem-Namen-${i}`).join('/')
const DAV = `/remote.php/dav/files/${UID}/${DEEP}`

/** The 502 the leaf answers with for a refused Nextcloud call: the error text names the method and the whole DAV path. */
function leaf502(upstream: number | undefined) {
  const body = {
    success: false,
    error: `Nextcloud MOVE ${DAV} → ${upstream ?? 500}: `,
    ...(upstream === undefined ? {} : { upstreamStatus: upstream }),
  }
  return new Response(JSON.stringify(body), { status: 502, headers: { 'content-type': 'application/json' } })
}

function event(path: string, init: { method?: string; body?: unknown } = {}) {
  return {
    params: { path },
    locals: {
      user: { id: UID, email: '', name: 'A', roles: ['member'], groups: [], loa: 0, authTime: 0 },
      accessToken: 'tok',
      accessTokenExpires: null,
    },
    url: new URL(`http://localhost/api/files/${path}`),
    request: new Request(`http://localhost/api/files/${path}`, {
      method: init.method ?? 'GET',
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }),
  } as never
}

const tenant = { id: '11111111-1111-1111-1111-111111111111', slug: 'alpha' } as unknown as TenantContext
async function outcome(run: () => Promise<Response> | Response): Promise<{ status: number; text: string }> {
  try {
    const res = await runWithTenant(tenant, run)
    return { status: res.status, text: await res.text() }
  } catch (e) {
    const err = e as { status?: number; body?: unknown }
    return { status: err.status ?? 500, text: JSON.stringify(err.body ?? {}) }
  }
}

/** The error a backend call throws, run inside the tenant scope the client reads its headers from. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  return runWithTenant(tenant, () => run().then(() => undefined, (e: unknown) => e))
}

function useLeaf(answer: () => Response) {
  const fetchImpl = vi.fn(async () => answer())
  h.backend = new ServiceFilesClient({ webdavBearer: 'tok', fetchImpl: fetchImpl as unknown as typeof fetch })
}

beforeEach(() => {
  process.env.FILES_SERVICE_URL = 'http://files-service:8080'
  process.env.INTERNAL_FILES_SECRET = 'leaf-secret'
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  delete process.env.FILES_SERVICE_URL
  delete process.env.INTERNAL_FILES_SECRET
  vi.restoreAllMocks()
})

describe('the status of a failed call on the service backend is read from the field the leaf relays', () => {
  it('upstreamStatus reads it off the error, however long the path in the text is', async () => {
    useLeaf(() => leaf502(412))
    const err = await failure(() => (h.backend as ServiceFilesClient).move(DAV, DAV + '2', UID))
    expect(err).toBeInstanceOf(Error)
    // the text is cut to 200 characters: the status is no longer in it
    expect(/→ (\d{3}):/.exec((err as Error).message)).toBeNull()
    expect(upstreamStatus(err)).toBe(412)
  })

  it('a leaf that is down (no status relayed) is no answer of Nextcloud', async () => {
    useLeaf(() => new Response('bad gateway', { status: 502 }))
    const err = await failure(() => (h.backend as ServiceFilesClient).move(DAV, DAV + '2', UID))
    expect(upstreamStatus(err)).toBeNull()
  })

  it('the 502 of the leaf itself is never taken for the status Nextcloud answered with', async () => {
    useLeaf(() => leaf502(undefined))
    const err = await failure(() => (h.backend as ServiceFilesClient).propfind(DAV, UID))
    expect(upstreamStatus(err)).not.toBe(502)
  })

  it('a rename onto a taken name (412 upstream) is the 409 "name taken", with a path over 200 characters', async () => {
    useLeaf(() => leaf502(412))
    const { status, text } = await outcome(
      () => PATCH(event(`${DEEP}/alt.txt`, { method: 'PATCH', body: { action: 'rename', destination: `${DEEP}/neu.txt` } })) as Promise<Response>,
    )
    expect(status).toBe(409)
    expect(text).toContain('schon einen Ordner oder eine Datei')
  })

  it('a folder that is not there (404 upstream) is a 404, with a path over 200 characters', async () => {
    useLeaf(() => leaf502(404))
    const { status, text } = await outcome(() => GET(event(DEEP)) as Promise<Response>)
    expect(status).toBe(404)
    expect(text).not.toContain('remote.php')
    expect(text).not.toContain(UID)
  })

  it('an outage (500 upstream) stays a 502', async () => {
    useLeaf(() => leaf502(500))
    const { status } = await outcome(() => GET(event(DEEP)) as Promise<Response>)
    expect(status).toBe(502)
  })
})
