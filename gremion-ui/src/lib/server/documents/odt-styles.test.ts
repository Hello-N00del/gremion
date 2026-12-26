// @vitest-environment node
// Whether a run of text is struck through or hidden, worked out from the innermost style outwards.
import { describe, it, expect } from 'vitest'
import { DOMParser } from '@xmldom/xmldom'
import { LINE, NO_LINE, contentXml, paragraphStyle, stylesXml, textStyle } from '../../../../tests/helpers/odt'
import { OdtRefusal } from './odf-package'
import { UNSAID, odtStyles, type Marks, type StyleLevel, type XmlFile } from './odt-styles'

const xml = (text: string) => new DOMParser().parseFromString(text, 'text/xml')
const text = (name: string): StyleLevel => [{ family: 'text', name }]
const paragraph = (name: string): StyleLevel => [{ family: 'paragraph', name }]

const styles = odtStyles(
  xml(contentXml('', textStyle('Own', NO_LINE, 'Marked') + textStyle('Child', 'fo:font-weight="bold"', 'Marked'))),
  xml(
    stylesXml({
      common:
        textStyle('Marked', LINE) +
        textStyle('Slashed', 'style:text-line-through-text="/"') +
        textStyle('Wide', 'style:text-line-through-width="bold"') +
        textStyle('Off', `${NO_LINE} style:text-line-through-text="/" style:text-line-through-width="auto"`) +
        textStyle('Gone', 'text:display="none"') +
        textStyle('Perhaps', 'text:display="condition" text:condition="none"') +
        textStyle('LoopA', 'fo:font-weight="bold"', 'LoopB') +
        textStyle('LoopB', 'fo:font-weight="bold"', 'LoopA') +
        paragraphStyle('Base', LINE) +
        paragraphStyle('Body', 'fo:font-weight="bold"', 'Base') +
        '<style:style style:name="Twice" style:family="text"><style:text-properties style:text-line-through-type="double"/></style:style>',
      // the same name as a struck style of content.xml, with other properties
      pageStyles: paragraphStyle('P1', NO_LINE),
    }),
  ),
)
/** The marks of a run whose levels are given from the inside out. */
const marks = (of: ReturnType<typeof odtStyles>, levels: StyleLevel[], file: XmlFile = 'content') =>
  levels.reduceRight<Marks>((around, level) => of.within(file, level, around), UNSAID)
const struck = (...levels: StyleLevel[]) => styles.isStruck(marks(styles, levels))

describe('struck text', () => {
  it.each<[string, StyleLevel[], boolean]>([
    ['its own style', [text('T1')], true],
    ['a second line', [text('Twice')], true],
    ['a character written over it, without a kind of line', [text('Slashed')], true],
    ['a width of the line, without a kind of line', [text('Wide')], true],
    ['no kind of line, whatever its character and width', [text('Off'), text('T1')], false],
    ['the parent of its style', [text('Child')], true],
    ['its own style that takes the line of the parent back', [text('Own')], false],
    ['a style around the run', [text('T5'), text('T1')], true],
    ['a run that takes the line of the style around it back', [text('T2'), text('T1')], false],
    ['the style of the paragraph', [text('T5'), paragraph('P1')], true],
    ['a parent of the style of the paragraph', [paragraph('Body')], true],
    ['any of the styles named at one level', [[...text('T5'), ...text('T1')]], true],
    ['no style that says anything', [text('T5'), paragraph('Standard')], false],
    ['a style that is not defined', [text('Nowhere')], false],
    ['a style of another family', [paragraph('T1')], false],
  ])('is decided by %s', (_what, levels, expected) => {
    expect(struck(...levels)).toBe(expected)
  })

  it('looks up an automatic style in the file it is named in', () => {
    expect(struck(paragraph('P1'))).toBe(true)
    expect(styles.isStruck(marks(styles, [paragraph('P1')], 'styles'))).toBe(false)
  })

  it('takes the default style of paragraphs last', () => {
    const withDefault = odtStyles(
      xml(contentXml('')),
      xml(stylesXml({ common: `<style:default-style style:family="paragraph"><style:text-properties ${LINE}/></style:default-style>` })),
    )
    expect(withDefault.isStruck(marks(withDefault, [paragraph('Standard')]))).toBe(true)
    expect(withDefault.isStruck(marks(withDefault, [text('T2'), paragraph('Standard')]))).toBe(false)
  })

  it('works without a styles.xml', () => {
    const alone = odtStyles(xml(contentXml('')))
    expect(alone.isStruck(marks(alone, [text('T1')]))).toBe(true)
  })

  it('refuses parents that go round in a circle', () => {
    expect(() => struck(text('LoopA'))).toThrow(OdtRefusal)
  })
})

describe('hidden text', () => {
  it.each<[string, StyleLevel[], boolean]>([
    ['its own style', [text('T3')], true],
    ['a common style', [text('Gone')], true],
    ['a style whose condition cannot be read', [text('Perhaps')], true],
    ['a shown run in a hidden paragraph', [text('T4'), paragraph('P3')], false],
    ['the hidden paragraph around a plain run', [text('T5'), paragraph('P3')], true],
    ['a struck style, which hides nothing', [text('T1')], false],
  ])('is decided by %s', (_what, levels, expected) => {
    expect(styles.isHidden(marks(styles, levels))).toBe(expected)
  })
})
