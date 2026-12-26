// What the register page shows: a passed resolution stands out, one that was not passed reads as not passed (lighter and
// in words), and the search is a plain GET form that works through the address.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/svelte'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('$app/state', () => ({ page: { data: {} } }))
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }))

import Page from './+page.svelte'

function entry(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    nr: `B-2026-${id}`,
    outcome: 'passed',
    result: 'passed',
    text: `Beschluss ${id}`,
    votesYes: 5,
    votesNo: 1,
    votesAbstain: 0,
    adoptionMode: 'tally',
    meetingDate: '2026-03-01',
    protocolId: 'p-1',
    protocolTitle: 'Sitzung im März',
    committeeId: 'u-1',
    committeeName: 'Plenum',
    openChallengeCount: 0,
    ...over,
  }
}

const ENTRIES = [
  entry('passed'),
  entry('rejected', { outcome: 'rejected', result: 'rejected', votesYes: 1, votesNo: 5 }),
  entry('withdrawn', { outcome: 'withdrawn', result: 'withdrawn', votesYes: 0, votesNo: 0 }),
  entry('untallied', { outcome: 'untallied', result: 'rejected', votesYes: 0, votesNo: 0 }),
]

function show(over: Record<string, unknown> = {}) {
  const data = {
    beschluesse: ENTRIES,
    found: ENTRIES.length,
    available: ENTRIES.length,
    page: 1,
    pages: 1,
    filters: { q: '', committee: '', result: '', year: '' },
    committees: [{ id: 'u-1', name: 'Plenum' }],
    years: ['2026'],
    hasUntallied: true,
    hasMemberRole: true,
    isAdmin: false,
    challenges: [],
    beschluesseUnavailable: false,
    challengesUnavailable: false,
    ...over,
  }
  return render(Page, { props: { data } as never })
}

const rowOf = (text: string) => screen.getByText(text).closest('tr')!

describe('passed and not passed look and read differently', () => {
  it.each([
    ['passed', '✓ Angenommen', 'res-passed'],
    ['rejected', '✗ Abgelehnt', 'res-not-passed'],
    ['withdrawn', '— Zurückgezogen', 'res-not-passed'],
    ['untallied', 'keine Abstimmung', 'res-not-passed'],
  ])('%s: the word %s and the look %s', (id, word, look) => {
    show()
    const row = rowOf(`Beschluss ${id}`)
    expect(within(row).getByText(word)).toBeTruthy()
    expect([...row.classList]).toContain(look)
  })

  it('a resolution nobody voted on shows no count and does not read as rejected', () => {
    show()
    const row = rowOf('Beschluss untallied')
    expect(row.textContent).not.toContain('0:0:0')
    expect(row.textContent).not.toContain('Abgelehnt')
  })

  it('a rejected resolution nobody objected to is not called unanimous', () => {
    show({ beschluesse: [entry('rejected', { outcome: 'rejected', result: 'rejected', votesYes: 6, votesNo: 0 })] })
    expect(rowOf('Beschluss rejected').textContent).not.toContain('einstimmig')
  })

  it('only a passed resolution can be contested, as the server does', () => {
    show()
    const contest = (id: string) => within(rowOf(`Beschluss ${id}`)).queryByRole('button', { name: 'Anfechten' })
    expect(contest('passed')).toBeTruthy()
    for (const id of ['rejected', 'withdrawn', 'untallied']) expect(contest(id)).toBeNull()
  })

  it('a guest is not offered to contest, and still sees that an objection is open', () => {
    show({ hasMemberRole: false, beschluesse: [entry('open', { openChallengeCount: 1 }), entry('quiet')] })
    expect(screen.queryByRole('button', { name: 'Anfechten' })).toBeNull()
    expect(within(rowOf('Beschluss open')).getByText('Einspruch offen')).toBeTruthy()
    // The column is not left empty: on a phone it would be a name without a value.
    const cell = rowOf('Beschluss quiet').querySelector('td[data-label="Einspruch"]')!
    expect(cell.textContent?.trim()).toBe('—')
  })

  it('every entry links to its minutes for a viewer who may open them, and to nothing else', () => {
    show()
    const links = screen.getAllByRole('link', { name: 'Sitzung im März' })
    expect(links).toHaveLength(4)
    expect(links[0]!.getAttribute('href')).toBe('/members/committees/u-1/protokolle/p-1')
  })

  it('shows the title of the minutes without a link to a guest', () => {
    show({ hasMemberRole: false })
    expect(screen.queryByRole('link', { name: 'Sitzung im März' })).toBeNull()
    expect(screen.getAllByText('Sitzung im März')).toHaveLength(4)
  })
})

