import { describe, it, expect, vi, beforeEach } from 'vitest'

// Publishing takes the hash of the preview the approver saw and is refused with 409 when there is none
// or when anything in it changed since. These tests run the preview and the publish together.

vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))

const h = vi.hoisted(() => ({
  getProtocol: vi.fn(), listResolutions: vi.fn(), updateProtocol: vi.fn(), setStatus: vi.fn(),
  assignGlobalNrs: vi.fn(), recordAdoptions: vi.fn(), getOrgUnit: vi.fn(), quorum: vi.fn(), begin: vi.fn(),
  convert: vi.fn(), convertPdf: vi.fn(), internal: vi.fn(), internalDigest: vi.fn(),
  port: { downloadDraft: vi.fn(), publishFile: vi.fn(), uploadPublishedPdf: vi.fn(), restoreDraftFile: vi.fn() },
}))
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: h.getProtocol, listResolutions: h.listResolutions, updateProtocol: h.updateProtocol,
  setProtocolStatus: h.setStatus, assignGlobalNrs: h.assignGlobalNrs, recordResolutionAdoptions: h.recordAdoptions,
  isVotingMemberOfBody: async () => false,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: h.getOrgUnit }))
vi.mock('$lib/server/governance/quorum', () => ({ getQuorumContext: h.quorum }))
vi.mock('$lib/server/protocols/protocol-internal-db', () => ({ readInternalPart: h.internal, internalPartDigest: h.internalDigest }))
vi.mock('$lib/server/documents/collabora-convert', () => ({ convertOdtToHtml: h.convert, convertOdtToPdf: h.convertPdf }))
vi.mock('$lib/server/db', () => ({
  getDb: () => ({ begin: async (cb: (tx: unknown) => unknown) => { h.begin(); return cb({ __tx: true }) } }),
}))
vi.mock('$lib/auth', () => ({ hasRole: () => true, Role: { CouncilAdmin: 'council-admin' } }))

import { comment, odt, odtOf, p } from '../../../../../../tests/helpers/odt'
import { cleanOdt } from '$lib/server/documents/odt-clean'
import { POST } from './+server'
import { GET as PREVIEW } from '../public-preview/+server'
import { GET as PREVIEW_PDF } from '../public-preview/pdf/+server'
import { sanitizeHtml as portalHtml } from '$lib/server/protocols/portal-sanitize'
import { registerProtocolDocumentPort, _resetRuntimeRegistryForTests } from '$lib/server/modules/runtime-registry'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'

const ID = '123e4567-e89b-12d3-a456-426614174001'
const DRAFT = odtOf('LAMPEA')
const submitted = {
  id: ID, committee_id: 'c1', title: 'Sitzung im April', meeting_date: '2026-04-16', status: 'submitted',
  nextcloud_draft_path: '/protocols/drafts/p1.odt' as string | null, body_html: null as string | null,
  created_by: 'author', submitted_by: 'submitter',
}
const resolution = {
  id: 'r1', sequence_nr: 1, text: 'Der Antrag wird angenommen.', result: 'passed', votes_yes: 2, votes_no: 0,
  votes_abstain: 0, required_majority: 'simple', adoption_mode: 'tally',
}
const RAW = '<p>Text aus dem Dokument</p><script>x()</script><img src="https://images.example.org/p.png">'
const body = { id: 'c1', name: 'Finanzausschuss', visibility: 'all_members' }
const OUTDATED = 'Der Inhalt hat sich seit deiner Vorschau geändert. Sieh dir die Vorschau noch einmal an.'

const locals = { user: { id: 'second', roles: ['council-admin'] } }
const getEv = () => ({ locals, params: { id: ID } }) as never
const postEv = (json: () => Promise<unknown>) => ({ locals, params: { id: ID }, request: { json } }) as never

const previewOf = async () => (await PREVIEW(getEv())).json()
const publishWith = (previewHash: unknown) => POST(postEv(async () => ({ previewHash })))

/** No file moved or uploaded, nothing written. */
function expectNothingPublished() {
  expect(h.port.publishFile).not.toHaveBeenCalled()
  expect(h.port.uploadPublishedPdf).not.toHaveBeenCalled()
  expect(h.begin).not.toHaveBeenCalled()
  expect(h.updateProtocol).not.toHaveBeenCalled()
  expect(h.setStatus).not.toHaveBeenCalled()
}

