// The protocol page offers the dates of PUBLISHED minutes for the calendar, to the people who
// may approve minutes: an admin or a voting member of the body (issue 232).
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'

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

const fetchMock = vi.fn<(url: string) => Promise<Response>>()
const offerRequests = () =>
  fetchMock.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/calendar/'))

const data = (status: 'draft' | 'submitted' | 'published', voters: string[] = []) => ({
  protocol: {
    id: 'p1', committee_id: 'c1', title: 'Sitzung', meeting_date: '2026-06-09', location: null, status,
    guest_edit_enabled: false, body_html: '<p>Text</p>', hasDraftDocument: false,
  },
  attendance: voters.map((id) => ({ user_id: id, status: 'present', displayName: id })),
  advisoryAttendance: [{ user_id: 'viewer-advisory', status: 'present', displayName: 'b' }],
  quorum: { eligibleVotingCount: 3, presentVotingCount: 2, quorate: true },
  resolutions: [],
  actionItems: [],
  wopiToken: null,
  approval: {
    canApprove: false, refusal: null, otherEligibleCount: null, eligibleApprovers: null, unnamedApprovers: 0,
    canWithdraw: false, canDelete: false, submitted: null, approved: null,
  },
  pendingApprovals: [],
  committee: { id: 'c1', name: 'Finanzausschuss' },
  committeeId: 'c1',
})
const show = (d: ReturnType<typeof data>) => render(Page, { props: { data: d as never } })

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: {
          candidates: [
            { key: 'ai1', kind: 'deadline', startAt: '2026-06-18T00:00:00.000Z', allDay: true, location: null, context: 'x', added: false },
          ],
        },
      }),
    ),
  )
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  viewer.roles = ['council-admin']
})

describe('protocol page: dates of published minutes', () => {
  it('offers them to an admin, titled after the body', async () => {
    show(data('published'))
    const title = (await screen.findByRole('textbox', { name: /^Titel für den/ })) as HTMLInputElement
    expect(title.value).toBe('Frist – Finanzausschuss')
    expect(offerRequests()).toEqual(['/api/calendar/automations/minutes/protocol/p1'])
  })

  it('offers them to a voting member of the body', async () => {
    viewer.roles = ['member']
    show(data('published', ['viewer']))
    expect(await screen.findByText('Termine aus diesem Protokoll')).toBeTruthy()
  })

  it('asks for nothing as a member without a vote', () => {
    viewer.roles = ['member']
    show(data('published', ['somebody-else']))
    expect(offerRequests()).toEqual([])
  })

  it.each(['draft', 'submitted'] as const)('asks for nothing while the minutes are %s', (status) => {
    show(data(status, ['viewer']))
    expect(offerRequests()).toEqual([])
  })
})
