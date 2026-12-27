import { describe, it, expect, vi, beforeEach } from 'vitest'

// Before minutes are published, the person who approves them asks what becomes public: title, date,
// the text as the portal shows it, the PDF and the resolutions of the meeting. The preview converts
// with the calls publishing uses and moves, uploads and stores nothing.

vi.mock('$lib/server/config', async (orig) => ({
  ...(await orig<typeof import('$lib/server/config')>()),
  readConfig: () => ({ modules: { files: true } }),
}))

const h = vi.hoisted(() => ({
  isAdmin: vi.fn(), getProtocol: vi.fn(), listResolutions: vi.fn(), isVotingMember: vi.fn(), getOrgUnit: vi.fn(),
  updateProtocol: vi.fn(), setStatus: vi.fn(), assignGlobalNrs: vi.fn(), recordAdoptions: vi.fn(),
  convert: vi.fn(), convertPdf: vi.fn(), isMemberOf: vi.fn(), internal: vi.fn(), internalDigest: vi.fn(),
  port: {
    downloadDraft: vi.fn(), publishFile: vi.fn(), uploadPublishedPdf: vi.fn(), restoreDraftFile: vi.fn(),
    createDraftFile: vi.fn(), deleteDraftFile: vi.fn(),
  },
}))
vi.mock('$lib/server/protocols/protocol-db', () => ({
  getProtocol: h.getProtocol, listResolutions: h.listResolutions, isVotingMemberOfBody: h.isVotingMember,
  updateProtocol: h.updateProtocol, setProtocolStatus: h.setStatus, assignGlobalNrs: h.assignGlobalNrs,
  recordResolutionAdoptions: h.recordAdoptions,
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: h.getOrgUnit, isMemberOf: h.isMemberOf }))
vi.mock('$lib/server/protocols/protocol-internal-db', () => ({ readInternalPart: h.internal, internalPartDigest: h.internalDigest }))
vi.mock('$lib/server/documents/collabora-convert', () => ({ convertOdtToHtml: h.convert, convertOdtToPdf: h.convertPdf }))
vi.mock('$lib/auth', () => ({ hasRole: h.isAdmin, Role: { CouncilAdmin: 'council-admin' } }))

