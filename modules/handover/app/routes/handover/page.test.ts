import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import Page from './+page.svelte'
import pageSource from './+page.svelte?raw'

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

  it('an admin sees the badge with the count of upcoming turnovers and the link to the end-of-term overview', () => {
    render(Page, { data: { tracks: [], admin: true, proposals: 2 } as never })
    expect(screen.getByText(text['handover.event.proposals.badge']!.replace('{count}', '2'))).toBeTruthy()
    expect(screen.getByRole('link', { name: text['handover.event.proposals.start']! }).getAttribute('href')).toBe('/handover/events/new')
    expect(screen.getByRole('link', { name: text['handover.term.link']! }).getAttribute('href')).toBe('/handover/term')
  })

  it('a member sees no badge and no start link, whatever the data says', () => {
    render(Page, { data: { tracks: [], admin: false, proposals: 4 } as never })
    expect(screen.queryByText(/Anstehende Amtswechsel/)).toBeNull()
    expect(screen.queryByRole('link', { name: text['handover.event.proposals.start']! })).toBeNull()
    expect(screen.getByRole('link', { name: text['handover.term.link']! })).toBeTruthy()
  })

  it('the page still carries its title', () => {
    expect(pageSource).toMatch(/<PageTitle[\s/>]/)
  })
})
