import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import ProposalBadge from './ProposalBadge.svelte'
import source from './ProposalBadge.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

const text = de as Record<string, string>

afterEach(cleanup)

describe('ProposalBadge', () => {
  it('shows the count of upcoming turnovers to an admin, as a link to the start screen', () => {
    render(ProposalBadge, { admin: true, count: 3 })
    expect(screen.getByText(text['handover.event.proposals.badge']!.replace('{count}', '3'))).toBeTruthy()
    expect(screen.getByRole('link', { name: text['handover.event.proposals.start']! }).getAttribute('href')).toBe('/handover/events/new')
  })

  it('shows nothing at all to somebody who is not an admin, whatever the count', () => {
    const { container } = render(ProposalBadge, { admin: false, count: 5 })
    expect(container.textContent?.trim()).toBe('')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('an admin with no upcoming turnover still gets the link to start one by hand, without a badge', () => {
    render(ProposalBadge, { admin: true, count: 0 })
    expect(screen.queryByText(/Anstehende Amtswechsel/)).toBeNull()
    expect(screen.getByRole('link', { name: text['handover.event.proposals.start']! })).toBeTruthy()
  })

  it('a proposals read that failed is said, not shown as none', () => {
    render(ProposalBadge, { admin: true, count: null })
    expect(screen.getByRole('status').textContent).toBe(text['handover.event.proposals.unavailable'])
    expect(screen.queryByText(/Anstehende Amtswechsel: 0/)).toBeNull()
  })

  it('the link is a touch target', () => {
    const { container } = render(ProposalBadge, { admin: true, count: 2 })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