import { comment, odt, odtOf, p, span } from '../../../../../../tests/helpers/odt'
import { cleanOdt } from '$lib/server/documents/odt-clean'
import { previewHash } from '$lib/server/protocols/public-rendition'
import { GET } from './+server'
import { GET as GET_PDF } from './pdf/+server'
import { registerProtocolDocumentPort, _resetRuntimeRegistryForTests } from '$lib/server/modules/runtime-registry'
import type { ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'

const ID = '123e4567-e89b-12d3-a456-426614174001'
const DRAFT = odtOf('LAMPEA')
/** What a converter is given for a draft. */
const cleaned = (draft: Buffer) => cleanOdt(draft).bytes
const inApp = {
  id: ID, committee_id: 'c1', title: 'Sitzung im April', meeting_date: '2026-04-16', status: 'submitted',
  nextcloud_draft_path: null as string | null, body_html: '<p>Text in der App</p>' as string | null,
  created_by: 'author', submitted_by: 'submitter',
}
const withDocument = { ...inApp, nextcloud_draft_path: '/protocols/drafts/p1.odt' }
const resolution = {
  id: 'r1', sequence_nr: 1, text: 'Der Antrag wird angenommen.', result: 'passed', votes_yes: 2, votes_no: 0,
  votes_abstain: 0, required_majority: 'simple', adoption_mode: 'tally',
}

const ev = (userId = 'second') => ({
  locals: { user: { id: userId, roles: [] } },
  params: { id: ID },
}) as never

async function preview(userId?: string) {
  const res = await GET(ev(userId))
  return { res, body: await res.json() }
}

async function statusOf(call: () => Response | Promise<Response>): Promise<number> {
  try {
    return (await call()).status
  } catch (e) {
    return (e as { status?: number }).status ?? 500
  }
}

/** Nothing the preview does may move, upload or store anything. */
function expectNothingChanged() {
  for (const op of ['publishFile', 'uploadPublishedPdf', 'restoreDraftFile', 'createDraftFile', 'deleteDraftFile'] as const) {
    expect(h.port[op], op).not.toHaveBeenCalled()
  }
  expect(h.updateProtocol).not.toHaveBeenCalled()
  expect(h.setStatus).not.toHaveBeenCalled()
  expect(h.assignGlobalNrs).not.toHaveBeenCalled()
  expect(h.recordAdoptions).not.toHaveBeenCalled()
}

beforeEach(() => {
  _resetRuntimeRegistryForTests()
  for (const f of [h.isAdmin, h.getProtocol, h.listResolutions, h.isVotingMember, h.getOrgUnit, h.updateProtocol,
    h.setStatus, h.assignGlobalNrs, h.recordAdoptions, h.convert, h.convertPdf, h.isMemberOf, h.internal, h.internalDigest,
    ...Object.values(h.port)]) f.mockReset()
  h.internal.mockResolvedValue(null)
  h.internalDigest.mockResolvedValue(null)
  h.isAdmin.mockReturnValue(true)
  h.isVotingMember.mockResolvedValue(false)
  h.getProtocol.mockResolvedValue(withDocument)
  h.listResolutions.mockResolvedValue([resolution])
  h.getOrgUnit.mockResolvedValue({ id: 'c1', name: 'Finanzausschuss', visibility: 'all_members' })
  h.port.downloadDraft.mockResolvedValue(DRAFT)
  h.convert.mockResolvedValue('<p>Text aus dem Dokument</p>')
  h.convertPdf.mockResolvedValue(Buffer.from('%PDF-preview'))
  registerProtocolDocumentPort(h.port as unknown as ProtocolDocumentPort)
})

describe('GET /api/protocols/[id]/public-preview', () => {
  it('gives title, date, the text of the document, the resolutions and a hash, and changes nothing', async () => {
    const { res, body } = await preview()

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(body).toMatchObject({
      title: 'Sitzung im April',
      bodyName: 'Finanzausschuss',
      meetingDate: '2026-04-16',
      bodyIsPublic: true,
      html: '<p>Text aus dem Dokument</p>',
      hasPdf: true,
      resolutions: [{ id: 'r1', sequence_nr: 1, text: 'Der Antrag wird angenommen.', result: 'passed' }],
    })
    expect(body.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(h.port.downloadDraft).toHaveBeenCalledWith('/protocols/drafts/p1.odt')
    expect(h.convert.mock.calls[0][0]).toEqual(cleaned(DRAFT))
    expectNothingChanged()
  })

  it('shows the text as the portal shows it: without scripts and without images from elsewhere', async () => {
    h.convert.mockResolvedValue(
      '<p>a</p><script>x()</script><img src="https://images.example.org/p.png" alt="weg"><img src="/logo.png" alt="bleibt">',
    )
    const { body } = await preview()
    expect(body.html).not.toContain('<script')
    expect(body.html).not.toContain('images.example.org')
    expect(body.html).toContain('src="/logo.png"')
  })

  // The portal shows nothing of these minutes: what counts is what the members see in the app.
  it('keeps an image from elsewhere for a body that is not public, as the app shows it', async () => {
    h.getOrgUnit.mockResolvedValue({ id: 'c1', name: 'Finanzausschuss', visibility: 'committee_only' })
    h.convert.mockResolvedValue('<p>a</p><script>x()</script><img src="https://images.example.org/p.png" alt="Plan">')
    const { body } = await preview()
    expect(body.html).not.toContain('<script')
    expect(body.html).toContain('src="https://images.example.org/p.png"')
  })

  it('takes the in-app text where there is no document, and says that there is no PDF', async () => {
    h.getProtocol.mockResolvedValue(inApp)
    const { body } = await preview()
    expect(body.html).toBe('<p>Text in der App</p>')
    expect(body.hasPdf).toBe(false)
    expect(h.port.downloadDraft).not.toHaveBeenCalled()
    expect(h.convert).not.toHaveBeenCalled()
  })

  it('says when the body is not public', async () => {
    h.getOrgUnit.mockResolvedValue({ id: 'c1', visibility: 'committee_only' })
    expect((await preview()).body.bodyIsPublic).toBe(false)
  })

  it('gives the same hash for the same content', async () => {
    expect((await preview()).body.hash).toBe((await preview()).body.hash)
  })

  it.each([
    ['the title', () => h.getProtocol.mockResolvedValue({ ...withDocument, title: 'Anderer Titel' })],
    ['the meeting date', () => h.getProtocol.mockResolvedValue({ ...withDocument, meeting_date: '2026-04-17' })],
    ['the document', () => h.port.downloadDraft.mockResolvedValue(odtOf('TASSEB'))],
    ['the text of a resolution', () => h.listResolutions.mockResolvedValue([{ ...resolution, text: 'Anders.' }])],
    ['the result of a resolution', () => h.listResolutions.mockResolvedValue([{ ...resolution, result: 'rejected' }])],
    ['the votes for it', () => h.listResolutions.mockResolvedValue([{ ...resolution, votes_yes: 3 }])],
    ['the votes against it', () => h.listResolutions.mockResolvedValue([{ ...resolution, votes_no: 7 }])],
    ['the abstentions', () => h.listResolutions.mockResolvedValue([{ ...resolution, votes_abstain: 7 }])],
    ['the order of a resolution', () => h.listResolutions.mockResolvedValue([{ ...resolution, sequence_nr: 2 }])],
    ['the required majority', () => h.listResolutions.mockResolvedValue([{ ...resolution, required_majority: 'two_thirds' }])],
    ['the adoption mode', () => h.listResolutions.mockResolvedValue([{ ...resolution, adoption_mode: 'acclamation' }])],
    ['a further resolution', () => h.listResolutions.mockResolvedValue([resolution, { ...resolution, id: 'r2', sequence_nr: 2 }])],
    ['the visibility of the body', () => h.getOrgUnit.mockResolvedValue({ id: 'c1', name: 'Finanzausschuss', visibility: 'committee_only' })],
    ['the name of the body', () => h.getOrgUnit.mockResolvedValue({ id: 'c1', name: 'Haushaltsausschuss', visibility: 'all_members' })],
    ['a document that is no longer read', () => h.getProtocol.mockResolvedValue(inApp)],
  ])('gives another hash after a change of %s', async (_what, change) => {
    const before = (await preview()).body.hash
    change()
    expect((await preview()).body.hash).not.toBe(before)
  })

  it('gives another hash for a document than for in-app text of the same bytes', () => {
    const content = { protocol: inApp, body: { name: 'a', isPublic: true }, resolutions: [], internalPartDigest: null }
    expect(previewHash({ ...content, source: { kind: 'document', bytes: Buffer.from('<p>a</p>') } as never })).not.toBe(
      previewHash({ ...content, source: { kind: 'text', bodyHtml: '<p>a</p>' } }),
    )
  })

  it('gives another hash after a change of the in-app text', async () => {
    h.getProtocol.mockResolvedValue(inApp)
    const before = (await preview()).body.hash
    h.getProtocol.mockResolvedValue({ ...inApp, body_html: '<p>Neu</p>' })
    expect((await preview()).body.hash).not.toBe(before)
  })
})

describe('what of the document is not published', () => {
  const refusal = async () => {
    try {
      await GET(ev())
    } catch (e) {
      return e as { status: number; body: { code?: string; message: string } }
    }
    throw new Error('not refused')
  }

  it('says what was left out of the document', async () => {
    h.port.downloadDraft.mockResolvedValue(odt({ body: p(`LAMPEA ${comment('TASSEB')}${span('T1', 'WOLKEC')}`) }))
    expect((await preview()).body.leftOut).toEqual({
      comments: 1, deletions: 0, insertions: 0, struck: 1, hidden: 0, indexes: 0, references: 0,
    })
  })

  it('says nothing of that kind about in-app text, and takes its struck words out', async () => {
    h.getProtocol.mockResolvedValue({ ...inApp, body_html: '<p>Text in der <del>alten </del>App<s> nicht</s></p>' })
    const { body } = await preview()
    expect(body.html).toBe('<p>Text in der App</p>')
    expect(body).not.toHaveProperty('leftOut')
  })

  it('does not count the pictures the converter writes into the text, which are not shown', async () => {
    h.convert.mockResolvedValue(`<p>LAMPEA<img src="data:image/png;base64,${'A'.repeat(3 * 1024 * 1024)}" alt="b"></p>`)
    expect((await preview()).body.html).toBe('<p>LAMPEA</p>')
  })

  it.each<[string, string]>([
    ['markup', '<p>a</p>'.repeat(25_100)],
    ['text', `<p>${'wort '.repeat(420_000)}</p>`],
  ])('refuses a conversion with more %s than the limit', async (_what, html) => {
    h.convert.mockResolvedValue(html)

    const refused = await refusal()

    expect(refused.status).toBe(422)
    expect(refused.body.code).toBe('document_refused')
    expect(refused.body.message).toContain('lässt sich nicht prüfen')
    expectNothingChanged()
  })

  it('refuses a conversion that still holds struck or hidden words, without saying which', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.convert.mockResolvedValue('<p>LAMPEA <strike>TASSEB</strike><span style="display: none">WOLKEC</span></p>')

    const refused = await refusal()

    expect(refused.status).toBe(422)
    expect(refused.body.code).toBe('document_refused')
    expect(refused.body.message).toContain('nicht sicher weglassen')
    expect(refused.body.message).toContain('zurück in den Entwurf')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('public-rendition'), { struck: 1, hidden: 1 })
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/TASSEB|WOLKEC/)
    expectNothingChanged()
    log.mockRestore()
  })
})

