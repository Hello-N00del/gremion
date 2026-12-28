// The draft's document editor opens in the person's language.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'

vi.mock('$app/stores', async () => {
  const { readable } = await import('svelte/store')
  return {
    page: readable({
      url: new URL('http://localhost/members/committees/c1/protokolle/p1'),
      data: { user: { id: 'viewer', roles: ['council-admin'] } },
    }),
  }
})
vi.mock('$app/state', () => ({ page: { data: {} } }))

import Page from './+page.svelte'

const data = {
  protocol: {
    id: 'p1', committee_id: 'c1', title: 'Sitzung', meeting_date: '2026-06-21', location: null, status: 'draft',
    guest_edit_enabled: false, body_html: '', hasDraftDocument: true,
  },
  attendance: [],
  advisoryAttendance: [],
  quorum: { eligibleVotingCount: 3, presentVotingCount: 2, quorate: true },
  resolutions: [],
  actionItems: [],
  wopiToken: { editorUrl: 'https://office.example.test/cool.html?WOPISrc=wopi&access_token=tok', tokenTtl: 60 },
  approval: { canApprove: false, refusal: null, otherEligibleCount: null, submitted: null, approved: null },
  pendingApprovals: [],
  committee: { id: 'c1', name: 'Finanzausschuss' },
  committeeId: 'c1',
}

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
})

describe('protocol page: the editor language', () => {
  it.each(['de', 'en'])('opens the editor in the person\'s language, %s', (locale) => {
    document.documentElement.lang = locale
    const { container } = render(Page, { props: { data } as never })
    const src = new URL((container.querySelector('iframe') as HTMLIFrameElement).getAttribute('src') as string)
    expect(src.searchParams.getAll('lang')).toEqual([locale])
    expect(src.searchParams.get('closebutton')).toBe('1')
  })
})
