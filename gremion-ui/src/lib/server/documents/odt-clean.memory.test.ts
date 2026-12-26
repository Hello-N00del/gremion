// @vitest-environment node
// The memory a document takes while it is cleaned is bounded by the limits. Each document is cleaned
// in a process of its own with a fixed heap, and has to come back with an answer: the ones over a
// limit refused, the ones just under it accepted, under a heap that leaves room for the app.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { NS, ODT_MIME, XML, contentXml, p, paragraphStyle, span, stylesXml, zip } from '../../../../tests/helpers/odt'

const MB = 1024 * 1024
/** The heap Node takes in a container of 1 GB, and what the cleaner may need of it. */
const HEAP = 512
const HEAP_OF_CLEANING = 384

const CHILD = `
  import { readFileSync } from 'node:fs'
  const { cleanOdt } = await import(process.argv[1])
  let answer = 'accepted'
  try { cleanOdt(readFileSync(0)) } catch (e) { answer = e.reason ?? String(e) }
  console.log(answer)`

/** What the cleaner answers in a process with that heap (in MB). */
function answerWithin(heap: number, document: Buffer): string {
  const { stdout, stderr, status } = spawnSync(
    process.execPath,
    [`--max-old-space-size=${heap}`, '--import', 'tsx', '--input-type=module', '--eval', CHILD, new URL('./odt-clean.ts', import.meta.url).href],
    { cwd: fileURLToPath(new URL('../../../..', import.meta.url)), input: document, encoding: 'utf8', timeout: 60_000 },
  )
  return status === 0 ? stdout.trim() : `no answer (${status}): ${/heap out of memory/.exec(stderr)?.[0] ?? stderr.slice(-400)}`
}

const many = (count: number, one: (i: number) => string) => Array.from({ length: count }, (_, i) => one(i)).join('')
const settingsXml = (inner: string) => `${XML}<office:document-settings ${NS}><office:settings>${inner}</office:settings></office:document-settings>`
const file = (content: string, styles = stylesXml(), settings = settingsXml('')) =>
  zip([
    { name: 'mimetype', data: ODT_MIME },
    ...Object.entries({ 'content.xml': content, 'styles.xml': styles, 'settings.xml': settings }).map(([name, data]) => ({ name, data, deflate: true })),
  ])
const attributes = '<text:p a="" b="" c="" d="" e="" f="" g=""/>'

describe('a document over the limits is refused', () => {
  it.each<[string, () => Buffer]>([
    ['formatted runs', () => file(contentXml(p(span('T5', 'wort').repeat(10)).repeat(15_000)))],
    ['attributes', () => file(contentXml(p('LAMPEA') + attributes.repeat(199_000)))],
    ['processing instructions between letters', () => file(contentXml(p('b<?a?>'.repeat(1_700_000))))],
    ['elements in all three files', () => file(contentXml(p('a<text:s/>'.repeat(190_000))), stylesXml({ header: p('a<text:s/>'.repeat(190_000)) }), settingsXml('a<text:s/>'.repeat(190_000)))],
    ['characters written as references', () => file(contentXml(p('&lt;'.repeat(2_500_000))))],
    ['tabs in an attribute', () => file(contentXml(p('LAMPEA' + '<text:s/>'.repeat(98_000)) + `<text:p text:x="\u2013${'\t'.repeat(9 * MB)}"/>`))],
    ['line ends', () => file(contentXml(p(`LAMPEA\u2013${'\r'.repeat(9 * MB)}`)))],
    ['quotes in an attribute', () => file(contentXml(p(`LAMPEA\u2013<draw:frame draw:name='${'"'.repeat(10 * MB - 9_000)}'/>`)))],
  ])('%s', (_what, document) => {
    expect(answerWithin(HEAP, document())).toBe('unreadable')
  }, 90_000)

  it('a namespace with a long address, declared around many elements that use it', () => {
    const address = `${'a'.repeat(MB)}&#9;`
    const body = p(`LAMPEA<text:title xmlns:n="${address}">${'<n:b/>'.repeat(1_000)}</text:title>`)
    expect(answerWithin(HEAP, file(contentXml(body)))).toBe('unreadable')
  }, 90_000)
})

describe('a document just under the limits is cleaned with room for the app', () => {
  // filled up to 10 MB with text that takes the most memory: a dash makes every character of the file two
  // bytes wide, and U+0085 is a line end that is replaced
  const full = (body: (count: number) => string, count: number, automatic = '') => {
    const content = contentXml(body(count), automatic)
    return file(content.replace('</office:text>', () => `${p(`\u2013${'\u0085'.repeat(Math.floor((10 * MB - content.length - 20_000) / 2))}`)}</office:text>`))
  }

  it.each<[string, () => Buffer]>([
    ['elements', () => full((n) => p('LAMPEA' + '<text:s/>'.repeat(n)), 99_000)],
    ['struck elements between letters', () => full((n) => p('LAMPEA') + p(span('T1', 'a<text:s/>'.repeat(n))), 99_000)],
    ['quotes and tabs in an attribute', () => full((n) => p('LAMPEA' + '<text:s/>'.repeat(n)) + `<text:p text:x='${'"\t'.repeat(199_000)}'/>`, 99_000)],
    ['elements that each declare their namespace again', () => full((n) => p(`LAMPEA<text:title xmlns:n="${'a'.repeat(190)}">${'<n:b/>'.repeat(n)}</text:title>`), 99_000)],
    ['attributes', () => full((n) => p('LAMPEA') + attributes.repeat(n), 21_000)],
    ['hidden paragraphs that each need a style of their own', () => full((n) => many(n, (i) => p(span('T4', 'a'), `H${i}`)), 9_900, many(9_900, (i) => paragraphStyle(`H${i}`, 'text:display="none"')))],
    ['hidden paragraphs that each name another unknown style', () => full((n) => many(n, (i) => `<text:p text:style-name="P3" text:cond-style-name="x${i}">${span('T4', 'a')}</text:p>`), 18_000)],
  ])('%s', (_what, document) => {
    expect(answerWithin(HEAP_OF_CLEANING, document())).toBe('accepted')
  }, 90_000)
})
