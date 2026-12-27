// The protocol page before publishing: the approver opens the preview, sees what becomes public, and
// only then can approve. The publish carries the hash of that preview.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte'

const viewer = vi.hoisted(() => ({ roles: ['council-admin'] as string[] }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return {
    page: readable({
      url: new URL('http://localhost/members/committees/c1/protokolle/p1'),
      data: { get user() { return { id: 'viewer', roles: viewer.roles } } },
    }),
  }
})
vi.mock('$app/state', () => ({ page: { data: {} } }))

import Page from './+page.svelte'

const data = (status: 'draft' | 'submitted' | 'published', canApprove: boolean) => ({
  protocol: {
    id: 'p1', committee_id: 'c1', title: 'Sitzung', meeting_date: '2026-06-21', location: null, status,
    guest_edit_enabled: false, body_html: '<p>Text</p>', hasDraftDocument: false,
  },
  attendance: [],
  advisoryAttendance: [],
  quorum: { eligibleVotingCount: 3, presentVotingCount: 2, quorate: true },
  resolutions: [],
  actionItems: [],
  wopiToken: null,
  approval: { canApprove, refusal: null, otherEligibleCount: null, submitted: null, approved: null },
  pendingApprovals: [],
  committee: { id: 'c1', name: 'Finanzausschuss' },
  committeeId: 'c1',
})

const preview = {
  hash: 'abc123',
  title: 'Sitzung im Juni',
  bodyName: 'Ausschuss für Finanzen',
  meetingDate: '2026-06-21T00:00:00.000Z',
  bodyIsPublic: true,
  html: '<p>Was im Portal steht</p>',
  hasPdf: true,
  resolutions: [
    {
      id: 'r1', sequence_nr: 1, text: 'Der Haushalt wird angenommen.', result: 'passed', required_majority: 'simple',
      adoption_mode: 'tally', votes_yes: 2, votes_no: 0, votes_abstain: 0,
    },
  ],
}

let shown: Record<string, unknown>
let previewAnswer: { status: number; body: unknown }
let publishAnswer: { status: number; body: unknown }
let sent: { request: string; body: unknown }[]
/** What happens to the publish request: it is held, or its answer never arrives. */
let publishHeld: Promise<void> | null
let publishLost: 'request' | 'body' | null
/** A publish answer as it stands, where it is not the route's own JSON. */
let publishRaw: { status: number; body: string } | null
const reload = vi.fn()
const realLocation = window.location

