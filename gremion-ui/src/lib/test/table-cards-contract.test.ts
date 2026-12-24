// Tables on a phone (issue 221), and headings and links that are easy to see (issue 192): what the sources must say.
// The layout itself is measured in Chromium (the *-cards.browser.test.ts files and overview-a11y.browser.test.ts);
// this file is what the unit job runs.
//
// Module pages are read where they are tracked (modules/<id>/app/**). Their overlay copies under gremion-ui/src are
// skipped, so the result does not depend on whether, or how recently, the overlay was run.
import { describe, expect, test } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'svelte/compiler'

const ROOT = join(__dirname, '..', '..', '..', '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

function svelteFiles(dir: string, prefix = ''): string[] {
  return readdirSync(join(ROOT, dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) return entry.name === 'fixtures' || entry.name === 'node_modules' ? [] : svelteFiles(dir, rel)
    return entry.name.endsWith('.svelte') ? [rel] : []
  })
}

const moduleApps = readdirSync(join(ROOT, 'modules'))
  .map((id) => `modules/${id}/app`)
  .filter((app) => existsSync(join(ROOT, app)))
// modules/<id>/app/<rest> is overlaid onto gremion-ui/src/<rest>
const overlaid = new Set(moduleApps.flatMap((app) => svelteFiles(app)))
const FILES = [
  ...svelteFiles('gremion-ui/src')
    .filter((rel) => !overlaid.has(rel))
    .map((rel) => `gremion-ui/src/${rel}`),
  ...moduleApps.flatMap((app) => svelteFiles(app).map((rel) => `${app}/${rel}`)),
]

/* eslint-disable @typescript-eslint/no-explicit-any -- the compiler's syntax tree is walked generically */
type Node = any
interface Placed {
  el: Node
  /** the {#if} conditions the element sits under, counted from the parent it was read from */
  when: string
}

/** The elements among these nodes, looking through {#if} and {#each}. */
function elements(nodes: Node[], source: string, when: string[] = []): Placed[] {
  return nodes.flatMap((node) => {
    if (node.type === 'RegularElement') return [{ el: node, when: when.join(' & ') }]
    if (node.type === 'EachBlock') return elements(node.body.nodes, source, when)
    if (node.type !== 'IfBlock') return []
    const condition = source.slice(node.test.start, node.test.end)
    return [
      ...elements(node.consequent.nodes, source, [...when, condition]),
      ...(node.alternate ? elements(node.alternate.nodes, source, [...when, `!(${condition})`]) : []),
    ]
  })
}

/** Every element of a component, at any depth. */
function allElements(value: Node, found: Node[] = []): Node[] {
  if (Array.isArray(value)) for (const item of value) allElements(item, found)
  else if (value && typeof value === 'object') {
    if (value.type === 'RegularElement') found.push(value)
    for (const child of Object.values(value)) if (child && typeof child === 'object') allElements(child, found)
  }
  return found
}

