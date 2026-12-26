// The central minutes list names all three states: a record handed in for the
// second person's approval ('submitted') reads "Eingereicht", not "Entwurf".
import { describe, test, expect } from 'vitest'
import { render } from '@testing-library/svelte'
import Page from './+page.svelte'

function protocol(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'protocol-1',
    title: 'Sitzung 01.02.',
    meetingDate: '2026-12-03',
    status: 'draft',
    committeeId: 'committee-1',
    committeeName: 'Beispielrat',
    attended: 3,
    total: 5,
    tops: 2,
    ...over,
  }
}

function mount(data: Record<string, unknown>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return render(Page, { props: { data } as any })
}

describe('/protokolle status and link wording', () => {
  test('a submitted record shows "Eingereicht" and an explicit "Öffnen" link', () => {
    const { queryByText, getByText } = mount({ protocols: [protocol({ status: 'submitted' })], isAdmin: true })
    expect(queryByText('Eingereicht')).not.toBeNull()
    expect(queryByText('Entwurf')).toBeNull()
    expect(getByText('Öffnen').getAttribute('aria-label')).toBe('Öffnen — Sitzung 01.02.')
  })

  test('a draft shows "Entwurf" with "Bearbeiten"; a published record shows "Final" with "Öffnen"', () => {
    const draft = mount({ protocols: [protocol()], isAdmin: true })
    expect(draft.queryByText('Entwurf')).not.toBeNull()
    expect(draft.queryByText('Bearbeiten')).not.toBeNull()
    draft.unmount()
    const published = mount({ protocols: [protocol({ status: 'published' })], isAdmin: true })
    expect(published.queryByText('Final')).not.toBeNull()
    expect(published.queryByText('Öffnen')).not.toBeNull()
  })

  test('the count column is named for what it counts', () => {
    const { container, queryByText } = mount({ protocols: [protocol()], isAdmin: false })
    expect(queryByText('TOPs')).toBeNull()
    expect(queryByText('Beschlüsse & Aufgaben')).not.toBeNull()
    expect(container.textContent).toContain('2 Beschlüsse und Aufgaben')
  })

  test('the screen-reader count uses the singular for exactly one', () => {
    const one = mount({ protocols: [protocol({ tops: 1 })], isAdmin: false })
    expect(one.container.textContent).toContain('1 Beschluss oder Aufgabe')
    expect(one.container.textContent).not.toContain('1 Beschlüsse')
    one.unmount()
    const none = mount({ protocols: [protocol({ tops: 0 })], isAdmin: false })
    expect(none.container.textContent).toContain('0 Beschlüsse und Aufgaben')
  })

  test('the subtitle names the three states, not the old two', () => {
    const { container } = mount({ protocols: [protocol()], isAdmin: false })
    const sub = container.querySelector('.page-sub')?.textContent ?? ''
    expect(sub).toContain('Entwurf')
    expect(sub).toContain('eingereicht')
    expect(sub).toContain('final')
    expect(sub).not.toContain('finalisiert')
  })

  test('the subtitle does not promise drafts to everybody', () => {
    const { container } = mount({ protocols: [protocol()], isAdmin: false })
    expect(container.querySelector('.page-sub')?.textContent ?? '').toContain(
      'Entwürfe und eingereichte Protokolle sehen nur die Mitglieder des Gremiums und die Administration.',
    )
  })
})
