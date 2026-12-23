// What the committee page leaves off a printed sheet: the actions of the roster, the provisioning strip and the two links to the minutes and resolutions
// carry the print style's class.
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/svelte'

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))

import Page from './+page.svelte'

const UNIT = '00000000-0000-7000-8000-000000000001'
const data = {
  committee: { id: UNIT, name: 'Vorstand', description: null },
  members: [{ id: 'm-anna', org_unit_id: UNIT, user_keycloak_id: 'u-anna', membership_type: 'elected', term_start: null, term_end: null, voting: true, joined_at: '2026-01-01T00:00:00.000Z', displayName: 'Anna Berger' }],
  roles: [],
  history: [],
  resources: [{ subsystem: 'chat', status: 'ok', last_error: null }],
  user: { id: 'admin', roles: [] },
  isAdmin: true,
}
const unprinted = (el: Element | null | undefined) => el?.closest('.no-print') !== null && el?.closest('.no-print') !== undefined

describe('committee page on paper', () => {
  it.each([
    ['the app roster', {}],
    ['the kernel roster', { roster: 'kernel', rights: { editRoster: true, editRoles: true } }],
  ])('leaves the actions, the provisioning strip and the two links off, on %s', (_name, over) => {
    render(Page, { props: { data: { ...data, ...over } as never } })
    expect(unprinted(screen.getByRole('columnheader', { name: 'Aktionen' }))).toBe(true)
    expect(unprinted(screen.getByRole('button', { name: /^Entfernen/ }))).toBe(true)
    expect(unprinted(screen.getByText('chat: ok'))).toBe(true)
    expect(unprinted(screen.getByRole('link', { name: /Protokolle/ }))).toBe(true)
    expect(unprinted(screen.getByRole('link', { name: /Beschlüsse/ }))).toBe(true)
    // the roster itself is printed
    expect(unprinted(screen.getByText('Anna Berger'))).toBe(false)
  })
})