describe('the search', () => {
  it('is a GET form with a labelled field for each part, filled from the address', () => {
    show({ filters: { q: 'Haushalt', committee: 'u-1', result: 'rejected', year: '2026' } })
    const form = screen.getByRole('search')
    expect(form.getAttribute('method')?.toLowerCase()).toBe('get')
    const value = (label: string, name: string) => {
      const field = within(form).getByLabelText(label) as HTMLInputElement
      expect(field.getAttribute('name')).toBe(name)
      return field.value
    }
    expect(value('Suchbegriff', 'q')).toBe('Haushalt')
    expect(value('Gremium', 'committee')).toBe('u-1')
    expect(value('Ergebnis', 'result')).toBe('rejected')
    expect(value('Jahr', 'year')).toBe('2026')
    expect(within(form).getByRole('button', { name: 'Suchen' }).getAttribute('type')).toBe('submit')
  })

  it('a value the lists do not hold is shown as unknown, not as "all"', () => {
    show({ beschluesse: [], found: 0, filters: { q: '', committee: 'u-other', result: '', year: '' } })
    const field = screen.getByLabelText('Gremium') as HTMLSelectElement
    expect(field.value).toBe('u-other')
    expect(field.selectedOptions[0]!.textContent?.trim()).toBe('Unbekannt')
  })

  it('announces how many were found', () => {
    show()
    expect(screen.getByRole('status').textContent?.trim()).toBe('4 Beschlüsse gefunden')
  })

  it('counts one in the singular', () => {
    show({ beschluesse: [ENTRIES[0]], found: 1 })
    expect(screen.getByRole('status').textContent?.trim()).toBe('1 Beschluss gefunden')
  })
})

describe('empty, nothing found and not loaded read differently', () => {
  it('no resolutions yet', () => {
    const { container } = show({ beschluesse: [], found: 0, available: 0 })
    expect(container.textContent).toContain('Noch keine Beschlüsse')
    expect(container.textContent).not.toContain('Keine Treffer')
    expect(screen.queryByRole('search')).toBeNull()
  })

  it('a search without hits offers to reset it', () => {
    const { container } = show({ beschluesse: [], found: 0, filters: { q: 'xyz', committee: '', result: '', year: '' } })
    expect(container.textContent).toContain('Keine Treffer')
    expect(container.textContent).not.toContain('Noch keine Beschlüsse')
    expect(screen.getByRole('link', { name: 'Suche zurücksetzen' }).getAttribute('href')).toBe('/beschluesse')
  })

  it('the register could not be loaded', () => {
    const { container } = show({ beschluesse: [], found: 0, available: 0, beschluesseUnavailable: true })
    expect(screen.getByRole('alert').textContent).toContain('konnten nicht geladen werden')
    expect(container.textContent).not.toContain('Keine Treffer')
    expect(container.textContent).not.toContain('Noch keine Beschlüsse')
  })
})

describe('open objections for an administrator', () => {
  const admin = { isAdmin: true, found: 120, available: 120, pages: 3 }

  it('page 1 says how many there are and links to them', () => {
    const { container } = show({ ...admin, objectionsNotice: 3 })
    expect(container.textContent).toContain('Offene Einsprüche: 3')
    const link = screen.getByRole('link', { name: 'Beschlüsse mit offenem Einspruch anzeigen' })
    expect(link.getAttribute('href')).toBe('/beschluesse?objections=open')
  })

  it('says nothing when the server counts nothing', () => {
    const { container } = show({ ...admin, objectionsNotice: 0 })
    expect(container.textContent).not.toContain('Offene Einsprüche')
    expect(screen.queryByRole('link', { name: 'Beschlüsse mit offenem Einspruch anzeigen' })).toBeNull()
  })

  it('the filtered list says so, keeps the filter in the search and the pages, and leads back', () => {
    const { container } = show({ ...admin, filters: { q: '', committee: '', result: '', year: '', objections: 'open' } })
    expect(container.textContent).toContain('Nur Beschlüsse mit offenem Einspruch.')
    expect(screen.getByRole('link', { name: 'Alle Beschlüsse anzeigen' }).getAttribute('href')).toBe('/beschluesse')
    const form = screen.getByRole('search')
    expect(form.querySelector<HTMLInputElement>('input[type="hidden"][name="objections"]')?.value).toBe('open')
    const pager = screen.getByRole('navigation', { name: 'Seiten' })
    expect(within(pager).getByRole('link', { name: 'Nächste Seite' }).getAttribute('href')).toBe('?objections=open&page=2')
  })

  it('without the filter the search carries none', () => {
    show()
    expect(screen.getByRole('search').querySelector('input[name="objections"]')).toBeNull()
  })
})

