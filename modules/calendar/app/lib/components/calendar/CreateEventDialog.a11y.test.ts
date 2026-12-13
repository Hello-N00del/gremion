// Names of the controls in the create form, as a screen reader hears them (found through the role, as a person who
// cannot see the page would): the start and end fields are named by their label, not by the placeholder text.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/svelte'

vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import CreateEventDialog from './CreateEventDialog.svelte'

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/calendar/event-types') return json({ success: true, data: [] })
      return json({ success: true, data: [] })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('create form: field names', () => {
  it('the start and end fields are named Beginn and Ende', async () => {
    render(CreateEventDialog, { props: { open: true, onClose: vi.fn() } })
    const start = await screen.findByRole('textbox', { name: 'Beginn' })
    const end = screen.getByRole('textbox', { name: 'Ende' })
    expect((start as HTMLInputElement).id).toBe('ce-start')
    expect((end as HTMLInputElement).id).toBe('ce-end')
  })

  it('the two calendar buttons are told apart by the field they open', async () => {
    render(CreateEventDialog, { props: { open: true, onClose: vi.fn() } })
    await screen.findByRole('textbox', { name: 'Beginn' })
    expect(screen.getByRole('button', { name: 'Beginn im Kalender wählen' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ende im Kalender wählen' })).toBeTruthy()
  })
})
