import { describe, it, expect, vi, beforeEach } from 'vitest'

// TASK-044-b: publish with an ODT draft must read that ODT; it never falls back to the in-app text. When level 1
// (the platform enablement) cannot be read, the route cannot tell whether the files module is served, so it
// refuses with 503 and writes nothing: no stored text, no status change, no move in the shared Nextcloud. A
// protocol WITHOUT a draft document does not need the files module and publishes its in-app text as before.
const privateEnv = vi.hoisted(() => ({}) as Record<string, string | undefined>)
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }))
vi.mock('$lib/server/tenant/context', () => ({ getTenant: () => ({ id: 'cust-1' }) }))
vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))

const h = vi.hoisted(() => ({
  getProtocol: vi.fn(), setStatus: vi.fn(), updateProtocol: vi.fn(),
  listResolutions: vi.fn(), assignGlobalNrs: vi.fn(), recordAdoptions: vi.fn(),
  quorum: vi.fn(), downloadDraft: vi.fn(), publishFile: vi.fn(), uploadPdf: vi.fn(),
  convert: vi.fn(), convertPdf: vi.fn(), begin: vi.fn(),
}))
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: h.getProtocol, setProtocolStatus: h.setStatus, updateProtocol: h.updateProtocol,
  listResolutions: h.listResolutions, assignGlobalNrs: h.assignGlobalNrs,
  recordResolutionAdoptions: h.recordAdoptions,
}))
vi.mock('$lib/server/documents/collabora-convert', () => ({ convertOdtToHtml: h.convert, convertOdtToPdf: h.convertPdf }))
vi.mock('$lib/server/protocols/protocol-internal-db', () => ({ internalPartDigest: async () => null }))
vi.mock('$lib/server/db', () => ({
  getDb: () => ({ begin: async (cb: (tx: unknown) => unknown) => { h.begin(); return cb({ __tx: true }) } }),
}))
vi.mock('$lib/server/governance/quorum', () => ({ getQuorumContext: h.quorum }))
vi.mock('$lib/auth', () => ({ hasRole: () => true, Role: { CouncilAdmin: 'council-admin' } }))

// Publish takes the hash of the preview the approver saw (held by publish.preview.test.ts): here every
// request carries the matching one.
vi.mock('$lib/server/protocols/public-rendition', async (orig) => ({
  ...(await orig<typeof import('$lib/server/protocols/public-rendition')>()),
  previewHash: () => 'seen',
  readPublicBody: async () => ({ name: 'Finanzausschuss', isPublic: true }),
}))

import { odtOf } from '../../../../../../tests/helpers/odt'
import { POST } from './+server'
import { registerProtocolDocumentPort, _resetRuntimeRegistryForTests } from '$lib/server/modules/runtime-registry'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'
import { _setLevel1ReaderForTests } from '$lib/server/module-level1'

const withOdt = {
  id: 'p1', committee_id: 'c1', title: 'VV', meeting_date: '2026-04-16', status: 'submitted',
  nextcloud_draft_path: '/protocols/drafts/p1.odt', body_html: '<p>old in-app text</p>', approval_poll_id: null,
}
const inAppOnly = { ...withOdt, nextcloud_draft_path: null }
const ev = () => ({
  locals: { user: { id: 'u1', roles: ['council-admin'] } },
  params: { id: '123e4567-e89b-12d3-a456-426614174001' },
  request: { json: async () => ({ previewHash: 'seen' }) },
}) as unknown as Parameters<typeof POST>[0]

function registerPort() {
  const port: ProtocolDocumentPort = {
    createDraftFile: vi.fn(), getDraftWopiToken: vi.fn(), deleteDraftFile: vi.fn(),
    publishFile: h.publishFile, downloadDraft: h.downloadDraft, uploadPublishedPdf: h.uploadPdf, downloadPublishedPdf: vi.fn(),
  }
  registerProtocolDocumentPort(port)
}

function enforce(read: () => Promise<ReadonlySet<string>>) {
  privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL = 'postgresql://reader@db.example.org:5432/platform'
  _setLevel1ReaderForTests(read)
}

async function statusOf(call: () => Promise<Response>): Promise<number> {
  try {
    return (await call()).status
  } catch (e) {
    return (e as { status: number }).status
  }
}

beforeEach(() => {
  _resetRuntimeRegistryForTests()
  delete privateEnv.PLATFORM_ENABLEMENT_DATABASE_URL
  _setLevel1ReaderForTests(null)
  Object.values(h).forEach((m) => m.mockReset())
  h.getProtocol.mockResolvedValue(withOdt)
  h.listResolutions.mockResolvedValue([])
  h.assignGlobalNrs.mockResolvedValue([])
  h.recordAdoptions.mockResolvedValue(0)
  h.quorum.mockResolvedValue({ eligibleVotingCount: 3, presentVotingCount: 2, quorate: true })
  h.updateProtocol.mockResolvedValue({ ...withOdt, status: 'published' })
  h.setStatus.mockResolvedValue({ ...withOdt, status: 'published' })
  h.downloadDraft.mockResolvedValue(odtOf('LAMPEA'))
  h.convert.mockResolvedValue('<p>text of the ODT</p>')
  h.convertPdf.mockResolvedValue(Buffer.from('pdf'))
  h.publishFile.mockResolvedValue('/protocols/published/p1')
  h.uploadPdf.mockResolvedValue('/protocols/published/p1/protocol.pdf')
  registerPort()
})

describe('POST publish with level 1 unreadable', () => {
  it('a protocol with an ODT draft answers 503 and writes nothing (no in-app text is stored as the published text)', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    expect(await statusOf(() => POST(ev()))).toBe(503)
    expect(h.begin).not.toHaveBeenCalled()
    expect(h.updateProtocol).not.toHaveBeenCalled()
    expect(h.setStatus).not.toHaveBeenCalled()
    expect(h.downloadDraft).not.toHaveBeenCalled()
    expect(h.publishFile).not.toHaveBeenCalled()
  })

  it('a protocol without an ODT draft publishes its in-app text: it never needed the files module', async () => {
    enforce(async () => {
      throw new Error('down')
    })
    h.getProtocol.mockResolvedValue(inAppOnly)
    expect((await POST(ev())).status).toBe(200)
    expect(h.updateProtocol).toHaveBeenCalledTimes(1)
    expect(h.downloadDraft).not.toHaveBeenCalled()
  })

  it('level 1 readable and on: the ODT is read and published, as before', async () => {
    enforce(async () => new Set(['files']))
    expect((await POST(ev())).status).toBe(200)
    expect(h.downloadDraft).toHaveBeenCalledTimes(1)
    expect((h.updateProtocol.mock.calls[0][1] as { bodyHtml: string }).bodyHtml).toContain('text of the ODT')
  })
})