beforeEach(() => {
  viewer.roles = ['council-admin']
  shown = preview
  previewAnswer = { status: 200, body: null }
  publishAnswer = { status: 409, body: { message: 'Der Inhalt hat sich geändert.', code: 'preview_outdated' } }
  sent = []
  publishHeld = null
  publishLost = null
  publishRaw = null
  reload.mockReset()
  Object.defineProperty(window, 'location', { configurable: true, value: { reload } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const request = `${init?.method ?? 'GET'} ${String(url)}`
      sent.push({ request, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
      if (request.endsWith('/publish')) {
        await publishHeld
        if (publishLost === 'request') throw new TypeError('Failed to fetch')
        if (publishLost === 'body') return { ok: false, status: 409, text: () => Promise.reject(new TypeError('terminated')) }
        if (publishRaw) return new Response(publishRaw.body, { status: publishRaw.status })
      }
      const answer = request.endsWith('/public-preview')
        ? { status: previewAnswer.status, body: previewAnswer.body ?? shown }
        : publishAnswer
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
})

const show = (status: 'draft' | 'submitted' | 'published', canApprove: boolean) =>
  render(Page, { props: { data: data(status, canApprove) as never } })
const openButton = () => screen.queryByRole('button', { name: 'Vorschau ansehen' })
const approveButton = () => screen.queryByRole('button', { name: 'Freigeben und veröffentlichen' })
const openPreview = async () => {
  await fireEvent.click(openButton()!)
  return screen.findByTestId('public-preview')
}

describe('protocol page: the preview before publishing', () => {
  it('offers no approval before the preview is open', () => {
    show('submitted', true)
    expect(openButton()).not.toBeNull()
    expect(approveButton()).toBeNull()
    expect(sent).toEqual([])
  })

  it('shows title, date, the text of the portal, the PDF and the resolutions', async () => {
    show('submitted', true)
    const panel = await openPreview()

    expect(sent.map((s) => s.request)).toEqual(['GET /api/protocols/p1/public-preview'])
    expect(panel.textContent).toContain('Sitzung im Juni')
    expect(panel.textContent).toContain('Ausschuss für Finanzen')
    expect(panel.textContent).toContain('21.6.2026')
    // one sentence: everything in the text becomes public, and where the rest belongs
    expect(panel.textContent).toContain(
      'Mit der Freigabe kann jeder ohne Anmeldung im Portal alles lesen, was im Protokolltext steht. Was intern bleiben muss, gehört in den internen Teil.',
    )
    expect(screen.getByTestId('preview-text').innerHTML).toContain('<p>Was im Portal steht</p>')
    expect(screen.getByRole('link', { name: 'PDF öffnen' }).getAttribute('href')).toBe(
      '/api/protocols/p1/public-preview/pdf',
    )
    expect(panel.textContent).toContain('Der Haushalt wird angenommen.')
    expect(panel.textContent).toContain('Angenommen')
    expect(panel.textContent).toContain('Lies Text und PDF noch einmal durch.')
    expect(approveButton()).not.toBeNull()
  })

  it('does not call a rejected or withdrawn resolution adopted', async () => {
    const [first] = preview.resolutions
    shown = {
      ...preview,
      resolutions: [
        { ...first!, id: 'r2', text: 'Der Antrag A.', result: 'rejected' },
        { ...first!, id: 'r3', text: 'Der Antrag B.', result: 'withdrawn' },
      ],
    }
    show('submitted', true)
    const panel = await openPreview()
    const listed = (text: string) => screen.getAllByRole('listitem').find((li) => li.textContent?.includes(text))?.textContent
    expect(listed('Der Antrag A.')).toContain('Abgelehnt')
    expect(listed('Der Antrag B.')).toContain('Zurückgezogen')
    expect(panel.textContent).not.toContain('Angenommen')
    expect(panel.textContent).toContain('Nach der Freigabe lassen sich Wortlaut und Ergebnis nicht mehr ändern.')
  })

  it('says for a body that is not public that nothing appears in the portal', async () => {
    shown = { ...preview, bodyIsPublic: false }
    show('submitted', true)
    const panel = await openPreview()
    expect(panel.textContent).toContain('Dieses Gremium ist nicht öffentlich. Nichts erscheint im Portal.')
    expect(panel.textContent).not.toContain('jeder ohne Anmeldung')
    expect(panel.textContent).not.toContain('Im Portal steht davon')
  })

  it('says where there is no PDF, and offers no link to one', async () => {
    shown = { ...preview, hasPdf: false }
    show('submitted', true)
    const panel = await openPreview()
    expect(panel.textContent).toContain('Zu diesem Protokoll gibt es kein PDF.')
    expect(screen.queryByRole('link', { name: 'PDF öffnen' })).toBeNull()
    expect(panel.textContent).not.toContain('Lies Text und PDF')
  })

  const none = { comments: 0, deletions: 0, insertions: 0, struck: 0, hidden: 0, indexes: 0, references: 0 }

  it('lists what of the document is not published, only the kinds that are there', async () => {
    shown = { ...preview, leftOut: { ...none, comments: 2, struck: 1, insertions: 3 } }
    show('submitted', true)
    const panel = await openPreview()

    expect(panel.textContent).toContain('Das steht im Dokument und wird nicht veröffentlicht:')
    expect(panel.textContent).toContain('Kommentare: 2')
    expect(panel.textContent).toContain('Durchgestrichene Stellen: 1')
    expect(panel.textContent).toContain('Vorgeschlagene Einfügungen, die jetzt zum Text gehören: 3')
    for (const absent of ['Gelöschte Stellen', 'Ausgeblendete Stellen', 'Verzeichnisse', 'Querverweise']) {
      expect(panel.textContent).not.toContain(absent)
    }
  })

  it('names each kind that is left out', async () => {
    shown = { ...preview, leftOut: { ...none, deletions: 4, hidden: 5, indexes: 6, references: 7 } }
    show('submitted', true)
    const panel = await openPreview()

    expect(panel.textContent).toContain('Gelöschte Stellen: 4')
    expect(panel.textContent).toContain('Ausgeblendete Stellen: 5')
    expect(panel.textContent).toContain('weil sie Weggelassenes enthalten können: 6')
    expect(panel.textContent).toContain('Querverweise auf weggelassene Stellen: 7')
  })

  it('says nothing about left-out passages when there are none', async () => {
    shown = { ...preview, leftOut: none }
    show('submitted', true)
    const panel = await openPreview()
    expect(panel.textContent).not.toContain('wird nicht veröffentlicht')
    expect(panel.textContent).not.toContain('Einfügungen')
  })

  it('drops the preview when the document is refused at publishing, without a hint to the attendance', async () => {
    publishAnswer = { status: 422, body: { message: 'Das Dokument ist keine ODT-Datei.', code: 'document_refused' } }
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    expect((await screen.findByRole('alert')).textContent).toContain('Das Dokument ist keine ODT-Datei.')
    expect(screen.queryByRole('button', { name: 'Anwesenheit erfassen' })).toBeNull()
    expect(screen.queryByTestId('public-preview')).toBeNull()

    await openPreview()
    expect(screen.queryByText('Das Dokument ist keine ODT-Datei.')).toBeNull()
  })

  it('sends the hash of the preview with the approval', async () => {
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toEqual({ request: 'POST /api/protocols/p1/publish', body: { previewHash: 'abc123' } })
  })

  it('drops a preview the server no longer accepts, and sends nobody to the attendance for it', async () => {
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Der Inhalt hat sich geändert.')
    expect(screen.queryByRole('button', { name: 'Anwesenheit erfassen' })).toBeNull()
    expect(screen.queryByTestId('public-preview')).toBeNull()
    expect(approveButton()).toBeNull()
    expect(openButton()).not.toBeNull()
  })

  it('takes the refusal away once a new preview is open', async () => {
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)
    await screen.findByText('Veröffentlichung blockiert')

    await openPreview()

    expect(screen.queryByText('Veröffentlichung blockiert')).toBeNull()
    expect(screen.queryByText('Der Inhalt hat sich geändert.')).toBeNull()
  })

  it('keeps a refusal that a new preview does not answer', async () => {
    publishAnswer = { status: 422, body: { message: 'Nicht beschlussfähig: 1/3' } }
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)
    await screen.findByText('Nicht beschlussfähig: 1/3')

    await fireEvent.click(screen.getByRole('button', { name: 'Vorschau neu laden' }))
    await waitFor(() => expect(sent).toHaveLength(3))
    await screen.findByTestId('public-preview')

    expect(screen.queryByText('Nicht beschlussfähig: 1/3')).not.toBeNull()
  })

  it('keeps the preview when publishing is refused for something else', async () => {
    publishAnswer = { status: 422, body: { message: 'Nicht beschlussfähig: 1/3' } }
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    await screen.findByRole('alert')
    expect(screen.queryByTestId('public-preview')).not.toBeNull()
  })

  const lostSentence =
    'Auf die Freigabe kam keine eindeutige Antwort. Das Protokoll kann trotzdem schon veröffentlicht sein. Lade die Seite neu, dann siehst du den Stand.'

  it.each(['request', 'body'] as const)('says that the answer was lost (%s), keeps the preview and offers to load the page again', async (lost) => {
    publishLost = lost
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    expect((await screen.findByRole('alert')).textContent).toContain(lostSentence)
    expect(screen.queryByTestId('public-preview')).not.toBeNull()
    expect(screen.queryByText('Veröffentlichung blockiert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Anwesenheit erfassen' })).toBeNull()
    await waitFor(() => expect((approveButton() as HTMLButtonElement | null)?.disabled).toBe(true))
    expect(reload).not.toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: 'Seite neu laden' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it.each([
    [500, '{"message":"Internal Error"}'],
    [502, 'Bad Gateway'],
    [503, '{"message":"Der Dokumentendienst ist nicht verfügbar."}'],
    [504, ''],
  ])('does not call publishing blocked after a server error answer (%i)', async (status, body) => {
    publishRaw = { status, body }
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    expect((await screen.findByRole('alert')).textContent).toContain(lostSentence)
    expect(screen.queryByTestId('public-preview')).not.toBeNull()
    expect(screen.queryByText('Veröffentlichung blockiert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Anwesenheit erfassen' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Seite neu laden' })).not.toBeNull()
  })

  it('does not say or lock anything on other minutes after a lost answer', async () => {
    publishLost = 'request'
    const { rerender } = show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)
    await screen.findByText(lostSentence)

    const other = data('submitted', true)
    await rerender({ data: { ...other, protocol: { ...other.protocol, id: 'p2' } } as never })

    await waitFor(() => expect(screen.queryByText(lostSentence)).toBeNull())
    await openPreview()
    expect((approveButton() as HTMLButtonElement).disabled).toBe(false)
  })

  it.each(['request', 'server error'] as const)('cannot be approved a second time after no clear answer (%s), also from a new preview', async (kind) => {
    if (kind === 'request') publishLost = 'request'
    else publishRaw = { status: 502, body: 'Bad Gateway' }
    // what the route would say to a second try if the first one did publish
    publishAnswer = { status: 400, body: { message: 'Nur eingereichte Protokolle können veröffentlicht werden' } }
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)
    await screen.findByText(lostSentence)

    await waitFor(() => expect(approveButton()).not.toBeNull())
    publishLost = null
    publishRaw = null
    await fireEvent.click(approveButton()!)
    await fireEvent.click(screen.getByRole('button', { name: 'Vorschau neu laden' }))
    await screen.findByTestId('public-preview')
    await fireEvent.click(approveButton()!)

    expect(sent.filter((r) => r.request.endsWith('/publish'))).toHaveLength(1)
    expect((approveButton() as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText(lostSentence)).not.toBeNull()
    expect(screen.queryByText('Veröffentlichung blockiert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Seite neu laden' })).not.toBeNull()
  })

  it('asks to sign in again when the sign-in ran out before approving', async () => {
    publishAnswer = { status: 401, body: { error: 'Unauthenticated', reason: 'no_session' } }
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Deine Anmeldung ist abgelaufen. Melde dich neu an.')
    expect(alert.textContent).not.toContain('Unauthenticated')
    expect(screen.queryByRole('button', { name: 'Anwesenheit erfassen' })).toBeNull()
  })

  it('shows that it is publishing and cannot be pressed meanwhile', async () => {
    let answer = () => {}
    publishHeld = new Promise<void>((resolve) => (answer = resolve))
    publishAnswer = { status: 422, body: { message: 'Nicht beschlussfähig: 1/3' } }
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    const working = screen.getByRole('button', { name: 'Wird veröffentlicht …' }) as HTMLButtonElement
    expect(working.disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Vorschau neu laden' }) as HTMLButtonElement).disabled).toBe(true)
    await fireEvent.click(working)
    expect(sent).toHaveLength(2)

    answer()
    await waitFor(() => expect((approveButton() as HTMLButtonElement | null)?.disabled).toBe(false))
    expect((screen.getByRole('button', { name: 'Vorschau neu laden' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('stays unavailable while the page loads again after publishing', async () => {
    publishAnswer = { status: 200, body: { protocol: {} } }
    show('submitted', true)
    await openPreview()
    await fireEvent.click(approveButton()!)

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    // what follows the answer has run by now
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((screen.getByRole('button', { name: 'Wird veröffentlicht …' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('does not keep the preview when the page goes on to other minutes', async () => {
    const { rerender } = show('submitted', true)
    await openPreview()

    const other = data('submitted', true)
    await rerender({ data: { ...other, protocol: { ...other.protocol, id: 'p2' } } as never })

    await waitFor(() => expect(screen.queryByTestId('public-preview')).toBeNull())
    expect(approveButton()).toBeNull()
    expect(openButton()).not.toBeNull()
  })

  it('shows why a preview could not be made, and offers no approval', async () => {
    previewAnswer = { status: 503, body: { message: 'Der Dokumentendienst ist nicht verfügbar.' } }
    show('submitted', true)
    await fireEvent.click(openButton()!)

    expect((await screen.findByRole('alert')).textContent).toContain('Der Dokumentendienst ist nicht verfügbar.')
    expect(approveButton()).toBeNull()
  })

  it('says in its own words when the preview fails without a reason', async () => {
    previewAnswer = { status: 500, body: { message: 'Internal Error' } }
    show('submitted', true)
    await fireEvent.click(openButton()!)

    expect((await screen.findByRole('alert')).textContent).toContain('Die Vorschau konnte nicht erstellt werden.')
  })

  it('lets an admin who may not approve look, without an approval button', async () => {
    show('submitted', false)
    await openPreview()
    expect(approveButton()).toBeNull()
  })

  it.each(['draft', 'published'] as const)('offers no preview for %s minutes', (status) => {
    show(status, false)
    expect(openButton()).toBeNull()
  })

  it('offers no preview to somebody who may neither approve nor administer', () => {
    viewer.roles = ['member']
    show('submitted', false)
    expect(openButton()).toBeNull()
  })
})

describe('protocol page: what stays internal, in the preview', () => {
  const typed = '<script>alert(1)</script> <b>Personalie</b>\nzweite Zeile'

  it('shows the internal part as text under its own heading, apart from what is left out', async () => {
    shown = { ...preview, leftOut: { comments: 1, deletions: 0, insertions: 0, struck: 0, hidden: 0, indexes: 0, references: 0 }, internalPart: typed }
    show('submitted', true)
    await openPreview()

    const block = screen.getByTestId('preview-internal')
    expect(block.querySelector('h4')?.textContent).toBe('Das bleibt intern')
    const text = block.querySelector('p')!
    expect(text.textContent).toBe(typed)
    expect(text.children).toHaveLength(0)
    expect(text.className).toContain('whitespace-pre-wrap')
    expect(block.textContent).not.toContain('Kommentare')
    expect(screen.getByTestId('preview-text').textContent).not.toContain('Personalie')
  })

  it('says nothing about it when there is none', async () => {
    show('submitted', true)
    const panel = await openPreview()

    expect(screen.queryByTestId('preview-internal')).toBeNull()
    expect(panel.textContent).not.toContain('Das bleibt intern')
  })
})
