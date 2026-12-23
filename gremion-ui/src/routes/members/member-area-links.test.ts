// The member page leads to the invite pages for who may use them (user management); without that right it is the page it was.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/svelte'

vi.mock('$app/state', () => ({ page: { url: new URL('http://x/members'), data: {} } }))
vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn() }))

import Page from './+page.svelte'

const mount = (over: Record<string, unknown>) => render(Page, { props: { data: { members: [], isAdmin: false, ...over } } as never })

describe('links of the member page', () => {
  it('leads to the invite page and to the open invitations', () => {
    mount({ canInvite: true })
    expect(screen.getByRole('link', { name: 'Einladen' }).getAttribute('href')).toBe('/members/invite')
    expect(screen.getByRole('link', { name: 'Offene Einladungen' }).getAttribute('href')).toBe('/members/pending')
  })

  it('has neither without the invite right', () => {
    mount({})
    expect(screen.queryByRole('link', { name: 'Einladen' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Offene Einladungen' })).toBeNull()
  })
})
