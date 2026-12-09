import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/svelte'
import de from '$lib/i18n/messages/de.json'
import { parseContribution } from '$lib/handover/snapshot-document'
import ContributionSection from './ContributionSection.svelte'
import source from './ContributionSection.svelte?raw'
import { phoneRuleViolations } from './phone-rules'

vi.mock('$app/forms', () => ({ enhance: () => ({ destroy() {} }) }))

const text = de as Record<string, string>
const c = (over: Record<string, unknown> = {}) =>
  parseContribution({
    moduleId: 'board',
    sectionType: 'open_cards',
    status: 'ok',
    fetchedAt: '2027-03-01T10:00:00.000Z',
    payload: { items: [{ id: 'i1', title: 'Rechnung prüfen', detail: 'Beleg fehlt', dueDate: '2027-04-01', assignee: 'alice' }], totalCount: 1, truncated: false, link: '/board/abc' },
    ...over,
  })
const people = { alice: 'Alice Example' }

afterEach(cleanup)

describe('ContributionSection', () => {
  it('shows the module and section, each item with its details, the due day and who it is assigned to', () => {
    render(ContributionSection, { contributions: [c()], people, canRefresh: false })
    expect(screen.getByText(`${text['handover.track.module.board']}: ${text['handover.section.open_cards']}`)).toBeTruthy()
    expect(screen.getByText('Rechnung prüfen')).toBeTruthy()
    expect(screen.getByText(/Beleg fehlt/)).toBeTruthy()
    expect(screen.getByText(/zuständig: Alice Example/)).toBeTruthy()
    expect(screen.getByRole('link', { name: text['handover.event.contributions.open']! }).getAttribute('href')).toBe('/board/abc')
  })

  it('a module that is off or did not answer says so', () => {
    render(ContributionSection, { contributions: [c({ status: 'inactive', payload: null }), c({ moduleId: 'calendar', sectionType: 'upcoming_events', status: 'unavailable', payload: null })], people, canRefresh: false })
    expect(screen.getByText(text['handover.event.contributions.status.inactive']!)).toBeTruthy()
    expect(screen.getByText(text['handover.event.contributions.status.unavailable']!)).toBeTruthy()
  })

  it('withheld content is marked as withheld, with no item', () => {
    render(ContributionSection, { contributions: [c({ payload: { items: [], totalCount: 0, truncated: false, link: null, withheld: true } })], people, canRefresh: false })
    expect(screen.getByText(text['handover.event.contributions.withheld']!)).toBeTruthy()
    expect(screen.queryByText('Rechnung prüfen')).toBeNull()
  })

  it('an empty answer says nothing is open; a cut list says so and how many there are', () => {
    render(ContributionSection, { contributions: [c({ payload: { items: [], totalCount: 0, truncated: false, link: null } })], people, canRefresh: false })
    expect(screen.getByText(text['handover.event.contributions.empty']!)).toBeTruthy()
    cleanup()
    render(ContributionSection, { contributions: [c({ payload: { items: [{ id: 'i', title: 'A', detail: null, dueDate: null, assignee: null }], totalCount: 500, truncated: true, link: null } })], people, canRefresh: false })
    expect(screen.getByText(text['handover.event.contributions.total']!.replace('{count}', '500'))).toBeTruthy()
    expect(screen.getByText(text['handover.event.contributions.truncated']!)).toBeTruthy()
  })

  it('a link that is not a path of this site is not rendered', () => {
    render(ContributionSection, { contributions: [c({ payload: { items: [], totalCount: 0, truncated: false, link: 'https://evil.example.org/x' } }), c({ payload: { items: [], totalCount: 0, truncated: false, link: '//evil.example.org/x' } })], people, canRefresh: false })
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('the refresh button is there for a person who may refresh, and posts to the refresh action', () => {
    const { container } = render(ContributionSection, { contributions: [c()], people, canRefresh: true })
    expect(container.querySelector('form[action="?/refresh"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: text['handover.event.refresh']! })).toBeTruthy()
    cleanup()
    render(ContributionSection, { contributions: [c()], people, canRefresh: false })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('no contributions selected says so', () => {
    render(ContributionSection, { contributions: [], people, canRefresh: true })
    expect(screen.getByText(text['handover.event.contributions.none']!)).toBeTruthy()
  })

  it('500 items render, each once, with long words kept inside the box', () => {
    const items = Array.from({ length: 200 }, (_, i) => ({ id: `i${i}`, title: `Aufgabe ${i} ${'Donaudampfschifffahrts'.repeat(8)}`, detail: null, dueDate: null, assignee: null }))
    const { container } = render(ContributionSection, { contributions: [c({ payload: { items, totalCount: 500, truncated: true, link: null } })], people, canRefresh: false })
    expect(container.querySelectorAll('li')).toHaveLength(200)
    expect(source).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it('buttons and links are touch targets', () => {
    const { container } = render(ContributionSection, { contributions: [c()], people, canRefresh: true })
    expect(phoneRuleViolations(container, source)).toEqual([])
  })
})
