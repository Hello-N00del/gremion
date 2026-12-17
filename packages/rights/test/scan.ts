// The source scan behind the coverage tests: every place the code decides by a role name or a group name, outside tests,
// seeds, generated files, the module overlay copies and the rights package itself.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ALLOWLIST } from '../src/allowlist.ts'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

// ---------------------------------------------------------------------------------------------------------------
// The scan: every place the code decides by a role name or a group name, outside tests, seeds, generated files,
// the module overlay copies and the rights package itself.
// ---------------------------------------------------------------------------------------------------------------

const SKIP_DIRS = new Set(['node_modules', '.svelte-kit', 'dist', 'build', 'coverage', 'generated', 'fixtures', 'test', 'tests', '__tests__'])
const SOURCE = /\.(ts|svelte|js|mjs)$/
export const NOT_SOURCE = /(\.(test|spec|testkit)\.[a-z]+$|\.d\.ts$|\.generated\.[a-z]+$)/
// seed data under lib/server/seed (kernel and modules) is data, not a decision; the route api/setup/seed is scanned
const SEED_DIR = /(^|\/)lib\/server\/seed\//
const RIGHTS_SRC = 'packages/rights/src/'

function scanRoots(): string[] {
  const roots = ['gremion-ui/src']
  for (const m of readdirSync(join(ROOT, 'modules'))) for (const s of ['app', 'src']) roots.push(`modules/${m}/${s}`)
  for (const p of readdirSync(join(ROOT, 'packages'))) roots.push(`packages/${p}/src`)
  return roots.filter((r) => existsSync(join(ROOT, r)))
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(join(ROOT, dir)).sort()) {
    if (SKIP_DIRS.has(name)) continue
    const rel = `${dir}/${name}`
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out)
    else if (SOURCE.test(name) && !NOT_SOURCE.test(name)) out.push(rel)
  }
}

/** gremion-ui/src/<rest> is a generated copy when modules/<m>/app/<rest> exists: the module source is the file that counts. */
function isOverlayCopy(rel: string): boolean {
  if (!rel.startsWith('gremion-ui/src/')) return false
  const rest = rel.slice('gremion-ui/src/'.length)
  return readdirSync(join(ROOT, 'modules')).some((m) => existsSync(join(ROOT, 'modules', m, 'app', rest)))
}

/**
 * Blank out the comments (line, block, HTML) and keep everything else, line numbers intact. A small scanner, not a regex pass:
 * a `/*` inside a line comment or a string opens nothing, and a `//` inside a string (a URL) closes nothing. A quote opens a string
 * up to its twin on the same line (a template literal may span lines); a quote that never closes ends with its line, which is
 * what an apostrophe in markup text does. A `//` right after a colon is a URL, not a comment.
 */
export function stripComments(src: string): string {
  const blank = (t: string): string => t.replace(/[^\n]/g, ' ')
  let out = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]!
    const two = src.slice(i, i + 2)
    if (two === '/*') {
      const end = src.indexOf('*/', i + 2)
      const stop = end < 0 ? src.length : end + 2
      out += blank(src.slice(i, stop)); i = stop
    } else if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4)
      const stop = end < 0 ? src.length : end + 3
      out += blank(src.slice(i, stop)); i = stop
    } else if (two === '//' && src[i - 1] !== ':') {
      let stop = src.indexOf('\n', i)
      if (stop < 0) stop = src.length
      out += blank(src.slice(i, stop)); i = stop
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < src.length && src[j] !== c && (c === '`' || src[j] !== '\n')) j += src[j] === '\\' ? 2 : 1
      const stop = Math.min(j + 1, src.length)
      out += src.slice(i, stop); i = stop
    } else {
      out += c; i++
    }
  }
  return out
}

// The patterns. 'finance' as a bare string literal is far too common (schema names, module ids); it counts only on a
// line that also speaks of a role.
const PATTERNS: readonly RegExp[] = [
  /\bhasRole\(/,
  /\broles\.(includes|some)\(/,
  /\bRole\.[A-Za-z]+/,
  /['"](it-admin|council-admin|vorstand|auditor)['"]/,
  /\bgroups\.(includes|has)\(/,
  /\bhasAny\(/,
  /\bcanAccess\(/,
  /\b(canApproveAny|canEditBudget|canApproveBudget|canConfigureFints|canManageSubOrgs)\(/,
]
const FINANCE_ROLE_LITERAL = /['"]finance['"]/

const isHitLine = (l: string): boolean => PATTERNS.some((p) => p.test(l)) || (FINANCE_ROLE_LITERAL.test(l) && /role/i.test(l))

export function hitsOf(src: string): number[] {
  const hits: number[] = []
  stripComments(src).split('\n').forEach((l, i) => { if (isHitLine(l)) hits.push(i + 1) })
  return hits
}

/** The hit lines as text (comment-stripped, trimmed), in source order: what a scan hit is, independent of its line number. */
export function hitTextsOf(src: string): string[] {
  return stripComments(src).split('\n').filter(isHitLine).map((l) => l.trim())
}

export interface ScanResult { files: string[]; hitFiles: Map<string, number[]>; hitTexts: Map<string, string[]> }
export function scan(): ScanResult {
  const files: string[] = []
  for (const r of scanRoots()) walk(r, files)
  const kept = files.filter((f) => !isOverlayCopy(f) && !SEED_DIR.test(f) && !f.startsWith(RIGHTS_SRC))
  const hitFiles = new Map<string, number[]>()
  const hitTexts = new Map<string, string[]>()
  for (const f of kept) {
    const src = readFileSync(join(ROOT, f), 'utf8')
    const hits = hitsOf(src)
    if (hits.length > 0) { hitFiles.set(f, hits); hitTexts.set(f, hitTextsOf(src)) }
  }
  return { files: kept, hitFiles, hitTexts }
}

export const pathOf = (site: string): string => site.slice(0, site.indexOf('#'))
export const allowed = (file: string): boolean =>
  ALLOWLIST.some((a) => (a.file.endsWith('/**') ? file.startsWith(a.file.slice(0, -2)) : a.file === file))
