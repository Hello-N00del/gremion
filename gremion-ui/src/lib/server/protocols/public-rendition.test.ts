// @vitest-environment node
// The text of a converted document on its way through the filter of rich text. Formatting elements
// that the filter drops are taken out before it, in one pass: the stored text is what the filter
// alone would give, and a paragraph at the limit of a converted text stays quick to publish.
import { describe, it, expect, vi } from 'vitest'

const h = vi.hoisted(() => ({ convert: vi.fn() }))
vi.mock('$lib/server/documents/collabora-convert', () => ({ convertOdtToHtml: h.convert, convertOdtToPdf: vi.fn() }))
vi.mock('$lib/server/governance/org-units-db', () => ({ getOrgUnit: vi.fn() }))

import { cells, heading, odt, odtOf, p, span } from '../../../../tests/helpers/odt'
import { cleanOdt } from '$lib/server/documents/odt-clean'
import { sanitizeRichHtml } from '$lib/server/security/html-sanitize'
import { publicText } from './public-rendition'

/** The stored text, where the converter answers with `html`. */
function published(html: string): Promise<string> {
  h.convert.mockResolvedValue(html)
  return publicText({ kind: 'document', bytes: cleanOdt(odtOf('LAMPEA')).bytes } as Parameters<typeof publicText>[0])
}

const page = (body: string) =>
  `<!DOCTYPE html>\n<html>\n<head>\n\t<meta http-equiv="content-type" content="text/html; charset=utf-8"/>\n\t<title></title>\n\t<style type="text/css">\n\t\tp { line-height: 115% }\n\t</style>\n</head>\n<body lang="de-DE" dir="ltr">${body}</body>\n</html>`

describe('the stored text is what the filter alone gives', () => {
  it.each<[string, string]>([
    ['formatting nested in formatting', '\n<p class="western" style="margin-bottom: 0in"><font face="Liberation Serif, serif"><font size="3"><b>LAMPEA</b> <i>TASSEB</i></font></font></p>\n'],
    ['the elements the filter keeps, between those it drops', '<h2 class="western"><font size="5"><u>LAMPEA</u> <span lang="en-GB"><b>TASSEB</b></span></font></h2><ul><li><p><em>WOLKEC</em> <strong><i>DRINOD</i></strong></p></li></ul>'],
    ['a table', '<table width="100%"><col width="128*"/><col width="128*"/><tr valign="top"><td width="50%"><p><b>LAMPEA</b></p></td><td><p><font color="#000000">TASSEB</font></p></td></tr></table>'],
    ['a footnote and a link', '<p>LAMPEA<a class="sdfootnoteanc" name="sdfootnote1anc" href="#sdfootnote1sym"><sup>1</sup></a> <a href="https://example.org/a"><font color="#000080"><u>TASSEB</u></font></a></p><div id="sdfootnote1"><p><sub>2</sub></p></div>'],
    ['preformatted text that begins with empty lines', '<pre class="western">\n\nLAMPEA\n  <b>TASSEB</b></pre>\n<pre>\nWOLKEC</pre>'],
    ['lists of terms and a centred block', '<dl><dt>LAMPEA</dt><dd><p>TASSEB</p></dd></dl><center><p>WOLKEC</p></center>'],
    ['blanks between and inside the elements', '<p><b> </b><i>LAMPEA </i> <font>\n</font> TASSEB</p>   <b> WOLKEC </b>\n'],
    ['text that looks like markup', '<p><b>LAMPEA &lt;b TASSEB</b> &lt;i&gt; <i>&lt;/p&gt;</i> &amp;lt; &nbsp;</p><p>&lt;<b></b>WOLKEC</p>'],
    ['markup inside an attribute and a comment', '<p><font face="a>b">LAMPEA</font><img src="x.png" alt="<b>"/><!-- <b> --><b title="</p>">TASSEB</b></p>'],
    ['formatting that ends in another paragraph', '<p><b>LAMPEA<p><i>TASSEB</b> WOLKEC</i></p>'],
    ['a comment beside text that looks like markup', '<p><b>&lt;b LAMPEA</b><!-- TASSEB --> WOLKEC</p>'],
    ['capitals, and a drawing among the text', '<P><B>LAMPEA</B></P><svg><b>TASSEB</b></svg><math><i>WOLKEC</i></math>'],
  ])('%s', async (_what, body) => {
    const html = page(body)
    expect(await published(html)).toBe(sanitizeRichHtml(html))
  })
})

describe('each element that is taken out before the filter', () => {
  const NAMES = 'abbr acronym b big blink center cite code dd del dfn dl dt font i ins kbd mark nobr pre q s samp sdfield small strike sub sup tt var'

  // no struck or hidden words: the elements that strike are empty here, and their neighbours stay
  it.each(NAMES.split(' '))('%s: the stored text is what the filter alone gives', async (name) => {
    const inner = ['del', 's', 'strike'].includes(name) ? ' ' : 'TASSEB'
    const html = page(`<div>LAMPEA <${name} title="x">${inner}</${name}> WOLKEC</div>`)
    expect(await published(html)).toBe(sanitizeRichHtml(html))
  })
})