beforeEach(() => {
  _resetRuntimeRegistryForTests()
  for (const f of [h.getProtocol, h.listResolutions, h.updateProtocol, h.setStatus, h.assignGlobalNrs, h.recordAdoptions,
    h.getOrgUnit, h.quorum, h.begin, h.convert, h.convertPdf, h.internal, h.internalDigest, ...Object.values(h.port)]) f.mockReset()
  h.internal.mockResolvedValue(null)
  h.internalDigest.mockResolvedValue(null)
  h.getProtocol.mockResolvedValue(submitted)
  h.listResolutions.mockResolvedValue([resolution])
  h.getOrgUnit.mockResolvedValue(body)
  h.quorum.mockResolvedValue({ eligibleVotingCount: 3, presentVotingCount: 2, quorate: true })
  h.updateProtocol.mockResolvedValue({ ...submitted, status: 'published' })
  h.setStatus.mockResolvedValue({ ...submitted, status: 'published' })
  h.assignGlobalNrs.mockResolvedValue([])
  h.recordAdoptions.mockResolvedValue(0)
  h.convert.mockResolvedValue(RAW)
  h.convertPdf.mockImplementation(async (bytes: Buffer) => Buffer.from(`pdf of ${bytes.toString('base64')}`))
  h.port.downloadDraft.mockResolvedValue(DRAFT)
  h.port.publishFile.mockResolvedValue('/protocols/published/p1')
  h.port.uploadPublishedPdf.mockResolvedValue('/protocols/published/p1/protocol.pdf')
  registerProtocolDocumentPort(h.port as unknown as ProtocolDocumentPort)
})

describe('publish after a preview', () => {
  it('publishes the text and the PDF the preview showed', async () => {
    const preview = await previewOf()
    const previewPdf = await (await PREVIEW_PDF(getEv())).text()

    expect((await publishWith(preview.hash)).status).toBe(200)

    const stored = (h.updateProtocol.mock.calls[0][1] as { bodyHtml: string }).bodyHtml
    expect(portalHtml(stored)).toBe(preview.html)
    expect(preview.html).toBe('<p>Text aus dem Dokument</p>')
    expect(Buffer.from(h.port.uploadPublishedPdf.mock.calls[0][1] as Buffer).toString()).toBe(previewPdf)
  })

  it('publishes the in-app text the preview showed', async () => {
    h.getProtocol.mockResolvedValue({ ...submitted, nextcloud_draft_path: null, body_html: '<p>Text in der App</p>' })
    const preview = await previewOf()

    expect((await publishWith(preview.hash)).status).toBe(200)

    const stored = (h.updateProtocol.mock.calls[0][1] as { bodyHtml: string }).bodyHtml
    expect(portalHtml(stored)).toBe(preview.html)
  })

  it.each([
    ['no body', async () => { throw new SyntaxError('Unexpected end of JSON input') }],
    ['a body without a hash', async () => ({})],
    ['null', async () => null],
    ['a hash that is not a text', async () => ({ previewHash: 1 })],
    ['an empty hash', async () => ({ previewHash: '' })],
  ])('refuses a request with %s (409), before the document is read', async (_what, json) => {
    await expect(POST(postEv(json))).rejects.toMatchObject({
      status: 409,
      body: { code: 'preview_required', message: expect.stringContaining('Lade die Seite neu') },
    })
    expect(h.port.downloadDraft).not.toHaveBeenCalled()
    expect(h.convert).not.toHaveBeenCalled()
    expectNothingPublished()
  })

  it.each([
    ['the document', () => h.port.downloadDraft.mockResolvedValue(odtOf('TASSEB'))],
    ['the title', () => h.getProtocol.mockResolvedValue({ ...submitted, title: 'Anderer Titel' })],
    ['the meeting date', () => h.getProtocol.mockResolvedValue({ ...submitted, meeting_date: '2026-04-17' })],
    ['a resolution', () => h.listResolutions.mockResolvedValue([{ ...resolution, text: 'Anders.' }])],
    ['the visibility of the body', () => h.getOrgUnit.mockResolvedValue({ ...body, visibility: 'committee_only' })],
    ['the name of the body', () => h.getOrgUnit.mockResolvedValue({ ...body, name: 'Haushaltsausschuss' })],
  ])('refuses (409) and moves no file after a change of %s', async (_what, change) => {
    const { hash } = await previewOf()
    change()

    await expect(publishWith(hash)).rejects.toMatchObject({
      status: 409,
      body: { code: 'preview_outdated', message: OUTDATED },
    })
    expectNothingPublished()
    expect(h.convertPdf).not.toHaveBeenCalled()
  })

  // The direction that matters: the approver read that nothing appears in the portal.
  it('refuses (409) when the body becomes public while the document is converted', async () => {
    const membersOnly = { ...body, visibility: 'committee_only' }
    // the preview and the check before the conversion; the transaction reads the default, a public body
    h.getOrgUnit.mockResolvedValueOnce(membersOnly).mockResolvedValueOnce(membersOnly)
    const { hash } = await previewOf()

    await expect(publishWith(hash)).rejects.toMatchObject({ status: 409, body: { code: 'preview_outdated' } })

    expect(h.getOrgUnit).toHaveBeenLastCalledWith({ __tx: true }, 'c1')
    expect(h.setStatus).not.toHaveBeenCalled()
    expect(h.port.restoreDraftFile).toHaveBeenCalledWith('/protocols/drafts/p1.odt', '/protocols/published/p1')
  })

  // The files are converted and moved before the transaction, and title and resolutions can change in
  // that time: the transaction holds what it reads itself against the same hash.
  it.each([
    ['the title', () => h.updateProtocol.mockResolvedValue({ ...submitted, title: 'Anderer Titel', status: 'published' })],
    ['a resolution', () => h.listResolutions.mockResolvedValueOnce([resolution])
      .mockResolvedValueOnce([{ ...resolution, text: 'Anders.' }])],
    ['the name of the body', () => h.getOrgUnit.mockResolvedValueOnce(body)
      .mockResolvedValueOnce({ ...body, name: 'Haushaltsausschuss' })],
  ])('refuses (409) a change of %s made while publishing, and moves the document back', async (_what, change) => {
    const { hash } = await previewOf()
    change()

    await expect(publishWith(hash)).rejects.toMatchObject({ status: 409, body: { code: 'preview_outdated' } })

    expect(h.setStatus).not.toHaveBeenCalled()
    expect(h.recordAdoptions).not.toHaveBeenCalled()
    expect(h.port.restoreDraftFile).toHaveBeenCalledWith('/protocols/drafts/p1.odt', '/protocols/published/p1')
  })
})

