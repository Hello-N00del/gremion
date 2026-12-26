// Struck or hidden words in HTML: found in what the converter made of a cleaned document, and taken
// out of text written in the app, before the filter drops the marks and keeps the words. The first
// cases are the markup the converter writes for documents that were not cleaned.
import { describe, it, expect } from 'vitest'
import { findMarkedText, removeMarkedText } from './struck-html'

const EMPTY = 16_000
const page = (body: string, style = 'p { line-height: 115% }') =>
  `<!DOCTYPE html>\n<html><head><style type="text/css">${style}</style></head>\n<body dir="ltr">${body}</body></html>`

describe('findMarkedText', () => {
  it.each<[string, string, number, number]>([
    ['struck runs and a struck named style', '<p>MOVRIC <strike>KASTOL</strike></p><p>ORVIDA <span class="markchild" style="text-decoration: line-through">NEBRUF</span></p><p><strike>DILMAS</strike></p>', 3, 0],
    ['a struck paragraph around a kept word', '<p><strike>FRULEN\n</strike><span style="text-decoration: none">BADOXI</span><strike>\nSUNGET</strike></p>', 2, 0],
    ['a hidden run and a hidden paragraph', '<p>WABSOL <span style="display: none">HENKUR</span></p><p style="margin-bottom: 0in; display: none">GUMTEC\nRIFODA</p>', 0, 2],
    ['words that are not displayed or not visible, whatever stands between', '<p hidden><b style="display: inline; visibility: visible">a</b><b>b</b></p><p style="visibility: hidden"><b style="display: inline">c</b></p>', 0, 2],
    ['the other tags for it, and a style with more than one line', '<p><s>a</s><del>b</del></p><p style="text-decoration: underline line-through">c</p><p style="TEXT-DECORATION-LINE: line-through !important">d</p>', 4, 0],
    ['a struck heading number, written as text', '<h1><a name="b1"></a><strike>1KORVAN</strike></h1>', 1, 0],
  ])('finds %s', (_what, body, struck, hidden) => {
    expect(findMarkedText(page(body))).toEqual({ struck, hidden })
  })

  it.each<[string, string]>([
    ['a plain page', '<p>PADREK <u>a</u> <span style="text-decoration: underline">b</span></p>'],
    ['a mark around nothing or blanks', '<p style="text-decoration: line-through"></p><p><strike> \u00A0\n</strike></p><p style="display: none"><br></p>'],
    ['a kept word with its own exception inside a struck paragraph', '<p style="text-decoration: line-through"><span style="text-decoration: none">BADOXI</span></p>'],
    ['a shown span inside a hidden paragraph', '<p style="display: none"><span style="display: inline">RIFODA</span></p>'],
    ['a style rule that nothing is shown to use', '<p>TEGNOK</p>'],
    ['a comment', '<p>LAGTUM<!-- <strike>SPIRVO</strike> --></p>'],
  ])('passes %s', (_what, body) => {
    expect(findMarkedText(page(body, '.x { text-decoration: line-through; display: none }'))).toEqual({ struck: 0, hidden: 0 })
  })
})

