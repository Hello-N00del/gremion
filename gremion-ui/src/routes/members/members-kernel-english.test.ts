// The pages with a dialog cannot be rendered on the server in this project (english-render.ssr.test.ts), so their English is rendered here: the committee
// page and the bulk end dialog of the kernel roster show no German word of their own.
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, screen } from '@testing-library/svelte'

vi.mock('$lib/i18n/paraglide/runtime.js', async (original) => ({ ...(await original<Record<string, unknown>>()), getLocale: () => 'en' }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))

import CommitteePage from './committees/[id]/+page.svelte'
import BulkEndDialog from '$lib/components/members/BulkEndDialog.svelte'
import { containsGermanOrStem } from '$lib/i18n/german-words.testkit'
import { fragmentsOf } from '$lib/i18n/lang-marks.testkit'

const germanIn = (html: string) => fragmentsOf(html, 'en').map((f) => f.text).filter((text) => containsGermanOrStem(text))

const DATA = {
  committee: { id: 'c1', name: 'Council', description: null },
  members: [
    { id: 'm1', user_keycloak_id: 'u1', membership_type: 'elected', voting: true, displayName: 'Ada Lovelace' },
    { id: 'm2', user_keycloak_id: 'u2', membership_type: 'unelected', voting: false, displayName: 'Alan Turing' },
  ],
  roles: [
    { id: 'r1', name: 'Chair', is_elected: true, grace_period_days: 14, currentAssignment: { id: 't1', user_keycloak_id: 'u1', end_date: '2999-01-01', status: 'active', displayName: 'Ada Lovelace' } },
    { id: 'r2', name: 'Secretary', is_elected: false, grace_period_days: 14, currentAssignment: null },
  ],
  history: [],
  resources: [],
  user: { id: 'a', roles: [] },
  isAdmin: true,
  roster: 'kernel',
  rights: { editRoster: true, editRoles: true },
}

describe('English on the kernel roster pages', () => {
  it('the committee page with its add panel', async () => {
    render(CommitteePage, { props: { data: DATA } as never })
    await fireEvent.click(screen.getByRole('button', { name: /Add member/ }))
    await fireEvent.change(screen.getByLabelText('Standing'), { target: { value: 'elected' } })
    expect(document.body.textContent).toContain('Elected member')
    expect(germanIn(document.body.innerHTML)).toEqual([])
  })

  it('the bulk end dialog', async () => {
    render(BulkEndDialog, { props: { holders: [{ tenureId: 't1', office: 'Chair', name: 'Ada Lovelace' }, { tenureId: 't2', office: 'Secretary', name: 'Alan Turing' }], preselected: ['t1', 't2'], onClose: () => {}, onDone: () => {}, onStepUp: () => {} } })
    expect(document.body.textContent).toContain('End 2 offices')
    expect(germanIn(document.body.innerHTML)).toEqual([])
  })
})