// The filter drops an element whole where its only markup is a comment and its text reads like a tag.
// Comments are not copied, so here the words stay.
describe('a comment beside text that reads like a tag', () => {
  it.each<[string, string, string]>([
    ['in a paragraph', '<p>&lt;b LAMPEA<!-- x --></p>', '<p>&lt;b LAMPEA</p>'],
    ['in formatting', '<p>LAMPEA <b>&lt;b TASSEB<!-- x --></b></p>', '<p>LAMPEA &lt;b TASSEB</p>'],
  ])('%s leaves the words in the stored text', async (_where, html, stored) => {
    expect(await published(html)).toBe(stored)
    expect(sanitizeRichHtml(html)).not.toContain('&lt;b')
  })
})

describe('one paragraph at the limit of a converted text', () => {
  /** The characters < > = & a converted text may hold. */
  const LIMIT = 100_000
  const markup = (html: string) => html.match(/[<>=&]/g)?.length ?? 0

  it.each<[string, string, string]>([
    ['bold words', '<b>w</b> ', 'w '],
    ['words in a font', '<font face="x">w</font> ', 'w '],
    ['underlined words, which stay', '<u>w</u> ', '<u>w</u> '],
    ['spans, which stay', '<span lang="x">w</span> ', '<span>w</span> '],
  ])('of %s is published in seconds', async (_what, run, kept) => {
    const runs = Math.floor((LIMIT - markup('<p></p>')) / markup(run))
    const html = `<p>${run.repeat(runs)}</p>`
    expect(LIMIT - markup(html)).toBeLessThan(markup(run))
    const started = performance.now()
    const text = await published(html)
    const milliseconds = performance.now() - started
    console.info(`[limit] ${runs} of ${run.trim()}: ${Math.round(milliseconds)} ms`)
    expect(text).toBe(`<p>${kept.repeat(runs)}</p>`)
    expect(milliseconds).toBeLessThan(20_000)
  }, 120_000)

  it('is refused with one element more than the limit holds', async () => {
    await expect(published(`<p>${'<b>w</b> '.repeat(LIMIT / 4)}</p>`)).rejects.toMatchObject({ status: 422 })
  })
})

// A page of minutes holds about 3,000 characters: a heading, a few paragraphs with a bold word or two,
// a list, and now and then a table.
describe('minutes of 60 pages', () => {
  const PAGES = Array.from({ length: 60 }, (_, page) => page + 1)
  const SENTENCE = 'Der Ausschuss hat den Antrag der Fachschaft nach kurzer Aussprache ohne Gegenstimme angenommen. '
  const PARAGRAPHS = [1, 2, 3, 4, 5, 6, 7]
  const ITEMS = [1, 2, 3]
  const COLUMNS = ['Antrag', 'Betrag', 'Ergebnis']

  const documentBody = PAGES.map((page) =>
    [
      heading(2, `TOP ${page}`),
      ...PARAGRAPHS.map((n) => p(`${SENTENCE}${span('T5', `Beschluss ${page}.${n}`)} ${SENTENCE}${SENTENCE}${span('T5', 'einstimmig')} ${SENTENCE}`)),
      `<text:list text:style-name="L1">${ITEMS.map(() => `<text:list-item>${p(SENTENCE)}</text:list-item>`).join('')}</text:list>`,
      page % 3 ? '' : cells(...COLUMNS.map((c) => p(c))),
    ].join(''),
  ).join('')

  const run = (inner: string) => `<font face="Liberation Serif, serif"><font size="3" style="font-size: 12pt">${inner}</font></font>`
  const paragraph = (inner: string) => `<p class="western" align="left" style="line-height: 115%; margin-bottom: 0.1in">${run(inner)}</p>\n`
  const cell = (inner: string) => `<td width="33%" style="border: 1px solid #000000; padding: 0.04in">${paragraph(inner)}</td>`
  const converted = page(
    PAGES.map((n) =>
      [
        `<h2 class="western"><font face="Liberation Sans, sans-serif">TOP ${n}</font></h2>\n`,
        ...PARAGRAPHS.map((i) => paragraph(`${SENTENCE}<b>Beschluss ${n}.${i}</b> ${SENTENCE}${SENTENCE}<b>einstimmig</b> ${SENTENCE}`)),
        `<ul>\n${ITEMS.map(() => `<li>${paragraph(SENTENCE)}</li>`).join('')}\n</ul>\n`,
        n % 3 ? '' : `<table width="100%" cellpadding="4" cellspacing="0"><col width="85*"/><col width="85*"/><col width="85*"/><tr valign="top">${COLUMNS.map((c) => cell(c)).join('')}</tr></table>\n`,
      ].join(''),
    ).join(''),
  )

  it('are cleaned and published', async () => {
    const draft = odt({ body: documentBody })
    let started = performance.now()
    cleanOdt(draft)
    const cleaning = performance.now() - started

    started = performance.now()
    const text = await published(converted)
    const publishing = performance.now() - started
    console.info(
      `[60 pages] ${text.replace(/<[^>]*>/g, '').length} characters of text, ${converted.match(/[<>=&]/g)!.length} of 100000 markup: ` +
        `cleaned in ${Math.round(cleaning)} ms, converted text filtered in ${Math.round(publishing)} ms`,
    )
    expect(text.replace(/<[^>]*>/g, '').length).toBeGreaterThan(60 * 3_000)
    expect(text).toBe(sanitizeRichHtml(converted))
    expect(cleaning).toBeLessThan(20_000)
    expect(publishing).toBeLessThan(20_000)
  }, 120_000)
})
