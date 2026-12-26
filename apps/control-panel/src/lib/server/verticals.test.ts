// The panel offers every vertical that lies under verticals/ at the repository root. The list is read when the
// panel is built, so the folder has to be in the build context of its image and copied before the build.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { VERTICAL_ID } from '../members'
import { checkStructure, DEFAULT_STRUCTURE_KINDS } from '../structure-rules'
import { isKnownVertical, startingPointsOf, STARTING_POINTS, VERTICALS, verticalsOf } from './verticals'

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

describe('the starting points of a new customer', () => {
  const json = (id: string, file: string) => JSON.parse(readFileSync(join(DIR, id, file), 'utf8'))
  const startOf = (id: string) => json(id, (json(id, 'vertical.json') as { start: string }).start)

  it('are one per vertical, read from the file its manifest names as the start', () => {
    expect(STARTING_POINTS.map((p) => p.id)).toEqual(folders)
    for (const p of STARTING_POINTS) {
      const start = startOf(p.id) as { orgUnits: { name: string }[]; seats: { name: string }[]; orgSchema?: unknown }
      expect(p.units.map((u) => u.name).sort(), p.id).toEqual(start.orgUnits.map((u) => u.name).sort())
      expect(p.offices.map((o) => o.title), p.id).toEqual(start.seats.map((s) => s.name))
      expect(p.kinds, p.id).toEqual(start.orgSchema ?? DEFAULT_STRUCTURE_KINDS)
    }
  })

  it('each passes the rules as it stands, with chat and files on', () => {
    for (const p of STARTING_POINTS) {
      const checked = checkStructure({ start: p.id, units: p.units, offices: p.offices }, { kinds: p.kinds, messaging: true, files: true })
      expect(checked.ok ? [] : checked.problems, p.id).toEqual([])
      expect(p.units[0]!.parent, p.id).toBeNull()
    }
  })

  it('puts a parent before its units whatever the order of the file, and reads the offices', () => {
    const unit = (key: string, parentKey: string | null, over: Record<string, unknown> = {}) => ({
      key, name: key.toUpperCase(), kind: parentKey === null ? 'council' : 'committee', parentKey, visibility: 'all_members' as 'all_members' | 'committee_only', wantsMatrixRoom: false, wantsNextcloudFolder: true, childTerm: null, ...over,
    })
    const [point] = startingPointsOf(
      { '../verticals/zz/vertical.json': { id: 'zz', name: 'Z', start: 'start.json' } },
      {
        '../verticals/zz/start.json': {
          orgUnits: [
            unit('audit', 'board'),
            unit('board', 'top', { visibility: 'committee_only', kindLabel: 'Panel', authority: 'advisory' }),
            unit('top', null),
            unit('circle', 'top', { kind: 'group', wantsNextcloudFolder: false }),
          ],
          seats: [
            { orgUnitKey: 'board', name: 'Chair', electionMethod: 'helios', isElected: true },
            { orgUnitKey: 'top', name: 'Clerk', electionMethod: 'manual', isElected: false },
            // elected only where both say so
            { orgUnitKey: 'top', name: 'Deputy', electionMethod: 'manual', isElected: true },
            { orgUnitKey: 'top', name: 'Steward', electionMethod: 'helios', isElected: false },
          ],
        },
      },
    )
    expect(point!.units.map((u) => [u.name, u.parent])).toEqual([['TOP', null], ['BOARD', 0], ['AUDIT', 1], ['CIRCLE', 0]])
    expect(point!.units[3]).toMatchObject({ kind: 'group', folder: false })
    expect(point!.units[1]).toEqual({ name: 'BOARD', kind: 'committee', parent: 0, visibility: 'committee_only', room: false, folder: true, childTerm: null, kindLabel: 'Panel', authority: 'advisory' })
    expect(point!.offices).toEqual([
      { unit: 1, title: 'Chair', by: 'election' },
      { unit: 0, title: 'Clerk', by: 'appointment' },
      { unit: 0, title: 'Deputy', by: 'appointment' },
      { unit: 0, title: 'Steward', by: 'appointment' },
    ])
  })

  it('a manifest that names a start file the build does not hold is refused', () => {
    expect(() => startingPointsOf({ '../verticals/zz/vertical.json': { id: 'zz', name: 'Z', start: 'start.json' } }, {})).toThrow('verticals/zz')
  })
})
