// The rules a customer's structure must meet before anything is created from it.
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { PRINTABLE_TEXT } from '../src/printable-text.ts'
import {
  checkStructure,
  DEFAULT_STRUCTURE_KINDS,
  MAX_STRUCTURE_OFFICES,
  MAX_STRUCTURE_UNITS,
  structureNameKey,
  type StructureContext,
} from '../src/structure-rules.ts'
import { BAD_TREES, GOOD_TREES, type TreeCase } from './structure-trees.ts'

const context = (modules: TreeCase['modules'] = {}): StructureContext => ({ kinds: DEFAULT_STRUCTURE_KINDS, messaging: true, files: true, ...modules })
const problemsOf = (value: unknown, ctx = context()) => {
  const r = checkStructure(value, ctx)
  return r.ok ? [] : r.problems
}

describe('accepted trees', () => {
  it.each(GOOD_TREES)('$name', (c) => {
    expect(problemsOf(c.tree, context(c.modules))).toEqual(c.problems)
    expect(checkStructure(c.tree, context(c.modules)).ok).toBe(true)
  })
})

describe('refused trees', () => {
  it.each(BAD_TREES)('$name', (c) => {
    expect(c.problems.length).toBeGreaterThan(0)
    expect(problemsOf(c.tree, context(c.modules))).toEqual(c.problems)
  })
})

const top = { name: 'Assembly', kind: 'council', parent: null }
const units = (n: number) => [top, ...Array.from({ length: n - 1 }, (_, i) => ({ name: `Board ${i}`, kind: 'committee', parent: 0 }))]
const offices = (n: number) => Array.from({ length: n }, (_, i) => ({ unit: 0, title: `Office ${i}`, by: 'election' }))

describe('the limits', () => {
  it('60 units and 60 offices are accepted', () => {
    expect([MAX_STRUCTURE_UNITS, MAX_STRUCTURE_OFFICES]).toEqual([60, 60])
    expect(problemsOf({ start: null, units: units(60), offices: offices(60) })).toEqual([])
  })
  it('one more of either is refused', () => {
    expect(problemsOf({ start: null, units: units(61), offices: [] })).toEqual([{ code: 'unit_count' }])
    expect(problemsOf({ start: null, units: units(1), offices: offices(61) })).toEqual([{ code: 'office_count' }])
  })
})

describe('the accepted tree as it is handed on', () => {
  it('has every setting filled in and every text normalised', () => {
    const r = checkStructure(
      {
        start: 'stura',
        units: [
          { name: '  The   Assembly ', kind: 'council', parent: null, childTerm: '  Boards ' },
          { name: 'Bu\u0308ro', kind: 'committee', parent: 0, kindLabel: '   ', folder: true },
        ],
        offices: [{ unit: 1, title: ' Chair ', by: 'appointment' }],
      },
      context(),
    )
    expect(r).toEqual({
      ok: true,
      structure: {
        start: 'stura',
        units: [
          { name: 'The Assembly', kind: 'council', parent: null, visibility: 'all_members', room: false, folder: false, childTerm: 'Boards', kindLabel: null, authority: 'deciding' },
          { name: 'B\u00fcro', kind: 'committee', parent: 0, visibility: 'all_members', room: false, folder: true, childTerm: null, kindLabel: null, authority: 'deciding' },
        ],
        offices: [{ unit: 1, title: 'Chair', by: 'appointment' }],
      },
    })
  })
})

describe('the kinds are those of the starting point', () => {
  // a starting point with its own kinds, here without groups
  const own = [
    { key: 'council', allowedParentKinds: [] },
    { key: 'committee', allowedParentKinds: ['council'] },
  ]
  const ctx = { ...context(), kinds: own }
  it('a kind the starting point does not have is unknown', () => {
    expect(problemsOf({ start: 'municipal', units: [top, { name: 'Choir', kind: 'group', parent: 0 }], offices: [] }, ctx)).toEqual([{ code: 'kind_unknown', unit: 1 }])
  })
  it('a place the starting point does not allow is refused', () => {
    const deep = [top, { name: 'Finance', kind: 'committee', parent: 0 }, { name: 'Audit', kind: 'committee', parent: 1 }]
    expect(problemsOf({ start: 'municipal', units: deep, offices: [] }, ctx)).toEqual([{ code: 'kind_place', unit: 2 }])
  })
})

/** Every place where a module pulls in another one, read from its syntax tree: comments and texts do not count. */
function importsOf(source: string): string[] {
  const file = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (n: ts.Node): void => {
    if (
      ts.isImportDeclaration(n) ||
      ts.isImportEqualsDeclaration(n) ||
      ts.isImportTypeNode(n) ||
      (ts.isExportDeclaration(n) && n.moduleSpecifier) ||
      (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || n.expression.getText() === 'require'))
    ) {
      found.push(n.getText())
    }
    ts.forEachChild(n, visit)
  }
  visit(file)
  return found
}

describe('the file stands alone', () => {
  const source = () => readFileSync(new URL('../src/structure-rules.ts', import.meta.url), 'utf8')
  it('imports nothing, so that a copy of it is complete', () => {
    expect(importsOf(source())).toEqual([])
  })
  it.each([
    ['an import', "import { a } from './a.ts'"],
    ['an import over several lines', "import {\n  a,\n  b,\n} from './a.ts'"],
    ['a side-effect import', "import './a.ts'"],
    ['a type import', "import type { A } from './a.ts'"],
    ['an export from', "export * from './a.ts'"],
    ['an export from over several lines', "export {\n  a,\n} from './a.ts'"],
    ['import()', "export const a = () => import('./a.ts')"],
    ['import() of a computed name', 'export const a = (n: string) => import(n)'],
    ['the type of an import()', "export type A = import('./a.ts').A"],
    ['require()', "const a = require('./a.ts')"],
    ['import with require', "import a = require('./a.ts')"],
  ])('the guard sees %s', (_form, line) => {
    expect(importsOf(`// a file\n${line}\n`)).toHaveLength(1)
  })
  it('the guard passes exports of its own and the word in a comment or a text', () => {
    expect(importsOf("// import { a } from './a.ts'\nexport const from = 'import x from y'\nexport { from as b }\n")).toEqual([])
  })
  it('refuses the same characters as every other free text of a new customer', () => {
    expect(source()).toContain(PRINTABLE_TEXT.source)
  })
  it('compares names without regard to case, spacing or the way an accent is written', () => {
    expect(structureNameKey('  Bu\u0308ro   NORD ')).toBe(structureNameKey('b\u00fcro nord'))
    expect(structureNameKey('Nord')).not.toBe(structureNameKey('Sued'))
  })
})