describe('publish of the cleaned document', () => {
  const withComment = (text: string, note: string) => odt({ body: p(`${text}${comment(note)}`) })

  it('gives both converters the cleaned copy, and stores the text the preview showed', async () => {
    const draft = withComment('LAMPEA', 'TASSEB')
    h.port.downloadDraft.mockResolvedValue(draft)
    const preview = await previewOf()

    expect((await publishWith(preview.hash)).status).toBe(200)

    const cleaned = cleanOdt(draft).bytes
    expect(cleaned.equals(draft)).toBe(false)
    for (const call of [...h.convert.mock.calls, ...h.convertPdf.mock.calls]) expect(call[0]).toEqual(cleaned)
    expect(h.convert).toHaveBeenCalledTimes(2)
    expect(h.convertPdf).toHaveBeenCalledTimes(1)
    const stored = (h.updateProtocol.mock.calls[0][1] as { bodyHtml: string }).bodyHtml
    expect(portalHtml(stored)).toBe(preview.html)
  })

  it('keeps the preview when only what is not published changed, and not when a word did', async () => {
    h.port.downloadDraft.mockResolvedValue(withComment('LAMPEA', 'TASSEB'))
    const { hash } = await previewOf()

    h.port.downloadDraft.mockResolvedValue(withComment('LAMPEA', 'WOLKEC DRINOD'))
    expect((await previewOf()).hash).toBe(hash)
    h.port.downloadDraft.mockResolvedValue(withComment('LAMPEA PRAVEF', 'TASSEB'))
    await expect(publishWith(hash)).rejects.toMatchObject({ status: 409, body: { code: 'preview_outdated' } })
    expectNothingPublished()
  })

  it('refuses (409) after a save that follows the preview, also for a draft that was empty at first', async () => {
    h.port.downloadDraft.mockResolvedValue(Buffer.alloc(0))
    await expect(PREVIEW(getEv())).rejects.toMatchObject({ status: 422, body: { code: 'document_refused' } })
    h.port.downloadDraft.mockResolvedValue(odtOf('LAMPEA'))
    const { hash } = await previewOf()
    h.port.downloadDraft.mockResolvedValue(odtOf('LAMPEA', 'TASSEB'))

    await expect(publishWith(hash)).rejects.toMatchObject({ status: 409, body: { code: 'preview_outdated' } })
    expectNothingPublished()
  })

  it('refuses a conversion that still holds struck words, and moves no file', async () => {
    const { hash } = await previewOf()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.convert.mockResolvedValue('<p><strike>LAMPEA</strike></p>')

    await expect(publishWith(hash)).rejects.toMatchObject({ status: 422, body: { code: 'document_refused' } })
    expectNothingPublished()
    vi.restoreAllMocks()
  })

  it('stores in-app text without its struck words', async () => {
    h.getProtocol.mockResolvedValue({ ...submitted, nextcloud_draft_path: null, body_html: '<p>LAMPEA<s>TASSEB</s></p>' })
    const { hash } = await previewOf()

    expect((await publishWith(hash)).status).toBe(200)
    expect((h.updateProtocol.mock.calls[0][1] as { bodyHtml: string }).bodyHtml).toBe('<p>LAMPEA</p>')
  })
})

