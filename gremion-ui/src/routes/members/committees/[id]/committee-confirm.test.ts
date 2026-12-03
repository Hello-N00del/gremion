// A unit page asks before it removes a member or deletes the unit. Both take the unit's group, folder
// and chat room with them, so one click must not be enough, and the texts name what is lost without
// internal product names.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

import Page from './+page.svelte'

const member = (id: string, displayName: string) => ({
  id: `m-${id}`, org_unit_id: 'ou-1', user_keycloak_id: id, membership_type: 'unelected',
  term_start: null, term_end: null, voting: true, joined_at: '2026-01-01T00:00:00.000Z', displayName,
})

function mount(committee: Record<string, unknown> = {}, kindCatalogLabel: string | null = null) {
  const data = {
    committee: { id: 'ou-1', name: 'Arbeitsgruppe Lehre', description: null, kind: 'group', kind_label: 'AG', ...committee },
    members: [member('u-ben', 'Ben Hoffmann')], roles: [], history: [], resources: [], kindCatalogLabel,
    user: { id: 'admin', roles: [] }, isAdmin: true,
  }
  return render(Page, { props: { data: data as never } })
}

let fetchSpy: ReturnType<typeof vi.fn>
function stubFetch(status = 200, body: unknown = { success: true }) {
  fetchSpy = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchSpy)
}

afterEach(() => {
  vi.unstubAllGlobals()
  nav.goto.mockClear()
})

const INTERNAL = /Keycloak|Nextcloud|Matrix/

describe('member remove', () => {
  it('the button names the person', () => {
    stubFetch()
    mount()
    expect(screen.getByRole('button', { name: 'Entfernen: Ben Hoffmann' })).toBeTruthy()
  })

  it('asks first, naming the person and what they lose; nothing is sent before the confirmation', async () => {
    stubFetch()
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Entfernen: Ben Hoffmann' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('Ben Hoffmann')
    expect(dialog.textContent).toMatch(/Chatraum/)
    expect(dialog.textContent).toMatch(/Ordner/)
    expect(dialog.textContent).not.toMatch(INTERNAL)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('"Abbrechen" keeps the member and sends nothing', async () => {
    stubFetch()
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Entfernen: Ben Hoffmann' }))
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abbrechen' }))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(screen.getByText('Ben Hoffmann')).toBeTruthy()
  })

  it('"Entfernen" in the dialog removes the member', async () => {
    stubFetch()
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'Entfernen: Ben Hoffmann' }))
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Entfernen' }))
    await waitFor(() => expect(screen.queryByText('Ben Hoffmann')).toBeNull())
    expect(fetchSpy).toHaveBeenCalledWith('/api/governance/committees/ou-1/members/u-ben', { method: 'DELETE' })
  })
})

describe('unit delete', () => {
  it('names the unit by its own label', () => {
    stubFetch()
    mount()
    expect(screen.getByRole('button', { name: 'AG löschen' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Gremium löschen' })).toBeNull()
  })

  it('uses the kind when the unit has no label of its own', () => {
    stubFetch()
    mount({ kind: 'committee', kind_label: null })
    expect(screen.getByRole('button', { name: 'Referat löschen' })).toBeTruthy()
  })

  it('the tooltip of the button names the unit kind, not always "Gremium"', () => {
    stubFetch()
    mount({ kind: 'group', kind_label: null })
    const hint = screen.getByRole('button', { name: 'Gruppe löschen' }).getAttribute('title') ?? ''
    expect(hint).toMatch(/^Gruppe löschen/)
    expect(hint).not.toMatch(/Gremium/)
  })

  it('a label the customer gave the kind in its catalogue names the unit', () => {
    stubFetch()
    mount({ kind: 'committee', kind_label: null }, 'Fachbereich')
    expect(screen.getByRole('button', { name: 'Fachbereich löschen' })).toBeTruthy()
  })

  it('opens an in-app dialog (no browser confirm) that says what goes with it, without product names', async () => {
    stubFetch()
    const nativeConfirm = vi.fn(() => true)
    vi.stubGlobal('confirm', nativeConfirm)
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'AG löschen' }))
    const dialog = screen.getByRole('dialog')
    expect(nativeConfirm).not.toHaveBeenCalled()
    expect(dialog.textContent).toContain('Arbeitsgruppe Lehre')
    expect(dialog.textContent).toMatch(/Gruppe/)
    expect(dialog.textContent).toMatch(/Ordner/)
    expect(dialog.textContent).toMatch(/Chatraum/)
    expect(dialog.textContent).toMatch(/nicht rückgängig/)
    expect(dialog.textContent).not.toMatch(INTERNAL)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('"Abbrechen" deletes nothing', async () => {
    stubFetch()
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'AG löschen' }))
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Abbrechen' }))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('"Endgültig löschen" deletes and returns to the overview', async () => {
    stubFetch()
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'AG löschen' }))
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Endgültig löschen' }))
    await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/members'))
    expect(fetchSpy).toHaveBeenCalledWith('/api/governance/committees/ou-1', { method: 'DELETE' })
  })

  it('a refusal is shown on the page and the dialog closes', async () => {
    stubFetch(409, { success: false, error: 'Es hängen noch Protokolle daran.' })
    mount()
    await fireEvent.click(screen.getByRole('button', { name: 'AG löschen' }))
    await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Endgültig löschen' }))
    expect(await screen.findByText('Es hängen noch Protokolle daran.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nav.goto).not.toHaveBeenCalled()
  })
})
