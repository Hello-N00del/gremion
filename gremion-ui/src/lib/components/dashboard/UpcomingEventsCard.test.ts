import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import UpcomingEventsCard from './UpcomingEventsCard.svelte'
import type { Upcoming } from './types'

// The member card "Deine Woche" shows the week list the loader cut at seven days; the staff card "Anstehend"
// keeps the 30-day preview. Each has an empty text that names its own span.
const ev = (id: string, startIso: string): Upcoming => ({ id, startIso, title: id, where: '', mine: true, hue: 0 })
const inThreeDays = ev('Sitzung in 3 Tagen', '2026-12-12T10:00:00Z')
const inEightDays = ev('Sitzung in 8 Tagen', '2026-12-17T10:00:00Z')

afterEach(() => cleanup())

describe('UpcomingEventsCard', () => {
  it('member: lists the week list, not the 30-day preview', () => {
    render(UpcomingEventsCard, { props: { isMember: true, upcoming: [inThreeDays, inEightDays], week: [inThreeDays] } })
    expect(screen.getByRole('heading', { name: 'Deine Woche' })).toBeTruthy()
    expect(screen.queryByText('Sitzung in 3 Tagen')).toBeTruthy()
    expect(screen.queryByText('Sitzung in 8 Tagen')).toBeNull()
  })

  it('member: an empty week says seven days, not thirty', () => {
    render(UpcomingEventsCard, { props: { isMember: true, upcoming: [inEightDays], week: [] } })
    expect(screen.getByText('Keine Termine in den nächsten 7 Tagen.')).toBeTruthy()
    expect(screen.queryByText(/30 Tagen/)).toBeNull()
  })

  it('staff: keeps the 30-day preview and its empty text', () => {
    render(UpcomingEventsCard, { props: { isMember: false, upcoming: [inThreeDays, inEightDays], week: [inThreeDays] } })
    expect(screen.getByRole('heading', { name: 'Anstehend' })).toBeTruthy()
    expect(screen.queryByText('Sitzung in 8 Tagen')).toBeTruthy()
    cleanup()
    render(UpcomingEventsCard, { props: { isMember: false, upcoming: [], week: [] } })
    expect(screen.getByText('Keine anstehenden Termine in den nächsten 30 Tagen.')).toBeTruthy()
  })
})
