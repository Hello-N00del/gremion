// The panel offers every vertical that lies under verticals/ at the repository root. The list is read when the
// panel is built, so the folder has to be in the build context of its image and copied before the build.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { VERTICAL_ID } from '../members'
import { isKnownVertical, VERTICALS, verticalsOf } from './verticals'

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const DIR = join(APP, '..', '..', 'verticals')
const folders = readdirSync(DIR, { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(DIR, e.name, 'vertical.json')))
  .map((e) => e.name)
  .sort()
const nameOf = (id: string): string => (JSON.parse(readFileSync(join(DIR, id, 'vertical.json'), 'utf8')) as { name: string }).name

describe('the verticals the panel offers', () => {
  it('are exactly the folders under verticals/, each with its own name and id', () => {
    expect(folders.length).toBeGreaterThanOrEqual(3)
    expect(VERTICALS).toEqual(folders.map((id) => ({ id, label: `${nameOf(id)} (${id})` })))
    for (const v of VERTICALS) expect(v.id).toMatch(VERTICAL_ID)
  })
  it('isKnownVertical accepts exactly these ids', () => {
    for (const id of folders) expect(isKnownVertical(id), id).toBe(true)
    for (const v of ['', 'Stura', 'stura ', 'nosuch', 'stura;ls', '-x', 'README.md']) expect(isKnownVertical(v), v).toBe(false)
  })
  it('a manifest without its folder name as id, or without a name, is refused by folder', () => {
    const bad: unknown[] = [null, {}, { name: 'X' }, { id: 'other', name: 'X' }, { id: 'zbad' }, { id: 'zbad', name: '' }, { id: 'zbad', name: 7 }]
    for (const manifest of bad) {
      const read = () => verticalsOf({ '../verticals/zbad/vertical.json': manifest as { id: string; name: string } })
      expect(read, JSON.stringify(manifest)).toThrow('verticals/zbad/vertical.json')
    }
    // the folder itself has to be an id the panel accepts back from the form
    expect(() => verticalsOf({ '../verticals/Z_bad/vertical.json': { id: 'Z_bad', name: 'X' } })).toThrow('verticals/Z_bad/vertical.json')
  })
  it('a build without the folder is refused', () => {
    expect(() => verticalsOf({})).toThrow('without verticals/')
  })
  it('the image copies the folder before it builds the panel', () => {
    const builder = readFileSync(join(APP, 'Dockerfile'), 'utf8').split(/^(?=FROM\s)/m).find((s) => /\bAS\s+builder\b/.test(s))!
    const copy = builder.search(/^COPY\s+verticals\s+\.\/verticals\/?\s*$/m)
    const build = builder.search(/^RUN\s+pnpm build\s*$/m)
    expect(build).toBeGreaterThan(-1)
    expect(copy).toBeGreaterThan(-1)
    expect(copy).toBeLessThan(build)
  })
})
