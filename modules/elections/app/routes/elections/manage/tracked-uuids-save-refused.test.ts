import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'

import Page from './+page.svelte'

// Saving the tracked election UUIDs goes through the settings route. When that route refuses the write (the config
// file cannot be read), the person must see why, for adding and for removing alike. Nothing is swallowed.

const text = de as Record<string, string>
const UUID = '0b7c6f1e-4a8e-4c51-9f3a-2d1e8c7b6a50'
const data = { trackedUuids: [UUID], heliosAdminUrl: 'http://helios.example.org/admin/' }

const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const refused = () => reply(409, { success: false, code: 'CONFIG_UNREADABLE', error: text['api.configUnreadable'] })

describe('tracked election UUIDs: a refused save is shown', () => {
  it('removing one shows the reason, and the entry stays listed', async () => {
    fetchMock.mockResolvedValueOnce(refused())
    render(Page, { data: data as never })
    await fireEvent.click(screen.getByRole('button', { name: text['elections.removeUuid']! }))
    await waitFor(() => expect(screen.getByText(text['api.configUnreadable']!)).toBeTruthy())
    expect(screen.getByText(UUID)).toBeTruthy()
  })

  it('adding one shows the reason, and the entry is not listed', async () => {
    fetchMock.mockResolvedValueOnce(refused())
    render(Page, { data: data as never })
    await fireEvent.input(screen.getByRole('textbox', { name: text['elections.heliosElectionUuid']! }), { target: { value: 'new-uuid' } })
    await fireEvent.click(screen.getByRole('button', { name: text['elections.add']! }))
    await waitFor(() => expect(screen.getByText(text['api.configUnreadable']!)).toBeTruthy())
    expect(screen.queryByText('new-uuid')).toBeNull()
  })

  it('any other refusal of a removal reads as the generic save error', async () => {
    fetchMock.mockResolvedValueOnce(reply(500, { success: false, error: 'boom' }))
    render(Page, { data: data as never })
    await fireEvent.click(screen.getByRole('button', { name: text['elections.removeUuid']! }))
    await waitFor(() => expect(screen.getByText(text['elections.errorWhileSaving']!)).toBeTruthy())
  })
})
