// The state of a term in words and with a sign: active, in grace (an admin can end it now), ended, or not yet begun.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/svelte'
import TermBadge from './TermBadge.svelte'
import { termState } from './term-state'

const day = (offset: number): string => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

describe('TermBadge', () => {
  it('planned end three days ago with 14 grace days: in grace, with an end-now button for who may', async () => {
    const onEndNow = vi.fn()
    render(TermBadge, { props: { plannedEndOn: day(-3), graceDays: 14, onEndNow, name: 'Vorsitz' } })
    expect(screen.getByText('Nachlaufzeit')).toBeTruthy()
    await fireEvent.click(screen.getByRole('button', { name: 'Jetzt beenden: Vorsitz' }))
    expect(onEndNow).toHaveBeenCalledTimes(1)
  })

  it('in grace without a way to end it shows no button', () => {
    render(TermBadge, { props: { plannedEndOn: day(-3), graceDays: 14 } })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('planned end twenty days ago with 14 grace days: ended, nothing to end', () => {
    render(TermBadge, { props: { plannedEndOn: day(-20), graceDays: 14, onEndNow: vi.fn() } })
    expect(screen.getByText('Beendet')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('running and not yet begun terms say so', () => {
    render(TermBadge, { props: { plannedEndOn: day(30), graceDays: 14 } })
    expect(screen.getByText('Aktiv')).toBeTruthy()
    render(TermBadge, { props: { startsOn: day(2), graceDays: 14, live: false } })
    expect(screen.getByText('Noch nicht begonnen')).toBeTruthy()
  })

  it('every state carries a sign beside the word', () => {
    for (const end of [day(30), day(-3), day(-20)]) {
      const view = render(TermBadge, { props: { plannedEndOn: end, graceDays: 14 } })
      expect(view.container.querySelector('.pill svg')).toBeTruthy()
      view.unmount()
    }
  })

  it('the last grace day still counts, the day after does not; an end that took effect today is over', () => {
    expect(termState({ plannedEndOn: day(-14), graceDays: 14 })).toBe('grace')
    expect(termState({ plannedEndOn: day(-15), graceDays: 14 })).toBe('ended')
    expect(termState({ plannedEndOn: day(0), graceDays: 14 })).toBe('active')
    expect(termState({ endedOn: day(0), graceDays: 14, live: false })).toBe('ended')
    expect(termState({ endedOn: day(0), graceDays: 14, live: true })).toBe('active')
  })
})