describe('who may see the preview', () => {
  it('refuses a person who may not approve, before the document is read', async () => {
    h.isAdmin.mockReturnValue(false)
    expect(await statusOf(() => GET(ev('outsider')))).toBe(403)
    expect(await statusOf(() => GET_PDF(ev('outsider')))).toBe(403)
    expect(h.port.downloadDraft).not.toHaveBeenCalled()
    expect(h.convert).not.toHaveBeenCalled()
    expect(h.convertPdf).not.toHaveBeenCalled()
  })

  it('answers a person who may not approve the same whether or not the minutes exist', async () => {
    h.isAdmin.mockReturnValue(false)
    h.getProtocol.mockResolvedValue(null)
    expect(await statusOf(() => GET(ev('outsider')))).toBe(403)
    h.isAdmin.mockReturnValue(true)
    expect(await statusOf(() => GET(ev()))).toBe(404)
  })

  it('lets a voting member of the body see it', async () => {
    h.isAdmin.mockReturnValue(false)
    h.isVotingMember.mockResolvedValue(true)
    expect(await statusOf(() => GET(ev('member')))).toBe(200)
    expect(h.isVotingMember).toHaveBeenCalledWith('c1', 'member')
  })

  it.each(['submitter', 'author'])('refuses a voting member without admin rights who is the %s of the minutes', async (who) => {
    h.isAdmin.mockReturnValue(false)
    h.isVotingMember.mockResolvedValue(true)
    expect(await statusOf(() => GET(ev(who)))).toBe(403)
    expect(await statusOf(() => GET_PDF(ev(who)))).toBe(403)
    expect(h.convert).not.toHaveBeenCalled()
  })

  it('lets an admin see it who may not approve because they submitted the minutes', async () => {
    expect(await statusOf(() => GET(ev('submitter')))).toBe(200)
  })

  it.each(['draft', 'published'])('answers 400 for minutes in status %s', async (status) => {
    h.getProtocol.mockResolvedValue({ ...withDocument, status })
    expect(await statusOf(() => GET(ev()))).toBe(400)
    expect(await statusOf(() => GET_PDF(ev()))).toBe(400)
    expect(h.port.downloadDraft).not.toHaveBeenCalled()
  })

  it('answers 401 without a signed-in person', async () => {
    expect(await statusOf(() => GET({ locals: {}, params: { id: ID } } as never))).toBe(401)
  })
})

