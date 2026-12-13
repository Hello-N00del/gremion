import { describe, it, expect, vi, beforeEach } from 'vitest'

// The protocol routes read the CURRENT tenant's files switch (protocols/document-port.ts): this tenant has it on.
vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))

// boundary rule A3a-2: this route no longer imports protocols/protocol-wopi (which
// pulled in the files module internals). downloadPublishedPdf comes from the
// ProtocolDocumentPort registered in runtime-registry; the test registers a fake
// port and exercises the degradation path when no port is registered.

// Level 1 (the platform enablement) is enforced only when this URL is set; the cases below that need it set it.
const privateEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>)
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))
vi.mock('$lib/server/tenant/context', async (orig) => ({
  ...(await orig<typeof import('$lib/server/tenant/context')>()),
  getTenant: () => ({ id: 'cust-1' }),
}))

const { mockGetPath } = vi.hoisted(() => ({ mockGetPath: vi.fn() }))
const { mockDownload } = vi.hoisted(() => ({ mockDownload: vi.fn() }))

vi.mock('$lib/server/protocols/protocol-db', () => ({
  getPublishedProtocolPdfPath: mockGetPath,
}))

import { GET } from './+server'
import { _setLevel1ReaderForTests } from '$lib/server/module-level1'
import {
  registerProtocolDocumentPort,
  _resetRuntimeRegistryForTests,
} from '$lib/server/modules/runtime-registry'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'

function registerFakePort() {
  registerProtocolDocumentPort({
    downloadPublishedPdf: mockDownload,
    createDraftFile: vi.fn(),
    getDraftWopiToken: vi.fn(),
    downloadDraft: vi.fn(),
    publishFile: vi.fn(),
    uploadPublishedPdf: vi.fn(),
    deleteDraftFile: vi.fn(),
  } as unknown as ProtocolDocumentPort)
}

const VALID_ID = '11111111-1111-4111-8111-111111111111'
const PDF_PATH = `/protocols/published/${VALID_ID}/protocol.pdf`

function call(id: string): Promise<Response> {
  // @ts-expect-error partial event — the route only reads params.id
  return Promise.resolve(GET({ params: { id } }))
}
async function statusOf(p: Promise<unknown>): Promise<number> {
  try {
    await p
    return 200
  } catch (e: unknown) {
    return (e as { status?: number })?.status ?? 0
  }
}

describe('GET /api/public/protocols/[id]/pdf (#241, gremion-ui)', () => {
  beforeEach(() => {
    delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
    _setLevel1ReaderForTests(null)
    _resetRuntimeRegistryForTests()
    registerFakePort()
    mockGetPath.mockReset()
    mockDownload.mockReset()
  })

  it('404s on a non-UUID id without touching the DB', async () => {
    expect(await statusOf(call('not-a-uuid'))).toBe(404)
    expect(mockGetPath).not.toHaveBeenCalled()
  })

  it('404s when no published+public PDF exists', async () => {
    mockGetPath.mockResolvedValue(null)
    expect(await statusOf(call(VALID_ID))).toBe(404)
    expect(mockDownload).not.toHaveBeenCalled()
  })

  it('streams the PDF (application/pdf, short cache) on the happy path', async () => {
    mockGetPath.mockResolvedValue(PDF_PATH)
    mockDownload.mockResolvedValue(new Response('pdf-bytes', { status: 200 }))
    const res = (await call(VALID_ID)) as Response
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('cache-control')).toContain('max-age=300')
    expect(res.headers.get('cache-control')).not.toContain('86400')
    expect(mockDownload).toHaveBeenCalledWith(PDF_PATH)
  })

  it('502s when the upstream Nextcloud download is not ok', async () => {
    mockGetPath.mockResolvedValue(PDF_PATH)
    mockDownload.mockResolvedValue(new Response('nope', { status: 404 }))
    expect(await statusOf(call(VALID_ID))).toBe(502)
  })

  // boundary rule A3a-2 degradation: no ProtocolDocumentPort registered -> clean 404 (F1).
  it('returns 404 when no ProtocolDocumentPort is registered', async () => {
    _resetRuntimeRegistryForTests()
    mockGetPath.mockResolvedValue(PDF_PATH)
    expect(await statusOf(call(VALID_ID))).toBe(404)
  })

  // The PDF exists, only the module state is unknown: a 404 would tell a visitor or a crawler that it is gone.
  it('level 1 unreadable: 503 with Retry-After and no-store, nothing is downloaded', async () => {
    privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
    _setLevel1ReaderForTests(async () => {
      throw new Error('down')
    })
    mockGetPath.mockResolvedValue(PDF_PATH)
    const res = await call(VALID_ID)
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('30')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(mockDownload).not.toHaveBeenCalled()
  })

  it('level 1 off for files: 404, as without the files module', async () => {
    privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
    _setLevel1ReaderForTests(async () => new Set(['calendar']))
    mockGetPath.mockResolvedValue(PDF_PATH)
    expect(await statusOf(call(VALID_ID))).toBe(404)
    expect(mockDownload).not.toHaveBeenCalled()
  })
})

// The bodies of the error answers are API text a visitor or a crawler can read: German, like the rest of the
// application, and the same words as the public portal's own route (statuses unchanged).
async function messageOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return ''
  } catch (e: unknown) {
    return (e as { body?: { message?: string } })?.body?.message ?? ''
  }
}

describe('GET /api/public/protocols/[id]/pdf: answers in German', () => {
  beforeEach(() => {
    delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
    _setLevel1ReaderForTests(null)
    _resetRuntimeRegistryForTests()
    registerFakePort()
    mockGetPath.mockReset()
    mockDownload.mockReset()
  })

  it('names a malformed id and a missing PDF in German', async () => {
    expect(await messageOf(call('not-a-uuid'))).toBe('Protokoll nicht gefunden')
    mockGetPath.mockResolvedValue(null)
    expect(await messageOf(call(VALID_ID))).toBe('PDF nicht verfügbar')
  })

  it('says the same when the files module is off', async () => {
    privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
    _setLevel1ReaderForTests(async () => new Set(['calendar']))
    mockGetPath.mockResolvedValue(PDF_PATH)
    expect(await messageOf(call(VALID_ID))).toBe('PDF nicht verfügbar')
  })

  it('names a failing storage download in German', async () => {
    mockGetPath.mockResolvedValue(PDF_PATH)
    mockDownload.mockResolvedValue(new Response('nope', { status: 404 }))
    expect(await messageOf(call(VALID_ID))).toBe('PDF im Speicher nicht abrufbar')
  })
})
