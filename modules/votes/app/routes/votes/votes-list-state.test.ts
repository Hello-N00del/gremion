// The /votes list and detail card, as a member reads them: the participation, one word for a closed
// poll, a filter that says what it filters (and what is pressed), no internal id, an honest type card,
// one way to start a new vote that only offers what the person may create.
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, waitFor, screen, cleanup } from '@testing-library/svelte'

vi.mock('$env/dynamic/public', () => ({ env: {} }))
vi.mock('$app/state', () => ({ page: { data: {}, url: new URL('http://localhost/votes') } }))
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(), goto: vi.fn() }))

const { default: Page } = await import('./+page.svelte')

function item(over: Record<string, unknown> = {}) {
  return {
    id: 'poll:1',
    kind: 'poll',
    lifecycle: 'open',
    title: 'Sommerfest',
    description: '',
    turnout: 0,
    quorum: 0,
    voterCount: 0,
    castVotes: 0,
    opens: '',
    closes: '',
    degraded: false,
    ...over,
  }
}

function data(votes: unknown[], over: Record<string, unknown> = {}) {
  return { votes, pollErrors: null, heliosStatus: null, electionsEnabled: false, isManager: false, retainedRecords: [], ...over } as never
}

const answer = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) })

describe('/votes list state', () => {
  const mockFetch = vi.fn()
  beforeEach(() => {
    mockFetch.mockReset()
    mockFetch.mockResolvedValue(answer({ options: [{ label: 'Ja', votes: 1 }] }))
    vi.stubGlobal('fetch', mockFetch)
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  test('the card shows the participation the poll reports', () => {
    const { container } = render(Page, { props: { data: data([item({ castVotes: 3 })]) } })
    const meta = container.querySelector('.vote-card-meta')!.textContent ?? ''
    expect(meta).toMatch(/Beteiligung\s*3/)
  })

  describe('a closed poll', () => {
    const closed = item({ lifecycle: 'closed', closes: '2026-12-03T10:00:00.000Z', castVotes: 1 })

    test('is called "Beendet" in the tab, the card and the detail, never "Geschlossen"', async () => {
      const { container } = render(Page, { props: { data: data([closed]) } })
      await fireEvent.click(screen.getByRole('button', { name: /^Beendet/ }))
      const text = container.textContent ?? ''
      expect(container.querySelectorAll('.pill').length).toBeGreaterThanOrEqual(2)
      expect([...container.querySelectorAll('.pill')].every((p) => p.textContent?.trim() === 'Beendet')).toBe(true)
      expect(text).not.toContain('Geschlossen')
    })

    test('never promises a future close ("Schließt <date>")', async () => {
      const { container } = render(Page, { props: { data: data([closed]) } })
      await fireEvent.click(screen.getByRole('button', { name: /^Beendet/ }))
      expect(container.textContent).not.toMatch(/Schlie(ß|ss)t/)
      expect(container.querySelector('.detail-foot')?.textContent).toMatch(/Beendet/)
    })

    test('a running poll still says when it closes', () => {
      const { container } = render(Page, { props: { data: data([item({ closes: '2026-12-31T10:00:00.000Z' })]) } })
      expect(container.querySelector('.detail-foot')?.textContent).toMatch(/Schließt/)
    })
  })

  describe('the filter', () => {
    test('every filter button says whether it is pressed', async () => {
      render(Page, { props: { data: data([item()]) } })
      const buttons = ['Laufend', 'Geplant', 'Beendet', 'Alle'].map((n) => screen.getByRole('button', { name: new RegExp(`^${n}`) }))
      expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false'])
      await fireEvent.click(buttons[3]!)
      expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true'])
    })

    test('an empty filter names itself and offers all polls; no detail card of a poll from another filter sits beside it', async () => {
      const { container } = render(Page, { props: { data: data([item({ lifecycle: 'closed', title: 'Altes Meinungsbild' })]) } })
      const list = container.querySelector('.votes-list')!.textContent ?? ''
      expect(list).toContain('Keine laufenden Abstimmungen')
      expect(list).not.toMatch(/Keine Abstimmungen/)
      expect(container.querySelector('.votes-detail')!.textContent).not.toContain('Altes Meinungsbild')
      await fireEvent.click(screen.getByRole('button', { name: 'Alle anzeigen' }))
      expect(container.querySelector('.votes-list')!.textContent).toContain('Altes Meinungsbild')
      expect(container.querySelector('.votes-detail')!.textContent).toContain('Altes Meinungsbild')
    })

    test('with no poll at all the list simply says there is none, without a filter hint', () => {
      const { container } = render(Page, { props: { data: data([]) } })
      expect(container.querySelector('.votes-list')!.textContent).toContain('Keine Abstimmungen')
      expect(screen.queryByRole('button', { name: 'Alle anzeigen' })).toBeNull()
    })
  })

  test('the internal id is not shown to members', () => {
    const { container } = render(Page, { props: { data: data([item()]) } })
    expect(container.textContent).not.toMatch(/ID:|poll:1/)
  })

  describe('the options of the selected poll', () => {
    test('are announced as loading until they are here, and an empty answer says there are none', async () => {
      let release: (v: unknown) => void = () => {}
      mockFetch.mockReturnValue(new Promise((r) => (release = r)))
      const { container } = render(Page, { props: { data: data([item()]) } })
      expect(container.textContent).toContain('Optionen werden geladen')
      expect(container.textContent).not.toContain('Keine Optionen vorhanden')
      release(answer({ options: [] }))
      await waitFor(() => expect(container.textContent).toContain('Keine Optionen vorhanden'))
      expect(container.textContent).not.toContain('Optionen werden geladen')
    })
  })

  describe('starting a new vote', () => {
    const buttons = (container: HTMLElement) => [...container.querySelectorAll('.head-actions .btn')].map((b) => b.textContent?.trim())

    test('there is one way in, "Neue Abstimmung"; the quick-poll button is gone', () => {
      const { container } = render(Page, { props: { data: data([], { isManager: true, electionsEnabled: true }) } })
      expect(buttons(container)).toEqual(['Neue Abstimmung'])
      expect(container.textContent).not.toMatch(/Schnellumfrage/)
    })

    test('a manager chooses between the election and the poll, and the poll card does not claim "nicht-anonym"', async () => {
      render(Page, { props: { data: data([], { isManager: true, electionsEnabled: true }) } })
      await fireEvent.click(screen.getByRole('button', { name: 'Neue Abstimmung' }))
      const dialog = screen.getByRole('dialog')
      expect(dialog.textContent).toContain('Helios-Wahl')
      expect(dialog.textContent).toContain('Nextcloud-Umfrage')
      expect(dialog.textContent).not.toMatch(/nicht-anonym/)
      expect(dialog.textContent).toMatch(/wahlweise anonym/)
    })

    test('a member, who may start neither an election nor a poll, gets no button and no promise in the dialog', () => {
      const { container } = render(Page, { props: { data: data([], { isManager: false, electionsEnabled: true }) } })
      expect(buttons(container)).toEqual([])
      expect(screen.queryByRole('button', { name: 'Neue Abstimmung' })).toBeNull()
    })

    test('the dialog names the roles the server lets create (council admins and IT admins), not Vorstand or Wahlausschuss', async () => {
      render(Page, { props: { data: data([], { isManager: true, electionsEnabled: true }) } })
      await fireEvent.click(screen.getByRole('button', { name: 'Neue Abstimmung' }))
      const foot = screen.getByRole('dialog').querySelector('.dialog-foot')!.textContent ?? ''
      expect(foot).not.toMatch(/Wahlausschuss|Vorstand|jedes Mitglied/)
      expect(foot).toMatch(/Verwaltung des Gremiums/)
    })

    test('with elections off a member has nothing to start, so no button; a manager opens the poll form directly', async () => {
      const member = render(Page, { props: { data: data([], { isManager: false, electionsEnabled: false }) } })
      expect(buttons(member.container)).toEqual([])
      member.unmount()
      const manager = render(Page, { props: { data: data([], { isManager: true, electionsEnabled: false }) } })
      await fireEvent.click(screen.getByRole('button', { name: 'Neue Abstimmung' }))
      expect(screen.queryByText('Welche Art?')).toBeNull()
      expect(manager.container.ownerDocument.body.textContent).toContain('Neue Umfrage erstellen')
    })
  })
})