const attribute = (el: Node, name: string): Node => el.attributes.find((a: Node) => a.type === 'Attribute' && a.name === name)
const attributeSource = (el: Node, name: string, source: string): string => {
  const found = attribute(el, name)
  return found ? source.slice(found.start, found.end) : ''
}
const classes = (el: Node, source: string): string[] =>
  attributeSource(el, 'class', source)
    .replace(/^class=/, '')
    // a colon stays inside its token: hover:underline is not underline
    .split(/[\s"'{}]+/)
    .filter(Boolean)

const expressionSource = (node: Node, source: string): string => source.slice(node.expression.start, node.expression.end)

/** The expression a heading cell prints. */
function headingExpression(th: Node, source: string): string {
  const parts = th.fragment.nodes.filter((n: Node) => !(n.type === 'Comment' || (n.type === 'Text' && !n.data.trim())))
  return parts.length === 1 && parts[0].type === 'ExpressionTag' ? expressionSource(parts[0], source) : '(not one expression)'
}

/** The expression in data-label={...}. */
function labelExpression(td: Node, source: string): string {
  const value = attribute(td, 'data-label')?.value
  const tag = Array.isArray(value) ? value[0] : value
  return tag && tag.type === 'ExpressionTag' ? expressionSource(tag, source) : '(no data-label)'
}

function component(file: string) {
  const source = read(file)
  return { source, all: allElements(parse(source, { modern: true, filename: file }).fragment) }
}

const TABLES = FILES.flatMap((file) => {
  if (!read(file).includes('<table')) return []
  const { source, all } = component(file)
  return all.filter((el) => el.name === 'table').map((table) => ({ file, source, table }))
})

const LISTED = [
  'gremion-ui/src/routes/members/committees/[id]/+page.svelte',
  'gremion-ui/src/routes/members/committees/[id]/beschluesse/+page.svelte',
  'gremion-ui/src/routes/settings/zugriffsprotokoll/+page.svelte',
  'gremion-ui/src/routes/settings/tabs/TabBackups.svelte',
  'modules/elections/app/routes/elections/[id]/+page.svelte',
  'modules/elections/app/routes/elections/[id]/manage/+page.svelte',
]

describe('every table of the app is a list of cards on a phone', () => {
  test('the six listed pages are among the tables read', () => {
    expect(TABLES.map((t) => t.file)).toEqual(expect.arrayContaining(LISTED))
  })

  test.each(TABLES)('$file: the table opts in', ({ table, source }) => {
    expect(classes(table, source)).toContain('table-cards')
  })

  test.each(TABLES)('$file: every body cell is named by the expression of its column heading', ({ table, source }) => {
    const sections = elements(table.fragment.nodes, source)
    const rowsOf = (name: string) =>
      sections
        .filter((s) => s.el.name === name)
        .flatMap((s) => elements(s.el.fragment.nodes, source))
        .map((row) => elements(row.el.fragment.nodes, source))
    const headings = rowsOf('thead').flat()
    // a row that spans the table (the "nothing here" sentence) has no column
    const bodyRows = rowsOf('tbody').filter((cells) => cells.length > 0 && !cells.some((c) => attribute(c.el, 'colspan')))
    expect(headings.length).toBeGreaterThan(0)
    expect(bodyRows.length).toBeGreaterThan(0)
    const expected = headings.map((h) => ({ label: headingExpression(h.el, source), when: h.when }))
    for (const cells of bodyRows) {
      expect(cells.map((c) => ({ label: labelExpression(c.el, source), when: c.when }))).toEqual(expected)
    }
  })
})

const APP_CSS = read('gremion-ui/src/app.css')

describe('the card rules', () => {
  test('are for screens below 640 px only, so paper keeps its tables', () => {
    const css = APP_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
    const opening = '@media screen and (max-width: 639.98px) {'
    const blocks: string[] = []
    let rest = css
    for (let at = rest.indexOf(opening); at >= 0; at = rest.indexOf(opening)) {
      let depth = 1
      let end = at + opening.length
      for (; end < rest.length && depth > 0; end++) depth += rest[end] === '{' ? 1 : rest[end] === '}' ? -1 : 0
      blocks.push(rest.slice(at, end))
      rest = rest.slice(0, at) + rest.slice(end)
    }
    expect(blocks.join('\n')).toContain('.table-cards')
    expect(rest).not.toContain('.table-cards')
  })
})

/** The declarations of the first rule with exactly this selector. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const found = css.match(new RegExp(`(?:^|\\n)[ \\t]*${escaped}\\s*\\{([^}]*)\\}`))
  if (!found) throw new Error(`no rule ${selector}`)
  return found[1]
}

function luminance(hex: string): number {
  const found = hex.match(/^#([0-9a-f]{6})$/i)
  if (!found) throw new Error(`not a hex colour: ${hex}`)
  const n = parseInt(found[1], 16)
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
const token = (theme: ':root' | '.dark', name: string): string => {
  const block = APP_CSS.match(theme === ':root' ? /:root\s*\{([\s\S]*?)\n\}/ : /\n\.dark\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
  const found = block.match(new RegExp(`${name}\\s*:\\s*([^;]+);`))
  if (!found) throw new Error(`${theme} declares no ${name}`)
  return found[1].trim()
}

describe('sidebar headings reach 4.5:1 in light and dark', () => {
  test.each([
    ['gremion-ui/src/lib/components/layout/NavList.svelte', '.sb-section'],
    ['gremion-ui/src/app.css', '.set-nav-group'],
  ])('%s %s', (file, selector) => {
    const name = rule(read(file), selector).match(/(?:^|[\s;])color:\s*var\((--[\w-]+)\)/)?.[1]
    expect(name).toBeDefined()
    for (const theme of [':root', '.dark'] as const) {
      for (const surface of ['--surface', '--paper']) {
        expect(contrast(token(theme, name!), token(theme, surface)), `${theme} ${name} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('a link inside text is underlined', () => {
  test.each([
    ['gremion-ui/src/lib/components/dashboard/ActiveVotesCard.svelte', '.head-link'],
    ['gremion-ui/src/routes/beschluesse/+page.svelte', '.empty-state a'],
    ['gremion-ui/src/routes/protokolle/+page.svelte', '.empty-state a'],
    ['gremion-ui/src/lib/components/legal/LegalDoc.svelte', '.legal-doc :global(a)'],
  ])('%s %s', (file, selector) => {
    expect(rule(read(file), selector)).toMatch(/text-decoration:\s*underline/)
  })

  test.each([
    ['gremion-ui/src/routes/members/committees/[id]/+page.svelte', '/members/offices/'],
    ['modules/content/app/routes/content/[id]/edit/+page.svelte', '/content/lists'],
    ['modules/publishing/app/routes/newsletter/new/+page.svelte', '/newsletter/lists'],
  ])('%s: the link to %s', (file, href) => {
    const { source, all } = component(file)
    const links = all.filter((el) => el.name === 'a' && attributeSource(el, 'href', source).includes(href))
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) expect(classes(link, source)).toContain('underline')
  })

  // links in stored rich text have no class of their own
  test.each([
    'gremion-ui/src/routes/members/committees/[id]/protokolle/[protocolId]/+page.svelte',
    'gremion-public/src/routes/protokolle/[id]/+page.svelte',
  ])('%s: the links of the minutes text', (file) => {
    const source = read(file)
    const before = source.slice(0, source.indexOf('{@html data.protocol.body_html}'))
    const box = before.slice(before.lastIndexOf('<div'))
    expect(box).toContain('[&_a]:underline')
    expect(box).not.toContain('no-underline')
  })
})
