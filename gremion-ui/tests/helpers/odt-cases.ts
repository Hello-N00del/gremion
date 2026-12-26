// Invented documents, one for each mark a text document can carry, with the words that must not be
// published (`go`) and the words that must (`stay`). The words mean nothing and each stands in one
// place. Cases 13 to 15 are built from XML that the pinned converter itself wrote
// (tests/fixtures/odt): 13 from a Word file, 14 from a comparison of two versions.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  LINE, NO_LINE, ODT_MIME, PNG, XML, NS, at, between, cells, changes, comment, dropdown, footnote, heading, image, link,
  manifestXml, odt, p, paragraphStyle, region, span, textStyle, zip,
} from './odt'

export interface OdtCase {
  odt: Buffer
  go: string[]
  stay: string[]
}

const words = (text: string) => text.split(' ').filter(Boolean)
const is = (file: Buffer, go: string, stay: string): OdtCase => ({ odt: file, go: words(go), stay: words(stay) })

const properties = (title: string, subject: string, keyword: string, description: string, first: string, last: string, own: string) =>
  `<dc:title>${title}</dc:title><dc:subject>${subject}</dc:subject><meta:keyword>${keyword}</meta:keyword><dc:description>${description}</dc:description><meta:initial-creator>${first}</meta:initial-creator><dc:creator>${last}</dc:creator><meta:user-defined meta:name="Extra">${own}</meta:user-defined>`

/** A package of the XML the converter wrote. */
function written(name: 'w' | 'v', settings?: string): Buffer {
  const read = (part: string) => readFileSync(resolve(import.meta.dirname, '../fixtures/odt', `${name}-${part}.xml`))
  const parts: Array<[string, Buffer | string, string]> = [
    ['content.xml', read('content'), 'text/xml'],
    ['styles.xml', read('styles'), 'text/xml'],
  ]
  if (settings) parts.push(['settings.xml', settings, 'text/xml'])
  return zip([
    ['mimetype', ODT_MIME],
    ...parts.map(([entry, data]): [string, Buffer | string] => [entry, data]),
    ['META-INF/manifest.xml', manifestXml(parts.map(([entry, , type]) => [entry, type]), '1.4')],
  ])
}

const changesShown = (shown: boolean) =>
  `${XML}<office:document-settings ${NS} xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item config:name="ShowRedlineChanges" config:type="boolean">${shown}</config:config-item></config:config-item-set></office:settings></office:document-settings>`

// Table cells with a number format: a cell holds its value beside the words that show it.
const CELL_STYLES =
  '<number:number-style style:name="N200"><number:number number:decimal-places="0" number:min-integer-digits="1"/><number:text> EUR</number:text></number:number-style>' +
  '<number:date-style style:name="N201"><number:year number:style="long"/><number:text>-</number:text><number:month number:style="long"/><number:text>-</number:text><number:day number:style="long"/></number:date-style>' +
  '<number:currency-style style:name="N202"><number:number number:decimal-places="0" number:min-integer-digits="1"/><number:text> </number:text><number:currency-symbol>EUR</number:currency-symbol></number:currency-style>' +
  '<style:style style:name="Money" style:family="table-cell" style:data-style-name="N200"/>' +
  '<style:style style:name="Currency" style:family="table-cell" style:data-style-name="N202"/>' +
  '<style:style style:name="Day" style:family="table-cell" style:data-style-name="N201"/>'
const money = (value: number, inner: string, formula = '') =>
  `<table:table-cell table:style-name="Money"${formula ? ` table:formula="${formula}"` : ''} office:value-type="float" office:value="${value}">${p(inner)}</table:table-cell>`
const variable = (name: string, value: string, hidden = '') =>
  `<text:variable-set text:name="${name}"${hidden} office:value-type="string">${value}</text:variable-set>`
const shown = (name: string, value: string) => `<text:variable-get text:name="${name}">${value}</text:variable-get>`

