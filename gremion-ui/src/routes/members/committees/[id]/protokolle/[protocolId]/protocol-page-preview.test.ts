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

beforeEach(() => {
  viewer.roles = ['council-admin']
  shown = preview
  previewAnswer = { status: 200, body: null }
  publishAnswer = { status: 409, body: { message: 'Der Inhalt hat sich geändert.', code: 'preview_outdated' } }
  sent = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const request = `${init?.method ?? 'GET'} ${String(url)}`
      sent.push({ request, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
      const answer = request.endsWith('/public-preview')
        ? { status: previewAnswer.status, body: previewAnswer.body ?? shown }
        : publishAnswer
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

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
    expect(panel.textContent).toContain('jeder ohne Anmeldung im Portal lesen')
    expect(screen.getByTestId('preview-text').innerHTML).toContain('<p>Was im Portal steht</p>')
    expect(screen.getByRole('link', { name: 'PDF öffnen' }).getAttribute('href')).toBe(
      '/api/protocols/p1/public-preview/pdf',
    )
    expect(panel.textContent).toContain('Der Haushalt wird angenommen.')
    expect(panel.textContent).toContain('Angenommen')
    expect(panel.textContent).toContain('gelöschte und durchgestrichene Stellen')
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
    expect(panel.textContent).not.toContain('beschlossen')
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
    expect(panel.textContent).not.toContain('gelöschte und durchgestrichene Stellen')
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
