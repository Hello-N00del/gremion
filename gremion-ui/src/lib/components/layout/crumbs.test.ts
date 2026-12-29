// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { committeesTerm, crumbsFor, type CrumbInput } from './crumbs'

const UUID = '0b0f6c1e-6d0a-4f0e-9a43-0f7f6f1f2a10'

const names = (input: CrumbInput) => crumbsFor(input).map((crumb) => crumb.name)

describe('crumbsFor: the section names in the top bar', () => {
  it('names route folders in German', () => {
    expect(names({ pathname: '/tasks', routeId: '/tasks' })).toEqual(['Aufgaben'])
    expect(names({ pathname: '/content/lists', routeId: '/content/lists' })).toEqual(['Inhalte', 'Verteilerlisten'])
    expect(names({ pathname: '/systemstatus', routeId: '/systemstatus' })).toEqual(['Systemstatus'])
  })

  it('never shows the raw id of a page that names nothing itself', () => {
    expect(names({ pathname: '/polls/1', routeId: '/polls/[id]', params: { id: '1' } })).toEqual(['Umfragen'])
    expect(
      names({ pathname: `/content/${UUID}/edit`, routeId: '/content/[id]/edit', params: { id: UUID } }),
    ).toEqual(['Inhalte', 'Bearbeiten'])
    expect(
      names({
        pathname: `/members/committees/${UUID}/protokolle/42`,
        routeId: '/members/committees/[id]/protokolle/[protocolId]',
        params: { id: UUID, protocolId: '42' },
      }),
    ).toEqual(['Mitglieder', 'Gremien', 'Protokolle'])
  })

  it('shows the name a page supplies for its id, and drops a segment set to null', () => {
    expect(
      names({
        pathname: `/members/committees/${UUID}/protokolle/42`,
        routeId: '/members/committees/[id]/protokolle/[protocolId]',
        params: { id: UUID, protocolId: '42' },
        overrides: { committees: null, [UUID]: 'Finanzausschuss', '42': 'Sitzung vom 3. Mai' },
      }),
    ).toEqual(['Mitglieder', 'Finanzausschuss', 'Protokolle', 'Sitzung vom 3. Mai'])
  })

  it('keeps the label of a parameter that is a known section', () => {
    expect(
      names({ pathname: '/settings/loeschfristen', routeId: '/settings/[section]', params: { section: 'loeschfristen' } }),
    ).toEqual(['Einstellungen', 'Löschfristen'])
  })

  it('keeps folder names of a rest parameter, decoded', () => {
    expect(
      names({
        pathname: '/files/Sitzungen%202026/Mai',
        routeId: '/files/[...path]',
        params: { path: 'Sitzungen 2026/Mai' },
      }),
    ).toEqual(['Dokumente', 'Sitzungen 2026', 'Mai'])
    // One folder deep the value has no slash; it is still a folder name, not an id.
    expect(names({ pathname: '/files/Mai', routeId: '/files/[...path]', params: { path: 'Mai' } })).toEqual([
      'Dokumente',
      'Mai',
    ])
  })

  it('drops an id that needs URL encoding', () => {
    expect(
      names({ pathname: '/files/groups/a%20b', routeId: '/files/groups/[group]', params: { group: 'a b' } }),
    ).toEqual(['Dokumente', 'Gruppen'])
  })

  it('re-terms the committees folder per tenant', () => {
    expect(names({ pathname: '/committees', routeId: '/committees', terms: { gremien: 'Ausschüsse' } })).toEqual([
      'Ausschüsse',
    ])
    expect(names({ pathname: '/committees', routeId: '/committees' })).toEqual(['Gremien'])
  })

  it("names the customer's own word for committees, or none, for the places that fall back to their own wording", () => {
    expect(committeesTerm({ gremien: 'Ausschüsse' })).toBe('Ausschüsse')
    expect(committeesTerm({})).toBeNull()
    expect(committeesTerm(undefined)).toBeNull()
  })

  it('finds a folder name override whichever way the segment is escaped', () => {
    // The mount point carries the customer key; the server keyed the plain name by the segment as
    // it received it (uppercase escapes), the file browser navigates with lowercase escapes.
    const overrides = { '%5BBeispiel%5D%20Gruppe%20(0123abcdef)': '[Beispiel] Gruppe' }
    const params = { path: '[Beispiel] Gruppe (0123abcdef)' }
    for (const seg of ['%5BBeispiel%5D%20Gruppe%20(0123abcdef)', '%5bBeispiel%5d%20Gruppe%20(0123abcdef)', '[Beispiel]%20Gruppe%20(0123abcdef)']) {
      expect(names({ pathname: `/files/${seg}`, routeId: '/files/[...path]', params, overrides })).toEqual([
        'Dokumente',
        '[Beispiel] Gruppe',
      ])
    }
  })

  it('an exact key still wins, and a null override still drops the segment', () => {
    expect(names({ pathname: '/committees', routeId: '/committees', overrides: { committees: null } })).toEqual([])
    expect(
      names({ pathname: '/files/a%2Fb', routeId: null, overrides: { 'a%2Fb': 'Genau', 'a/b': 'Entschluesselt' } }),
    ).toEqual(['Dokumente', 'Genau'])
  })

  it('does not throw on a malformed escape and shows an unmatched path as typed', () => {
    expect(names({ pathname: '/nirgendwo/%E0%A4%A', routeId: null })).toEqual(['nirgendwo', '%E0%A4%A'])
  })
})