describe('publish and the internal part', () => {
  const MARKER = 'QUITTENBROT'

  it('needs a new preview when the internal part changed, as after withdraw and resubmit', async () => {
    h.internalDigest.mockResolvedValue('digest-1')
    const preview = await previewOf()
    h.internalDigest.mockResolvedValue('digest-2')

    await expect(publishWith(preview.hash)).rejects.toMatchObject({ status: 409, body: { message: OUTDATED } })
    expectNothingPublished()
  })

  it('compares it again on the transaction, which is rolled back when it changed there', async () => {
    h.internalDigest.mockResolvedValue('digest-1')
    const preview = await previewOf()
    h.internalDigest.mockImplementation(async (_id: string, tx?: unknown) => (tx ? 'digest-2' : 'digest-1'))

    await expect(publishWith(preview.hash)).rejects.toMatchObject({ status: 409 })
    expect(h.begin).toHaveBeenCalled()
    expect(h.internalDigest).toHaveBeenLastCalledWith(ID, { __tx: true })
    expect(h.setStatus).not.toHaveBeenCalled()
    expect(h.port.restoreDraftFile).toHaveBeenCalled()
  })

  it('puts none of it into the text, the PDF, the answer or the adoption record, and never reads it', async () => {
    h.internal.mockResolvedValue(MARKER)
    h.internalDigest.mockResolvedValue('digest-1')
    const preview = await previewOf()
    h.internal.mockClear()

    const response = await publishWith(preview.hash)

    expect(response.status).toBe(200)
    expect(await response.text()).not.toContain(MARKER)
    expect(h.internal).not.toHaveBeenCalled()
    const written = [h.updateProtocol, h.setStatus, h.assignGlobalNrs, h.recordAdoptions, h.port.publishFile, h.port.uploadPublishedPdf]
    expect(JSON.stringify(written.map((f) => f.mock.calls))).not.toContain(MARKER)
    expect(String(h.port.uploadPublishedPdf.mock.calls[0][1])).not.toContain(MARKER)
  })

  it('publishes nothing while its digest cannot be read', async () => {
    const preview = await previewOf()
    h.internalDigest.mockRejectedValue(new Error('unreachable'))

    await expect(publishWith(preview.hash)).rejects.toThrow('unreachable')
    expectNothingPublished()
  })

  it('moves the document back when the digest cannot be read on the transaction', async () => {
    const preview = await previewOf()
    h.internalDigest.mockImplementation(async (_id: string, tx?: unknown) => {
      if (tx) throw new Error('unreachable')
      return null
    })

    await expect(publishWith(preview.hash)).rejects.toThrow('unreachable')
    expect(h.setStatus).not.toHaveBeenCalled()
    expect(h.port.restoreDraftFile).toHaveBeenCalled()
  })
})