describe('pages', () => {
  it('link to the neighbouring pages and keep the search', () => {
    show({ found: 120, page: 2, pages: 3, filters: { q: 'a b', committee: 'u-1', result: '', year: '' } })
    const pager = screen.getByRole('navigation', { name: 'Seiten' })
    expect(pager.textContent).toContain('Seite 2 von 3')
    expect(within(pager).getByRole('link', { name: 'Vorherige Seite' }).getAttribute('href')).toBe('?q=a+b&committee=u-1&page=1')
    expect(within(pager).getByRole('link', { name: 'Nächste Seite' }).getAttribute('href')).toBe('?q=a+b&committee=u-1&page=3')
  })

  it('are not shown for one page', () => {
    show()
    expect(screen.queryByRole('navigation', { name: 'Seiten' })).toBeNull()
  })
})

// The colour of a resolution that was not passed is --ink-muted. Measured against the backgrounds it stands on (the card
// is --surface, the pills and the head row --surface-2): light 5.57 and 5.01, dark 5.19 and 4.82. --ink-faint would not
// do (2.49 to 2.95). The colour-blind modes change neither token.
describe('the faded colour can still be read', () => {
  const here = join(__dirname)
  const css = readFileSync(join(here, '..', '..', 'app.css'), 'utf8').replace(/\r\n/g, '\n')
  const source = readFileSync(join(here, '+page.svelte'), 'utf8').replace(/\r\n/g, '\n')

  const block = (selector: RegExp) => css.match(selector)?.[1] ?? ''
  const themes = { light: block(/:root\s*\{([\s\S]*?)\n\}/), dark: block(/\n\.dark\s*\{([\s\S]*?)\n\}/) }
  const hex = (theme: string, name: string) => {
    const found = theme.match(new RegExp(`${name}:\\s*#([0-9a-f]{6});`, 'i'))
    if (!found) throw new Error(`no hex value for ${name}`)
    return parseInt(found[1]!, 16)
  }
  const luminance = (n: number) =>
    [n >> 16, (n >> 8) & 255, n & 255]
      .map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0)
  const contrast = (a: number, b: number) => {
    const [lo, hi] = [luminance(a), luminance(b)].sort((x, y) => x - y)
    return (hi! + 0.05) / (lo! + 0.05)
  }

  it.each(['light', 'dark'] as const)('%s: 4.5:1 on the card and on the pills', (name) => {
    for (const surface of ['--surface', '--surface-2']) {
      expect(contrast(hex(themes[name], '--ink-muted'), hex(themes[name], surface)), `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('no colour-blind mode changes the tokens the two looks use', () => {
    const modes = [...css.matchAll(/(?:^|\n)html\.cb-[^{]*\{([^}]*)\}/g)].map((m) => m[1]!)
    expect(modes.length).toBeGreaterThan(0)
    for (const declarations of modes) expect(declarations).not.toMatch(/--(ink|ink-muted|surface|surface-2):/)
  })

  const rule = (selector: string) => {
    const found = source.match(new RegExp(`\\n\\s*${selector.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`))
    if (!found) throw new Error(`no rule ${selector}`)
    return found[1]!
  }

  it('passed is bold in the full text colour, not passed is normal in the faded one', () => {
    expect(rule('.res-passed .res-text')).toMatch(/color:\s*var\(--ink\);/)
    expect(rule('.res-passed .res-text')).toMatch(/font-weight:\s*700;/)
    expect(rule('.res-not-passed')).toMatch(/color:\s*var\(--ink-muted\);/)
    expect(rule('.res-not-passed .res-text')).toMatch(/font-weight:\s*400;/)
  })

  it('no row is faded by opacity', () => {
    expect(source.slice(source.indexOf('<style>'))).not.toMatch(/opacity\s*:/)
  })
})
