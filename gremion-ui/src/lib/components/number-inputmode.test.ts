// @vitest-environment node
//
// Every number field asks for the number keyboard.
//
// Each <input type="number"> (and the shared <Input type="number">) carries
// inputmode="numeric" (whole numbers) or inputmode="decimal" (amounts with
// decimals). A field whose step allows decimals must be "decimal".
//
// The walk reads the sources where they live: the kernel under gremion-ui/src and
// each module's pages and components under modules/<id>/app (the overlay copies
// the modules produce under gremion-ui/src are the same files and are skipped).
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const UI_SRC = resolve(HERE, '..', '..')
const REPO_ROOT = resolve(UI_SRC, '..', '..')
const MODULES_DIR = join(REPO_ROOT, 'modules')

const posix = (p: string) => p.split(sep).join('/')

function svelteFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const abs = join(dir, name)
    if (statSync(abs).isDirectory()) svelteFiles(abs, out)
    else if (name.endsWith('.svelte')) out.push(abs)
  }
  return out
}

/** Every `<input …>` and `<Input …>` start tag, attribute expressions in braces and quotes respected. */
function fieldTags(source: string): { tag: string; line: number }[] {
  const tags: { tag: string; line: number }[] = []
  const open = /<[iI]nput\b/g
  for (let m = open.exec(source); m; m = open.exec(source)) {
    let depth = 0
    let quote: string | null = null
    let end = -1
    for (let i = m.index + m[0].length; i < source.length; i++) {
      const c = source[i]
      if (quote) {
        if (c === quote) quote = null
      } else if (depth > 0) {
        if (c === '{') depth++
        else if (c === '}') depth--
        else if (c === '"' || c === "'" || c === '`') quote = c
      } else if (c === '{') depth++
      else if (c === '"' || c === "'") quote = c
      else if (c === '>') {
        end = i
        break
      }
    }
    if (end < 0) continue
    tags.push({ tag: source.slice(m.index, end + 1), line: source.slice(0, m.index).split('\n').length })
  }
  return tags
}

const isNumberField = (tag: string) => /\stype=(?:(["'])number\1|\{(["'])number\2\})/.test(tag)
const inputMode = (tag: string) => /\sinputmode=(["'])(numeric|decimal)\1/.exec(tag)?.[2]

/** A literal step of "any" or with a fraction: the field takes decimals. */
function takesDecimals(tag: string): boolean {
  const step = /\sstep=(?:["']([^"']*)["']|\{\s*["']?([^"'}]*?)["']?\s*\})/.exec(tag)
  const value = step?.[1] ?? step?.[2]
  if (value === undefined) return false
  return value === 'any' || (Number.isFinite(Number(value)) && !Number.isInteger(Number(value)))
}

function problem(tag: string): string | null {
  const mode = inputMode(tag)
  if (!mode) return 'no inputmode="numeric" or inputmode="decimal"'
  if (takesDecimals(tag) && mode !== 'decimal') return 'its step takes decimals: inputmode="decimal"'
  return null
}

function sources(): { file: string; source: string }[] {
  const files = new Map<string, string>()
  for (const abs of svelteFiles(UI_SRC)) files.set(posix(relative(REPO_ROOT, abs)), abs)
  if (existsSync(MODULES_DIR)) {
    for (const id of readdirSync(MODULES_DIR)) {
      const appDir = join(MODULES_DIR, id, 'app')
      if (existsSync(appDir)) {
        for (const abs of svelteFiles(appDir)) {
          // The module's copy wins over the overlay copy it produces under gremion-ui/src.
          files.delete('gremion-ui/src/' + posix(relative(appDir, abs)))
          files.set(posix(relative(REPO_ROOT, abs)), abs)
        }
      }
    }
  }
  return [...files].map(([file, abs]) => ({ file, source: readFileSync(abs, 'utf8') }))
}

describe('the scanner behind the walk', () => {
  it('finds both kinds of number field, over several lines', () => {
    const src = `<input type="number" />\n<Input\n  type="number"\n  onchange={(e) => set(e > 1)}\n/>\n<input type="text" />`
    expect(fieldTags(src).filter((t) => isNumberField(t.tag))).toHaveLength(2)
  })

  it('judges the inputmode against the step', () => {
    expect(problem('<input type="number" />')).not.toBeNull()
    expect(problem('<input type="number" inputmode="numeric" />')).toBeNull()
    expect(problem('<input type="number" step="0.01" inputmode="numeric" />')).not.toBeNull()
    expect(problem('<input type="number" step={0.5} inputmode="numeric" />')).not.toBeNull()
    expect(problem('<input type="number" step="any" inputmode="decimal" />')).toBeNull()
  })
})

describe('every number field sets inputmode', () => {
  const numberFields = sources().flatMap(({ file, source }) =>
    fieldTags(source)
      .filter((t) => isNumberField(t.tag))
      .map((t) => ({ where: `${file}:${t.line}`, tag: t.tag })),
  )

  it('finds number fields at all', () => {
    expect(numberFields.length).toBeGreaterThan(0)
  })

  it('each one has inputmode="numeric" or "decimal", matching its step', () => {
    const wrong = numberFields.flatMap(({ where, tag }) => {
      const p = problem(tag)
      return p ? [`${where}: ${p}`] : []
    })
    expect(wrong).toEqual([])
  })
})
