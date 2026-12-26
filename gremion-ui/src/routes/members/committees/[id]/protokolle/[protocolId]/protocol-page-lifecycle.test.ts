// The protocol page: delete a draft, withdraw a submission, who could approve, and what a locked
// record looks like. The page reflects what the load computed (the routes decide).
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte'

const viewer = vi.hoisted(() => ({ roles: ['council-admin'] as string[] }))
vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return {
    page: readable({
      url: new URL('http://localhost/members/committees/c1/protokolle/p1'),
      get data() {
        return { user: { id: 'viewer', roles: viewer.roles } }
      },
    }),
  }
})
vi.mock('$app/state', () => ({ page: { data: {} } }))

import Page from './+page.svelte'

type Approval = Record<string, unknown>
const approval = (over: Approval = {}) => ({
  canApprove: false, refusal: null, otherEligibleCount: null, eligibleApprovers: null, unnamedApprovers: 0,
  canWithdraw: false, canDelete: false, submitted: null, approved: null, ...over,
})

const data = (
  status: 'draft' | 'submitted' | 'published',
  approvalOver: Approval = {},
  protocolOver: Record<string, unknown> = {},
) => ({
  protocol: {
    id: 'p1', committee_id: 'c1', title: 'Sitzung', meeting_date: '2026-06-21', location: null, status,
    guest_edit_enabled: false, body_html: '<p>Text</p>', hasDraftDocument: false, ...protocolOver,
  },
  attendance: [{ user_id: 'u1', status: 'present', displayName: 'Anna Beispiel' }],
  advisoryAttendance: [],
  quorum: { eligibleVotingCount: 1, presentVotingCount: 1, quorate: true },
  resolutions: [],
  actionItems: [],
  wopiToken: null,
  approval: approval(approvalOver),
  pendingApprovals: [],
  committee: { id: 'c1', name: 'Finanzausschuss' },
  committeeId: 'c1',
})

const assign = vi.fn()
const reload = vi.fn()
const realLocation = window.location

beforeEach(() => {
  assign.mockReset()
  reload.mockReset()
  Object.defineProperty(window, 'location', { configurable: true, value: { assign, reload } })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  viewer.roles = ['council-admin']
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
})

