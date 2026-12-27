// @vitest-environment node
// Every handler that deletes either calls requireRecentSignIn or is listed, with a reason, in delete-confirm-exemptions.ts.
//
// Counted as deleting:
//   - an exported DELETE of a +server.ts
//   - POST, PUT and PATCH of a +server.ts whose folder is named after a removal (…/archive, …/revoke, …/reset, …/end-bulk)
//   - a form action of a +page.server.ts named after a removal
//   - the handlers named in EXTRA_HANDLERS
// Module routes are read from modules/*/app/routes. Their overlay copies in gremion-ui/src/routes are left out, so each route counts once,
// whether or not the overlay has run.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { EXEMPTIONS, EXTRA_HANDLERS } from './delete-confirm-exemptions'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../..')
const HELPER = 'requireRecentSignIn'
const HELPER_MODULE = '$lib/server/auth/recent-sign-in'
const REMOVAL = 'delete|remove|revoke|archive|purge|erase|discard|unpublish|retire|reset|wipe|end'
const ACTION_NAME = new RegExp(`^(${REMOVAL})(?![a-z])`)
const FOLDER_NAME = new RegExp(`^(${REMOVAL})(-|$)`)

type Handler = { key: string; wired: boolean }

const posix = (p: string) => p.split(sep).join('/')

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? files(join(dir, d.name)) : d.name === '+server.ts' || d.name === '+page.server.ts' ? [join(dir, d.name)] : [])
}

/** Source files of every route, each once. */
function routeFiles(): string[] {
  const modulesDir = join(ROOT, 'modules')
  const moduleRoots = readdirSync(modulesDir).map((id) => join(modulesDir, id, 'app', 'routes')).filter(existsSync)
  const fromModules = moduleRoots.flatMap((root) => files(root).map((file) => ({ file, rel: posix(relative(root, file)) })))
  const copies = new Set(fromModules.map((f) => f.rel))
  const kernelRoot = join(ROOT, 'gremion-ui', 'src', 'routes')
  const fromKernel = files(kernelRoot).filter((file) => !copies.has(posix(relative(kernelRoot, file))))
  return [...fromKernel, ...fromModules.map((f) => f.file)]
}

function isWired(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === HELPER) return true
  return ts.forEachChild(node, (child) => isWired(child) || undefined) ?? false
}

const exported = (node: ts.Statement) =>
  ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword)

/** The exported names of a source file, each with the declaration that holds its code. */
function exportsOf(source: ts.SourceFile): Map<string, ts.Node> {
  const out = new Map<string, ts.Node>()
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) && exported(node) && node.name) out.set(node.name.text, node)
    else if (ts.isVariableStatement(node) && exported(node)) {
      for (const d of node.declarationList.declarations) if (ts.isIdentifier(d.name)) out.set(d.name.text, d)
    } else if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const e of node.exportClause.elements) out.set(e.name.text, e)
    }
  }
  return out
}

function actionsObject(node: ts.Node | undefined): ts.ObjectLiteralExpression | undefined {
  let value = node && ts.isVariableDeclaration(node) ? node.initializer : undefined
  while (value && (ts.isSatisfiesExpression(value) || ts.isAsExpression(value) || ts.isParenthesizedExpression(value))) value = value.expression
  return value && ts.isObjectLiteralExpression(value) ? value : undefined
}

