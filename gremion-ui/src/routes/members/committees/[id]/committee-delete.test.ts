// committee-delete.test.ts -- "Gremium löschen" shows the server's refusal.
// A body that still has minutes is answered with 409 and a German text naming what
// hangs on it; the page must put that text in front of the admin and stay put.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/svelte'

const nav = vi.hoisted(() => ({ invalidateAll: vi.fn(async () => {}), goto: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => nav)

import Page from './+page.svelte'

const REFUSAL = 'Das Gremium kann nicht gelöscht werden, solange noch Daten daran hängen: 2 Protokolle.'

function mount(navigate?: (url: string) => void) {
  const data = {
    committee: { id: 'ou-1', name: 'Vorstand', description: null, kind: 'council', kind_label: null },
    members: [], roles: [], history: [], resources: [],
    user: { id: 'admin', roles: [] }, isAdmin: true,
  }
  return render(Page, { props: { data: data as never, ...(navigate ? { navigate } : {}) } })
}

afterEach(() => {
  vi.unstubAllGlobals()
  nav.goto.mockClear()
})

// "Gremium löschen" opens the in-app dialog; the delete runs on its "Endgültig löschen".
async function deleteViaDialog() {
  await fireEvent.click(screen.getByRole('button', { name: 'Gremium löschen' }))
  await fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Endgültig löschen' }))
}

describe('Gremium löschen', () => {
  it('shows the 409 text and does not leave the page', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, error: REFUSAL }), { status: 409, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchSpy)
    mount()
    await deleteViaDialog()
    expect(await screen.findByText(REFUSAL)).toBeTruthy()
    expect(fetchSpy).toHaveBeenCalledWith('/api/governance/committees/ou-1', { method: 'DELETE' })
    expect(nav.goto).not.toHaveBeenCalled()
  })

  it('says on the button what a delete needs, not only "no members"', () => {
    mount()
    const hint = screen.getByRole('button', { name: 'Gremium löschen' }).getAttribute('title') ?? ''
    for (const word of ['Mitglieder', 'Protokolle', 'Beschlüsse', 'Boards', 'Termine']) expect(hint).toContain(word)
  })

  it('shows the 503 text when a module could not be asked, and does not leave the page', async () => {
    const text = 'Das Gremium wurde nicht gelöscht: Boards konnten nicht geprüft werden, weil das zuständige Modul gerade nicht antwortet. Bitte später erneut versuchen.'
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ success: false, error: text }), { status: 503, headers: { 'Content-Type': 'application/json' } })))
    mount()
    await deleteViaDialog()
    expect(await screen.findByText(text)).toBeTruthy()
    expect(nav.goto).not.toHaveBeenCalled()
  })

  it('goes back to the overview after a clean delete', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(JSON.stringify({ success: true, data: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    mount()
    await deleteViaDialog()
    await vi.waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/members'))
  })
})

describe('Gremium löschen: sign in again', () => {
  it('leaves for /auth/confirm with the way back', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'SIGN_IN_AGAIN' }), { status: 403 })))
    const navigate = vi.fn()
    mount(navigate)
    await deleteViaDialog()
    await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/auth/confirm?returnTo=%2Fmembers%2Fcommittees%2Fou-1'))
    expect(nav.goto).not.toHaveBeenCalled()
  })
})

describe('Gremium löschen: back from signing in again', () => {
  it('opens the question again, also while the roster is kept in the app, and sends nothing by itself', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    sessionStorage.setItem('gremion.members.step-up.committee.ou-1', JSON.stringify({ at: Date.now(), kept: { deleteUnit: true, viaConfirm: true } }))
    mount()
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(fetchSpy).not.toHaveBeenCalled()
    sessionStorage.clear()
  })
})