const stubFetch = (status = 200, body: unknown = {}) => {
  const fn = vi.fn(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', fn)
  return fn
}

describe('protocol page: delete a draft', () => {
  it('offers "Entwurf löschen" on a draft the viewer may delete', () => {
    render(Page, { props: { data: data('draft', { canDelete: true }) as never } })
    expect(screen.getByRole('button', { name: 'Entwurf löschen' })).toBeTruthy()
  })

  it('offers nothing on a draft the viewer may not delete, on a submitted record or on published minutes', () => {
    render(Page, { props: { data: data('draft', { canDelete: false }) as never } })
    expect(screen.queryByRole('button', { name: 'Entwurf löschen' })).toBeNull()
    cleanup()
    render(Page, { props: { data: data('submitted', { canDelete: false }) as never } })
    expect(screen.queryByRole('button', { name: 'Entwurf löschen' })).toBeNull()
    cleanup()
    render(Page, { props: { data: data('published', { canDelete: false }) as never } })
    expect(screen.queryByRole('button', { name: 'Entwurf löschen' })).toBeNull()
  })

  it('asks first: one click deletes nothing, "Nicht löschen" keeps the draft', async () => {
    const fetchMock = stubFetch()
    render(Page, { props: { data: data('draft', { canDelete: true }) as never } })
    await fireEvent.click(screen.getByRole('button', { name: 'Entwurf löschen' }))
    expect(screen.getByText(/nicht rückgängig/)).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
    await fireEvent.click(screen.getByRole('button', { name: 'Nicht löschen' }))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Entwurf löschen' })).toBeTruthy()
  })

  it('deletes after the confirmation and goes back to the list of the body', async () => {
    const fetchMock = stubFetch()
    render(Page, { props: { data: data('draft', { canDelete: true }) as never } })
    await fireEvent.click(screen.getByRole('button', { name: 'Entwurf löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/members/committees/c1/protokolle'))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/protocols/p1')
    expect(init.method).toBe('DELETE')
  })

  it('shows the refusal of the server and stays on the page', async () => {
    stubFetch(403, { message: 'Veröffentlichte Protokolle können nicht gelöscht werden.' })
    render(Page, { props: { data: data('draft', { canDelete: true }) as never } })
    await fireEvent.click(screen.getByRole('button', { name: 'Entwurf löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/nicht gelöscht werden/))
    expect(assign).not.toHaveBeenCalled()
  })
})

describe('protocol page: withdraw a submission and who could approve', () => {
  const submitted = { name: 'Anna Beispiel', at: '2026-06-22T08:30:00.000Z' }

  it('offers "Zurückziehen" to the submitter and posts to the withdraw route', async () => {
    const fetchMock = stubFetch(200, { protocol: {} })
    viewer.roles = ['member']
    render(Page, {
      props: { data: data('submitted', { canWithdraw: true, submitted, otherEligibleCount: 1 }) as never },
    })
    await fireEvent.click(screen.getByRole('button', { name: 'Zurückziehen' }))
    await waitFor(() => expect(reload).toHaveBeenCalled())
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/protocols/p1/withdraw')
    expect(init.method).toBe('POST')
  })

  it('offers no withdrawal to somebody who may not, nor on a draft or on published minutes', () => {
    render(Page, { props: { data: data('submitted', { canWithdraw: false, submitted }) as never } })
    expect(screen.queryByRole('button', { name: 'Zurückziehen' })).toBeNull()
    cleanup()
    render(Page, { props: { data: data('draft', { canWithdraw: false }) as never } })
    expect(screen.queryByRole('button', { name: 'Zurückziehen' })).toBeNull()
    cleanup()
    render(Page, { props: { data: data('published', { canWithdraw: false }) as never } })
    expect(screen.queryByRole('button', { name: 'Zurückziehen' })).toBeNull()
  })

  it('shows the refusal of the server when the withdrawal fails', async () => {
    stubFetch(409, { message: 'Das Protokoll ist nicht mehr eingereicht.' })
    render(Page, { props: { data: data('submitted', { canWithdraw: true, submitted }) as never } })
    await fireEvent.click(screen.getByRole('button', { name: 'Zurückziehen' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/nicht mehr eingereicht/))
    expect(reload).not.toHaveBeenCalled()
  })

  it('names the people who could approve, with the way they may, and counts those without a name', () => {
    render(Page, {
      props: {
        data: data('submitted', {
          submitted, otherEligibleCount: 3, unnamedApprovers: 1,
          eligibleApprovers: [
            { name: 'Cora Beispiel', roles: ['admin'] },
            { name: 'Ben Muster', roles: ['voting'] },
          ],
        }) as never,
      },
    })
    const box = screen.getByTestId('eligible-approvers').textContent ?? ''
    expect(box).toContain('Cora Beispiel')
    expect(box).toMatch(/Admin/)
    expect(box).toContain('Ben Muster')
    expect(box).toMatch(/stimmberechtigt/)
    expect(box).toMatch(/1 weitere Person/)
    // the count is a lower bound and the page says so
    expect(box).toMatch(/direkt zugewiesen/)
  })

  it('makes no claim about approvers when none were read', () => {
    render(Page, { props: { data: data('submitted', { submitted, otherEligibleCount: null }) as never } })
    expect(screen.queryByTestId('eligible-approvers')).toBeNull()
    expect(screen.getByText('Wartet auf Freigabe durch eine zweite Person')).toBeTruthy()
  })
})

describe('protocol page: a locked record', () => {
  it('disables the attendance chips on a submitted record and says why', () => {
    render(Page, { props: { data: data('submitted', { canWithdraw: true }) as never } })
    const chip = screen.getByRole('button', { name: 'Anna Beispiel: anwesend' }) as HTMLButtonElement
    expect(chip.disabled).toBe(true)
    expect(screen.getByText(/Nach dem Einreichen ist die Anwesenheit gesperrt/)).toBeTruthy()
  })

  it('keeps the chips live on a draft for an admin', () => {
    render(Page, { props: { data: data('draft') as never } })
    expect((screen.getByRole('button', { name: 'Anna Beispiel: anwesend' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByText(/Anwesenheit gesperrt/)).toBeNull()
  })

  it('disables the chips on published minutes too', () => {
    render(Page, { props: { data: data('published') as never } })
    expect((screen.getByRole('button', { name: 'Anna Beispiel: anwesend' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('does not say "Noch kein Inhalt." for a submitted record whose text is the draft document', () => {
    render(Page, {
      props: { data: data('submitted', {}, { body_html: null, hasDraftDocument: true }) as never },
    })
    expect(screen.queryByText('Noch kein Inhalt.')).toBeNull()
    expect(screen.getByTestId('body-in-document').textContent).toMatch(/Entwurfsdokument/)
  })

  it('does not promise that the draft document is taken over for published minutes', () => {
    render(Page, {
      props: { data: data('published', {}, { body_html: null, hasDraftDocument: true }) as never },
    })
    expect(screen.queryByTestId('body-in-document')).toBeNull()
    expect(screen.queryByText(/übernommen/)).toBeNull()
  })

  it('still says "Noch kein Inhalt." when a record has neither text nor a draft document', () => {
    render(Page, {
      props: { data: data('submitted', {}, { body_html: null, hasDraftDocument: false }) as never },
    })
    expect(screen.getByText('Noch kein Inhalt.')).toBeTruthy()
  })
})

describe('protocol page: delete a draft that asks to sign in again', () => {
  it('leaves for /auth/confirm and does not go to the list', async () => {
    Object.assign(window.location, { pathname: '/members/committees/c1/protokolle/p1', search: '' })
    stubFetch(403, { code: 'SIGN_IN_AGAIN' })
    render(Page, { props: { data: data('draft', { canDelete: true }) as never } })
    await fireEvent.click(screen.getByRole('button', { name: 'Entwurf löschen' }))
    await fireEvent.click(screen.getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fmembers%2Fcommittees%2Fc1%2Fprotokolle%2Fp1'))
    expect(assign).toHaveBeenCalledTimes(1)
  })
})

describe('protocol page: who reads minutes that are not published', () => {
  const line = () => screen.queryByTestId('unpublished-readers')

  it('says it on a draft and on submitted minutes', () => {
    for (const status of ['draft', 'submitted'] as const) {
      render(Page, { props: { data: data(status) as never } })
      expect(line()?.textContent?.trim()).toBe(
        'Noch nicht veröffentlicht: Dieses Protokoll sehen nur die Mitglieder des Gremiums und die Administration.',
      )
      cleanup()
    }
  })

  it('says nothing of the kind on published minutes', () => {
    render(Page, { props: { data: data('published') as never } })
    expect(line()).toBeNull()
  })
})