describe('crumbsFor: where each name leads', () => {
  const led = (input: CrumbInput) => crumbsFor(input).map((crumb) => [crumb.name, crumb.href])

  it('leads from a committee page back to the members, past the folder that has no name of its own', () => {
    expect(
      led({
        pathname: `/members/committees/${UUID}`,
        routeId: '/members/committees/[id]',
        params: { id: UUID },
        overrides: { committees: null, [UUID]: 'Finanzausschuss' },
        pages: ['/members'],
      }),
    ).toEqual([
      ['Mitglieder', '/members'],
      ['Finanzausschuss', null],
    ])
  })

  it('keeps a dropped segment in the address of a later name', () => {
    const page = `/members/committees/${UUID}`
    expect(
      led({
        pathname: `${page}/protokolle/new`,
        routeId: '/members/committees/[id]/protokolle/new',
        params: { id: UUID },
        overrides: { committees: null, [UUID]: 'Finanzausschuss' },
        pages: ['/members', page, `${page}/protokolle`],
      }),
    ).toEqual([
      ['Mitglieder', '/members'],
      ['Finanzausschuss', page],
      ['Protokolle', `${page}/protokolle`],
      ['Neu', null],
    ])
  })

  it('keeps the escapes of a folder address as the path has them', () => {
    expect(
      led({
        pathname: '/files/Sitzungen%202026/%5bAlt%5d/Mai',
        routeId: '/files/[...path]',
        params: { path: 'Sitzungen 2026/[Alt]/Mai' },
        pages: ['/files', '/files/Sitzungen%202026', '/files/Sitzungen%202026/%5bAlt%5d'],
      }),
    ).toEqual([
      ['Dokumente', '/files'],
      ['Sitzungen 2026', '/files/Sitzungen%202026'],
      ['[Alt]', '/files/Sitzungen%202026/%5bAlt%5d'],
      ['Mai', null],
    ])
  })

  it('matches an address whatever the spelling of its escapes, and keeps the spelling of the path', () => {
    const input = { pathname: '/files/%5bAlt%5d/x/Mai', routeId: '/files/[...path]' }
    expect(led({ ...input, pages: ['/files/%5BAlt%5D', '/files/%5BAlt%5D/x'] })).toEqual([
      ['Dokumente', null],
      ['[Alt]', '/files/%5bAlt%5d'],
      ['x', '/files/%5bAlt%5d/x'],
      ['Mai', null],
    ])
    expect(led({ ...input, links: { '/files/%5BAlt%5D': '/elsewhere' } })[1]).toEqual(['[Alt]', '/elsewhere'])
    // An escaped slash is part of one name, not the step between two.
    expect(led({ pathname: '/files/a%2Fb/c', routeId: '/files/[...path]', pages: ['/files/a/b'] })[1]).toEqual(['a/b', null])
  })

  it('leads from a settings section to the settings', () => {
    expect(
      led({ pathname: '/settings/profil', routeId: '/settings/[section]', params: { section: 'profil' }, pages: ['/settings'] }),
    ).toEqual([
      ['Einstellungen', '/settings'],
      ['Profil', null],
    ])
  })

  it('takes the address a page says over the path, and null as no link', () => {
    expect(
      led({
        pathname: '/polls/7',
        routeId: '/polls/[id]',
        params: { id: '7' },
        overrides: { polls: 'Abstimmungen', '7': 'Sommerfest' },
        links: { '/polls': '/votes' },
      }),
    ).toEqual([
      ['Abstimmungen', '/votes'],
      ['Sommerfest', null],
    ])
    expect(led({ pathname: '/files/a/b', routeId: '/files/[...path]', pages: ['/files', '/files/a'], links: { '/files/a': null } })).toEqual([
      ['Dokumente', '/files'],
      ['a', null],
      ['b', null],
    ])
  })

  it('leaves a name as text when the address is not among the pages', () => {
    expect(led({ pathname: '/content/lists', routeId: '/content/lists' })).toEqual([
      ['Inhalte', null],
      ['Verteilerlisten', null],
    ])
  })

  it('never links the page itself, not even when its own address is named or said', () => {
    const own = '/content/lists'
    const crumbs = crumbsFor({
      pathname: own,
      routeId: own,
      pages: ['/content', own],
      links: { [own]: own },
    })
    expect(crumbs.at(-1)).toMatchObject({ href: null, current: true })
    expect(crumbs[0]).toMatchObject({ href: '/content', current: false })
  })

  it('marks the name of the page itself, and none when the page has no name of its own', () => {
    expect(crumbsFor({ pathname: '/content/lists', routeId: '/content/lists' }).map((c) => c.current)).toEqual([false, true])
    // The minutes have no name: the list of minutes before them is another page and stays a link.
    const page = `/members/committees/${UUID}`
    const crumbs = crumbsFor({
      pathname: `${page}/protokolle/42`,
      routeId: '/members/committees/[id]/protokolle/[protocolId]',
      params: { id: UUID, protocolId: '42' },
      pages: ['/members', page, `${page}/protokolle`],
    })
    expect(crumbs.at(-1)).toEqual({ name: 'Protokolle', href: `${page}/protokolle`, current: false })
    expect(crumbs.some((c) => c.current)).toBe(false)
  })
})