describe('GET /api/protocols/[id]/public-preview/pdf', () => {
  it('gives the converted PDF without storing it anywhere', async () => {
    const res = await GET_PDF(ev())
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.text()).toBe('%PDF-preview')
    expect(h.convertPdf.mock.calls[0][0]).toEqual(cleaned(DRAFT))
    expectNothingChanged()
  })

  it('answers 404 for minutes without a document: publishing them stores no PDF', async () => {
    h.getProtocol.mockResolvedValue(inApp)
    expect(await statusOf(() => GET_PDF(ev()))).toBe(404)
    expect(h.convertPdf).not.toHaveBeenCalled()
  })
})

describe('the internal part in the preview', () => {
  const MARKER = 'QUITTENBROT'

  it('is answered on its own, outside the text, the resolutions and what is left out', async () => {
    h.internal.mockResolvedValue(MARKER)
    h.internalDigest.mockResolvedValue('digest-1')
    const { body } = await preview()
    expect(body.internalPart).toBe(MARKER)
    const { internalPart: _part, ...rest } = body
    expect(JSON.stringify(rest)).not.toContain(MARKER)
    expect(h.convert.mock.calls.flat().map(String).join(' ')).not.toContain(MARKER)
    expect(h.convertPdf.mock.calls.flat().map(String).join(' ')).not.toContain(MARKER)
    expectNothingChanged()
  })

  it('is no field at all where there is none', async () => {
    const { body } = await preview()
    expect('internalPart' in body).toBe(false)
  })

  it('asks who may read it, and hands it to nobody else', async () => {
    h.isAdmin.mockReturnValue(false)
    h.isVotingMember.mockResolvedValue(true)
    h.isMemberOf.mockResolvedValue(false)
    h.internal.mockResolvedValue(MARKER)
    const { res, body } = await preview()
    expect(res.status).toBe(200)
    expect('internalPart' in body).toBe(false)
    expect(h.internal).not.toHaveBeenCalled()

    h.isMemberOf.mockResolvedValue(true)
    expect((await preview()).body.internalPart).toBe(MARKER)
  })

  it('makes another hash when it changes', async () => {
    h.internalDigest.mockResolvedValue('digest-1')
    const first = (await preview()).body.hash
    h.internalDigest.mockResolvedValue('digest-2')
    expect((await preview()).body.hash).not.toBe(first)
  })

  // a change between the two reads then leaves a hash that no publish accepts, not an unseen text
  it('takes the digest before the text it shows', async () => {
    const order: string[] = []
    h.internalDigest.mockImplementation(async () => { order.push('digest'); return 'd' })
    h.internal.mockImplementation(async () => { order.push('text'); return MARKER })
    await preview()
    expect(order).toEqual(['digest', 'text'])
  })

  // without a preview there is no hash, so nobody can publish what was never shown
  it.each([
    ['the text', h.internal],
    ['its digest', h.internalDigest],
  ])('gives no preview while %s cannot be read', async (_name, read) => {
    read.mockRejectedValue(new Error('unreachable'))
    await expect(Promise.resolve(GET(ev()))).rejects.toThrow('unreachable')
    expectNothingChanged()
  })
})