describe('removeMarkedText', () => {
  it('leaves a text without marks as it is, byte for byte', () => {
    const html = '<p>a &amp; b</p>\n<p>c<br/></p>'
    expect(removeMarkedText(html)).toBe(html)
    expect(removeMarkedText('a < b')).toBe('a < b')
  })

  it.each<[string, string, string]>([
    ['deleted and struck words', '<p>LAMPEA <del>TASSEB</del><s>WOLKEC</s><strike>DRINOD</strike></p>', '<p>LAMPEA </p>'],
    ['words with a struck or hidden style', '<p>LAMPEA<span style="text-decoration: line-through">TASSEB</span><span style="display:none">WOLKEC</span></p><p style="display: none">DRINOD</p>', '<p>LAMPEA</p>'],
    ['words hidden by the attribute for it, or made invisible', '<p>LAMPEA<span hidden>TASSEB</span><span style="visibility: hidden">WOLKEC</span><span style="visibility:collapse">DRINOD</span></p><p hidden="">KASTOL</p>', '<p>LAMPEA</p>'],
    ['a link that keeps no word, with its address', '<p>LAMPEA<a href="mailto:ADREMO@example.org"><s>PRELUK</s></a></p>', '<p>LAMPEA</p>'],
  ])('takes out %s', (_what, html, expected) => {
    expect(removeMarkedText(html)).toBe(expected)
  })

  it.each<[string, string, string]>([
    ['struck words', '<p>eins<s> zwei </s>drei</p>', '<p>eins drei</p>'],
    ['struck words inside struck words', '<p>eins<s><del> zwei </del></s>drei</p>', '<p>eins drei</p>'],
    ['a link that keeps no word', '<p>eins<a href="/a"><s>zwei</s> <s>drei</s></a>vier</p>', '<p>eins vier</p>'],
    ['struck words at the end of another element', '<p><span>eins<s> zwei </s></span>drei</p>', '<p><span>eins </span>drei</p>'],
    ['the first of several struck passages', '<p>eins<s> zwei</s><s>drei</s><s>vier </s><b></b>fünf</p>', '<p>eins <b></b>fünf</p>'],
    ['a struck passage beside a comment', '<p>eins<!-- x --><s> zwei </s>drei</p>', '<p>eins<!-- x --> drei</p>'],
  ])('keeps one blank where %s held the blanks between words', (_what, html, expected) => {
    expect(removeMarkedText(html)).toBe(expected)
  })

  it.each<[string, string, string]>([
    ['one is there already', '<p>eins <s>zwei </s>drei</p>', '<p>eins drei</p>'],
    ['no word follows', '<p>eins<s> zwei</s></p><p>drei</p>', '<p>eins</p><p>drei</p>'],
    ['no word stands before', '<p>eins</p><p><s>zwei </s>drei</p>', '<p>eins</p><p>drei</p>'],
    ['the next word stands in a paragraph of its own', '<div>eins<s> zwei</s><p>drei</p></div>', '<div>eins<p>drei</p></div>'],
  ])('adds no blank where %s', (_what, html, expected) => {
    expect(removeMarkedText(html)).toBe(expected)
  })

  it('takes no more than a few seconds for many struck words beside many empty elements', () => {
    const html = `<p>x${'<b></b>'.repeat(EMPTY)}${'<s> b</s>'.repeat(EMPTY / 2)} y</p>`
    const started = performance.now()
    expect(removeMarkedText(html)).toBe(`<p>x${'<b></b>'.repeat(EMPTY)} y</p>`)
    expect(performance.now() - started).toBeLessThan(5_000)
  }, 60_000)

  it('reads elements nested as deep as the parser reads them', () => {
    const [open, close] = ['<b>'.repeat(10_000), '</b>'.repeat(10_000)]
    expect(removeMarkedText(`${open}x<s> y</s>z${close}`)).toBe(`${open}x z${close}`)
  }, 60_000)

  it('leaves no blank in place of a whole paragraph', () => {
    expect(removeMarkedText('<p>eins</p><p style="display: none">zwei drei</p><p>vier</p>')).toBe('<p>eins</p><p>vier</p>')
  })

  it('keeps a link that still has a word or a picture', () => {
    const html = '<p><a href="/a">DOSVEN <s>HALMOT</s></a><a href="/b"><img src="/c.png"><s>x</s></a></p>'
    expect(removeMarkedText(html)).toBe('<p><a href="/a">DOSVEN </a><a href="/b"><img src="/c.png"></a></p>')
  })
})

describe('the answers of the elements around a piece of text', () => {
  it('come from as far out as the body and the document', () => {
    expect(findMarkedText('<body style="text-decoration: line-through"><div><p>LAMPEA</p></div></body>')).toEqual({ struck: 1, hidden: 0 })
    expect(findMarkedText('<html style="display: none"><body><p>LAMPEA</p></body></html>')).toEqual({ struck: 0, hidden: 1 })
  })

  it('end at the nearest element that answers, for each question by itself', () => {
    const html =
      '<div style="display:none; visibility:hidden"><p style="display:block">TASSEB</p></div>' +
      '<div style="visibility:hidden"><p style="visibility:visible">WOLKEC</p><p>DRINOD</p></div>' +
      '<del><span style="text-decoration:none">PRAVEF</span> SUMBOG</del>'
    expect(findMarkedText(html)).toEqual({ struck: 1, hidden: 2 })
  })

  it('cost little more for text nested deep than for the same text at the top', () => {
    const words = 'x<br>'.repeat(20_000)
    const nested = (depth: number) => `${'<span>'.repeat(depth)}${words}${'</span>'.repeat(depth)}`
    /** The best of three, so that a pause of the runner does not decide. */
    const milliseconds = (html: string) =>
      Math.min(...[1, 2, 3].map(() => {
        const start = performance.now()
        findMarkedText(html)
        return performance.now() - start
      }))
    const flat = milliseconds(nested(1))
    const deep = milliseconds(nested(60))
    expect(deep).toBeLessThan(2.5 * flat)
    expect(deep).toBeLessThan(10_000)
  }, 60_000)
})
