import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import Page from './+page.svelte'

const text = de as Record<string, string>

afterEach(cleanup)

describe('handover list page', () => {
  it('has the page heading and the intro, and lists the tracks', () => {
    const track = { id: '0192f0c4-0000-7000-8000-0000000000a1', key: 'k', name: 'Finanzreferat', description: null, countersignRequired: false, archived: false, modules: [], bindings: [] }
    render(Page, { data: { tracks: [track], admin: false } as never })
    expect(screen.getByRole('heading', { level: 1, name: text['handover.common.title']! })).toBeTruthy()
    expect(screen.getByText(text['handover.track.listIntro']!)).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Finanzreferat' })).toBeTruthy()
  })

  it('an admin with no track is pointed to the admin page', () => {
    render(Page, { data: { tracks: [], admin: true } as never })
    expect((screen.getByRole('link', { name: text['handover.track.manage']! }) as HTMLAnchorElement).getAttribute('href')).toBe('/handover/admin')
  })
})
