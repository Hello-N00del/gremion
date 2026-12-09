import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import TrackList from './TrackList.svelte'
import source from './TrackList.svelte?raw'
import { phoneRuleViolations } from './phone-rules'
import type { TrackCard as TrackCardData } from '$lib/handover/track-card'

const text = de as Record<string, string>

const card = (n: number, over: Partial<TrackCardData> = {}): TrackCardData => ({
  id: `0192f0c4-0000-7000-8000-${String(n).padStart(12, '0')}`,
  key: `k${n}`,
  name: `Amt ${n}`,
  description: null,
  countersignRequired: false,
  archived: false,
  modules: [],
  bindings: [],
  ...over,
})

afterEach(cleanup)

describe('TrackList', () => {
  it('lists the tracks as cards, in the order the load gave them', () => {
    render(TrackList, { tracks: [card(2), card(1)], admin: false })
    const list = screen.getByRole('list', { name: text['handover.track.listAria']! })
    expect(list.querySelectorAll('li')).toHaveLength(2)
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Amt 2', 'Amt 1'])
  })

  it('an empty list tells a member the administration creates the playbook, and offers no admin link', () => {
    render(TrackList, { tracks: [], admin: false })
    expect(screen.getByText(text['handover.track.empty']!)).toBeTruthy()
    expect(screen.queryByRole('link', { name: text['handover.track.manage']! })).toBeNull()
  })

  it('an empty list tells the admin where to create the first one, and links to the admin page', () => {
    render(TrackList, { tracks: [], admin: true })
    expect(screen.getByText(text['handover.track.emptyAdmin']!)).toBeTruthy()
    const link = screen.getByRole('link', { name: text['handover.track.manage']! }) as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('/handover/admin')
  })

  it('the admin link is there with tracks too, and not for a member', () => {
    render(TrackList, { tracks: [card(1)], admin: true })
    expect(screen.getByRole('link', { name: text['handover.track.manage']! })).toBeTruthy()
    cleanup()
    render(TrackList, { tracks: [card(1)], admin: false })
    expect(screen.queryByRole('link', { name: text['handover.track.manage']! })).toBeNull()
  })

  it('five hundred tracks render as five hundred cards', () => {
    render(TrackList, { tracks: Array.from({ length: 500 }, (_, i) => card(i + 1)), admin: true })
    expect(screen.getByRole('list').querySelectorAll('li')).toHaveLength(500)
  })

  it('phones: the manage link is a 44 px touch target', () => {
    const { container } = render(TrackList, { tracks: [], admin: true })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
