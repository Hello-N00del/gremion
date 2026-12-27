import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Mock } from 'vitest'

// A document that cannot be looked through is neither previewed nor published, and nothing of it is
// sent to the converter. The converters here are the real ones, and the requests they make are counted.

vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))
vi.mock('$env/dynamic/private', () => ({ env: { COLLABORA_URL: 'http://collabora:9980' } }))

const h = vi.hoisted(() => ({
  updateProtocol: vi.fn(), setStatus: vi.fn(), begin: vi.fn(),
  port: { downloadDraft: vi.fn(), publishFile: vi.fn(), uploadPublishedPdf: vi.fn(), restoreDraftFile: vi.fn() },
}))
const ID = '123e4567-e89b-12d3-a456-426614174001'
const submitted = {
  id: ID, committee_id: 'c1', title: 'Sitzung im April', meeting_date: '2026-04-16', status: 'submitted',
  nextcloud_draft_path: '/protocols/drafts/p1.odt', body_html: null, created_by: 'author', submitted_by: 'submitter',
}
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: async () => submitted, listResolutions: async () => [], updateProtocol: h.updateProtocol,
  setProtocolStatus: h.setStatus, assignGlobalNrs: vi.fn(), recordResolutionAdoptions: vi.fn(),
  isVotingMemberOfBody: async () => false,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({
  getOrgUnit: async () => ({ id: 'c1', name: 'Finanzausschuss', visibility: 'all_members' }),
}))
vi.mock('$lib/server/governance/quorum', () => ({ getQuorumContext: vi.fn() }))
vi.mock('$lib/server/protocols/protocol-internal-db', () => ({ internalPartDigest: async () => null, readInternalPart: async () => null }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({ begin: h.begin }) }))
vi.mock('$lib/auth', () => ({ hasRole: () => true, Role: { CouncilAdmin: 'council-admin' } }))

import { ODT_MIME, contentXml, manifestXml, odt, odtOf, p, zip } from '../../../../../../tests/helpers/odt'
import { POST } from './+server'
import { GET as PREVIEW } from '../public-preview/+server'
import { GET as PREVIEW_PDF } from '../public-preview/pdf/+server'
import { registerProtocolDocumentPort, _resetRuntimeRegistryForTests } from '$lib/server/modules/runtime-registry'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'

const locals = { user: { id: 'second', roles: ['council-admin'] } }
const get = () => ({ locals, params: { id: ID } }) as never
const post = () => ({ locals, params: { id: ID }, request: { json: async () => ({ previewHash: 'x' }) } }) as never
const ROUTES: Array<[string, () => Response | Promise<Response>]> = [
  ['the preview', () => PREVIEW(get())],
  ['the preview of the PDF', () => PREVIEW_PDF(get())],
  ['publishing', () => POST(post())],
]

const word = zip([['[Content_Types].xml', '<Types/>'], ['word/document.xml', '<w/>']])
const locked = zip([
  ['mimetype', ODT_MIME],
  { name: 'content.xml', data: contentXml(p('LAMPEA')), flags: 1 },
  ['META-INF/manifest.xml', manifestXml([['content.xml', 'text/xml']])],
])
const embedded = odt({ body: p('LAMPEA<draw:frame><draw:object xlink:href="./Object 1"/></draw:frame>') })

let fetched: Mock
beforeEach(() => {
  _resetRuntimeRegistryForTests()
  for (const f of [h.updateProtocol, h.setStatus, h.begin, ...Object.values(h.port)]) f.mockReset()
  fetched = vi.fn().mockImplementation(async () => new Response('<p>LAMPEA</p>'))
  vi.stubGlobal('fetch', fetched)
  registerProtocolDocumentPort(h.port as unknown as ProtocolDocumentPort)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each(ROUTES)('%s of a document that is refused', (_route, call) => {
  it.each<[string, Buffer, string]>([
    ['nothing in it yet', Buffer.alloc(0), 'leer oder noch nicht gespeichert'],
    ['a Word file', word, 'keine ODT-Datei'],
    ['a password', locked, 'mit einem Passwort geschützt'],
    ['an embedded object', embedded, 'eingebettetes Objekt'],
    ['more bytes than are read', Buffer.alloc(30 * 1024 * 1024 + 1), 'zu groß'],
    ['XML that cannot be read', zip([['mimetype', ODT_MIME], ['content.xml', '<a>']]), 'lässt sich nicht prüfen'],
  ])('answers 422 for a draft with %s and sends nothing', async (_what, draft, text) => {
    h.port.downloadDraft.mockResolvedValue(draft)

    await expect(async () => call()).rejects.toMatchObject({
      status: 422,
      body: { code: 'document_refused', message: expect.stringContaining(text) },
    })
    expect(fetched).not.toHaveBeenCalled()
    for (const op of ['publishFile', 'uploadPublishedPdf', 'restoreDraftFile'] as const) expect(h.port[op]).not.toHaveBeenCalled()
    expect(h.begin).not.toHaveBeenCalled()
    expect(h.updateProtocol).not.toHaveBeenCalled()
    expect(h.setStatus).not.toHaveBeenCalled()
  })
})

// the count above can only mean something if a document that is accepted is counted
it('sends the copy of a readable document to the converter', async () => {
  h.port.downloadDraft.mockResolvedValue(odtOf('LAMPEA'))
  expect((await PREVIEW(get())).status).toBe(200)
  expect(fetched).toHaveBeenCalledTimes(1)
})