const FROM_WORD = ['GEDRAP WIKNOS SPIRVO MUNKAD EVRILO PLOGUN ZEMKAT', 'TAMSIR CUVLON BORFEN LAGTUM'] as const

export const CASES = {
  '1': () =>
    is(
      odt({
        header: p('GRIBOM'),
        body: [
          heading(1, 'LAMPEA'),
          heading(2, 'TASSEB'),
          p('MÜRÖLÄ'),
          `<text:list text:style-name="L1"><text:list-item>${p('WOLKEC')}</text:list-item><text:list-item>${p('DRINOD')}</text:list-item></text:list>`,
          cells(p('PRAVEF'), p('SUMBOG')),
          p(`FARUKA${footnote('HOPSEL')}`),
          p(image('Pictures/dot.png')),
        ].join(''),
        extra: [['Pictures/dot.png', PNG, 'image/png']],
      }),
      '',
      'LAMPEA TASSEB MÜRÖLÄ WOLKEC DRINOD PRAVEF SUMBOG FARUKA HOPSEL GRIBOM',
    ),
  '2': () =>
    is(
      odt({
        body: [
          p(`BEMIRA ${comment('ZAFTIR', 'QUENDO')} LUDOKE`),
          p(`RASPUM ${comment('MIBLOR', 'HEKSAN', 'c2')}SEGLIN<office:annotation-end office:name="c2"/> TOVRAK`),
        ].join(''),
      }),
      'ZAFTIR QUENDO MIBLOR HEKSAN',
      'BEMIRA LUDOKE RASPUM SEGLIN TOVRAK',
    ),
  '3': () =>
    is(
      odt({ body: p(`DULPAS ${comment('HTML:&lt;p&gt;VERKOL&lt;/p&gt;')} ${comment('&lt;!--JUNTEB--&gt;')} FIGRAN`) }),
      'VERKOL JUNTEB',
      'DULPAS FIGRAN',
    ),
  '4': () =>
    is(
      odt({
        body: [
          changes(region('c1', 'deletion', p('PIRNET'), 'TRIMOK'), region('c2', 'deletion', p('QUASTI') + p('LOBRUN'))),
          p(`BOSKAL ${at('c1')} GOMVUS`),
          p(`MELDOR ${at('c2')} SERVIK`),
        ].join(''),
      }),
      'PIRNET QUASTI LOBRUN TRIMOK',
      'BOSKAL GOMVUS MELDOR SERVIK',
    ),
  '5': () =>
    is(
      odt({
        header: changes(region('h1', 'deletion', p('IVAPOR'))) + p(`RUNDAS ${at('h1')}`),
        footer: changes(region('f1', 'deletion', p('ZUTHIN'))) + p(`CLOMBE ${at('f1')}`),
        body: [
          changes(region('c1', 'deletion', p('OBSGAR')), region('c2', 'deletion', p('ASKOVI'))),
          cells(p(`NAPTUL ${at('c1')}`), p('FLIMEK')),
          p(`KRAMPO${footnote(`YELTUD ${at('c2')}`)}`),
        ].join(''),
      }),
      'OBSGAR ASKOVI IVAPOR ZUTHIN',
      'NAPTUL FLIMEK KRAMPO YELTUD RUNDAS CLOMBE',
    ),
  '6': () =>
    is(
      odt({ body: changes(region('c1', 'deletion')) + p(`HUPLOM ${between('c1', 'DETRAV')} GINSOR`) }),
      'DETRAV',
      'HUPLOM GINSOR',
    ),
  '7': () =>
    is(
      odt({
        body:
          changes(region('c1', 'insertion'), region('c2', 'format-change')) +
          p(`PELVAT ${between('c1', 'BRUKON')} ${between('c2', span('T5', 'SOLTIG'))} WEMPAD`),
      }),
      '',
      'PELVAT BRUKON SOLTIG WEMPAD',
    ),
  '8': () =>
    is(
      odt({
        common: paragraphStyle('Base', LINE) + textStyle('MarkBase', LINE) + '<style:style style:name="MarkChild" style:family="text" style:parent-style-name="MarkBase"/>',
        body: [
          p(`MOVRIC ${span('T1', 'KASTOL')}`),
          p(`ORVIDA ${span('MarkChild', 'NEBRUF')}`),
          p('DILMAS', 'Base'),
          p('TEGNOK'),
        ].join(''),
      }),
      'KASTOL NEBRUF DILMAS',
      'MOVRIC ORVIDA TEGNOK',
    ),
  '9': () =>
    is(
      odt({
        // the same style name as in content.xml, with other properties
        pageStyles: paragraphStyle('P1', NO_LINE),
        header: p('MIRTON', 'P1'),
        body: [p(`FRULEN ${span('T2', 'BADOXI')} SUNGET`, 'P2'), p('COVLAP', 'P1'), p('PADREK')].join(''),
      }),
      'FRULEN SUNGET COVLAP',
      'BADOXI PADREK MIRTON',
    ),
  '10': () =>
    is(
      odt({
        body: [
          p(`WABSOL ${span('T3', 'HENKUR')}`),
          `<text:section text:name="Section1" text:display="none">${p('LOTSAF')}</text:section>`,
          p('<text:hidden-paragraph text:condition="ooow:1==1" text:is-hidden="true"/>VOXNEM'),
          p('<text:hidden-text text:condition="ooow:1==1" text:string-value="JARPUL" text:is-hidden="true">JARPUL</text:hidden-text>'),
          p(`GUMTEC ${span('T4', 'RIFODA')}`, 'P3'),
          p('SEBKIN'),
        ].join(''),
      }),
      'HENKUR LOTSAF VOXNEM JARPUL GUMTEC',
      'WABSOL RIFODA SEBKIN',
    ),
  '11': () =>
    is(
      odt({
        header: p('<text:chapter text:display="name" text:outline-level="1">ETSOVU</text:chapter>'),
        body: [
          `<text:table-of-content text:name="Index1" text:protected="true"><text:table-of-content-source text:outline-level="10"/><text:index-body>${p('DASLIM<text:tab/>1')}${p('PUNTEK<text:tab/>1')}</text:index-body></text:table-of-content>`,
          heading(1, `<text:bookmark-start text:name="b1"/>${span('T1', 'KORVAN')}<text:bookmark-end text:name="b1"/>`),
          p('CEMPUR <text:bookmark-ref text:reference-format="text" text:ref-name="b1">AMBRIS</text:bookmark-ref>'),
          p(link('#KORVAN|outline', 'LIVGAR')),
          heading(1, 'NOKTAB'),
        ].join(''),
      }),
      'KORVAN DASLIM PUNTEK AMBRIS ETSOVU',
      'CEMPUR LIVGAR NOKTAB',
    ),
  '12': () => {
    const list = `${XML}<VL:version-list xmlns:VL="http://openoffice.org/2001/versions-list" xmlns:dc="http://purl.org/dc/elements/1.1/"><VL:version-entry VL:title="Version1" VL:comment="HOLVEN" VL:creator="" dc:date-time="2026-01-01T10:00:00"/></VL:version-list>`
    return is(
      odt({
        meta: properties('SARBUN', 'KOMETI', 'PLOVAN', 'DRAXIL', 'UNGERA', 'FOSPIT', 'BELQUO'),
        body: p('VIRGEL'),
        extra: [
          ['VersionList.xml', list, 'text/xml'],
          ['Versions/Version1', odt({ body: p('IRMAST') }), ''],
        ],
      }),
      'SARBUN KOMETI PLOVAN DRAXIL UNGERA FOSPIT BELQUO IRMAST HOLVEN',
      'VIRGEL',
    )
  },
  '13': () => is(written('w'), ...FROM_WORD),
  '14': () => is(written('v'), 'SNAPDO QUIBEN', 'RUVIEK OXTARI HAVLIM'),
  '15a': () => is(written('w', changesShown(true)), ...FROM_WORD),
  '15b': () => is(written('w', changesShown(false)), ...FROM_WORD),
  '16': () =>
    is(
      odt({
        meta: properties('BINGAS', 'CRUVEL', 'MAFTIN', 'ORPHEL', 'STUBRA', 'KLEVON', 'WIMBRA'),
        header: p('<text:title>JOLTAR</text:title>'),
        body: p('GONDIL'),
      }),
      'BINGAS CRUVEL MAFTIN ORPHEL STUBRA KLEVON WIMBRA',
      'GONDIL JOLTAR',
    ),
  '17': () =>
    is(
      odt({
        body: [
          p(`NIRBOL ${link('mailto:ADREMO@example.org', span('T1', 'PRELUK'))}`),
          p(link('https://example.org/SCHOTA', span('T1', 'VUNTAM'))),
          p(link('https://example.org/LEBRIK', `DOSVEN ${span('T1', 'HALMOT')}`)),
        ].join(''),
      }),
      'ADREMO PRELUK SCHOTA VUNTAM HALMOT',
      'NIRBOL DOSVEN LEBRIK',
    ),
  // the last cell adds up the first and the fourth; it lost no words of its own
  '21': () =>
    is(
      odt({
        automatic: CELL_STYLES,
        body: [
          changes(region('t1', 'deletion', p('52938461 EUR'))),
          '<table:table table:name="Table1"><table:table-column table:number-columns-repeated="5"/><table:table-row>',
          `<table:table-cell table:style-name="Currency" office:value-type="currency" office:currency="EUR" office:value="83174215">${p(span('T1', '83174215 EUR'))}</table:table-cell>`,
          money(52938461, at('t1')),
          `<table:table-cell table:style-name="Day" office:value-type="date" office:date-value="2087-03-19">${p(span('T3', '2087-03-19'))}</table:table-cell>`,
          money(61729354, '61729354 EUR'),
          money(144903569, '144903569 EUR', 'ooow:&lt;A1&gt;+&lt;D1&gt;'),
          '</table:table-row></table:table>',
          p('HAUVEK'),
        ].join(''),
      }),
      '83174215 52938461 2087-03-19',
      '61729354 HAUVEK',
    ),
  // one variable is set without being shown and shown later, one is set in struck words
  '22': () =>
    is(
      odt({
        body: [
          '<text:variable-decls><text:variable-decl office:value-type="string" text:name="a"/><text:variable-decl office:value-type="string" text:name="b"/></text:variable-decls>',
          p(`${variable('a', 'ZIRKOV', ' text:display="none"')}MORBAS`),
          p(`QUILAN ${shown('a', 'ZIRKOV')}`),
          p(span('T1', variable('b', 'YBLEND'))),
          p(`FEGRUT ${shown('b', 'YBLEND')}`),
        ].join(''),
      }),
      'YBLEND',
      'MORBAS QUILAN ZIRKOV FEGRUT',
    ),
  // form fields to choose from a list: struck, deleted between two marks, in a hidden paragraph, kept
  '23': () =>
    is(
      odt({
        body: [
          changes(region('c1', 'deletion')),
          p(`TULVEN ${span('T1', dropdown('GRISPO', 'ANDUCK'))}`),
          p(`MERKIT ${between('c1', dropdown('SOLVAN', 'PIDROG'))}`),
          p(`<text:hidden-paragraph text:condition="ooow:1==1" text:is-hidden="true"/>${dropdown('KUMBRE', 'FENZIL')}`),
          p(`BRASTO ${dropdown('OLKIRN', 'WEPSAD')}`),
        ].join(''),
      }),
      'GRISPO ANDUCK SOLVAN PIDROG KUMBRE FENZIL',
      'TULVEN MERKIT BRASTO OLKIRN',
    ),
} satisfies Record<string, () => OdtCase>