export function handlersOf(path: string, text: string): Handler[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const imported = source.statements.some((s) =>
    ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === HELPER_MODULE &&
    s.importClause?.namedBindings !== undefined && ts.isNamedImports(s.importClause.namedBindings) &&
    s.importClause.namedBindings.elements.some((e) => e.name.text === HELPER))
  const handler = (name: string, node: ts.Node): Handler => ({ key: `${path}#${name}`, wired: imported && isWired(node) })
  const found: Handler[] = []
  const exports = exportsOf(source)
  if (path.endsWith('/+server.ts')) {
    const folder = path.split('/').at(-2) ?? ''
    for (const [name, node] of exports) {
      const removes = name === 'DELETE' ||
        (/^(POST|PUT|PATCH)$/.test(name) && (FOLDER_NAME.test(folder) || EXTRA_HANDLERS.includes(`${path}#${name}`)))
      if (removes) found.push(handler(name, node))
    }
  } else if (exports.has('actions')) {
    const actions = actionsObject(exports.get('actions'))
    // an actions export this reader cannot take apart must not pass as "no removal in here"
    if (!actions) throw new Error(`${path}: cannot read the actions object`)
    for (const property of actions.properties) {
      if (!property.name) throw new Error(`${path}: a spread in actions hides its names`)
      const name = property.name.getText(source).replace(/^['"]|['"]$/g, '')
      if (ACTION_NAME.test(name) || EXTRA_HANDLERS.includes(`${path}#${name}`)) found.push(handler(name, property))
    }
  }
  return found
}

const handlers = routeFiles().flatMap((file) => handlersOf(posix(relative(ROOT, file)), readFileSync(file, 'utf8')))
const keys = handlers.map((h) => h.key)

describe('delete handlers ask for a recent sign-in', () => {
  it('reads the routes of the kernel and of the modules, each once', () => {
    expect(keys).toContain('gremion-ui/src/routes/api/groups/[id]/+server.ts#DELETE')
    expect(keys).toContain('modules/board/app/routes/api/board/[id]/cards/+server.ts#DELETE')
    expect(keys.filter((k) => k.includes('api/board/[id]/cards/'))).toHaveLength(1)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('every one calls requireRecentSignIn or is listed with a reason', () => {
    expect(handlers.filter((h) => !h.wired && !EXEMPTIONS[h.key]).map((h) => h.key).toSorted()).toEqual([])
  })

  it('no entry is left over: each names a handler that exists and is not wired', () => {
    const open = new Set(handlers.filter((h) => !h.wired).map((h) => h.key))
    expect(Object.keys(EXEMPTIONS).filter((k) => !open.has(k))).toEqual([])
    expect(EXTRA_HANDLERS.filter((k) => !keys.includes(k))).toEqual([])
  })

  it('each entry says why', () => {
    expect(Object.entries(EXEMPTIONS).filter(([, e]) => e.why.trim().length < 10).map(([k]) => k)).toEqual([])
  })
})

describe('the guard reads handlers as intended', () => {
  const IMPORT = "import { requireRecentSignIn } from '$lib/server/auth/recent-sign-in'\n"
  const route = 'x/routes/api/a/+server.ts'

  it('a handler counts as wired only when it calls the imported helper itself', () => {
    const wired = (text: string) => handlersOf(route, text).map((h) => h.wired)
    expect(wired(`${IMPORT}export const DELETE = async ({ locals }) => requireRecentSignIn(locals)`)).toEqual([true])
    expect(wired(`${IMPORT}export async function DELETE({ locals }) { return wrap(() => requireRecentSignIn(locals)) }`)).toEqual([true])
    expect(wired(`${IMPORT}export const DELETE = async () => ok() // requireRecentSignIn(locals)`)).toEqual([false])
    expect(wired(`${IMPORT}export const POST = async ({ locals }) => requireRecentSignIn(locals)\nexport const DELETE = async () => ok()`)).toEqual([false])
    expect(wired('export const DELETE = async ({ locals }) => requireRecentSignIn(locals)')).toEqual([false])
  })

  it('counts removal folders and removal actions, not their restore', () => {
    expect(handlersOf('x/routes/api/a/archive/+server.ts', 'export const POST = 1').map((h) => h.key)).toHaveLength(1)
    expect(handlersOf('x/routes/api/a/unarchive/+server.ts', 'export const POST = 1')).toEqual([])
    expect(handlersOf('x/routes/api/a/end-bulk/+server.ts', 'export const POST = 1').map((h) => h.key)).toHaveLength(1)
    const page = 'x/routes/a/+page.server.ts'
    const actions = 'export const actions = { save: async () => {}, deleteIt: async () => {}, async removeIt() {}, unarchive: async () => {} } satisfies Actions'
    expect(handlersOf(page, actions).map((h) => h.key)).toEqual([`${page}#deleteIt`, `${page}#removeIt`])
    expect(() => handlersOf(page, 'export const actions = build()')).toThrow(/cannot read/)
  })
})
