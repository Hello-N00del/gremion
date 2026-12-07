// Which modules cannot run on this install, and why. One helper (module-availability.ts) is the single source
// for the customer page, its enable action and the create form. The panel image cannot read the repository,
// so its facts are a table in the helper; the first block here pins every column of that table against the
// file the fact comes from, so a change in the platform fails here until the table follows.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MODULE_FACTS, UNAVAILABLE_CODES, UNAVAILABLE_LABEL, moduleUnavailability } from './module-availability'
import { DENY_REASONS } from './server/requests'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..')
const read = (p: string): string => readFileSync(join(REPO, p), 'utf8')

describe('the facts table is the platform facts (no second list that can drift)', () => {
  const ids = readdirSync(join(REPO, 'modules'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()

  it('has exactly one row per module of the catalogue (modules/<id>)', () => {
    expect(Object.keys(MODULE_FACTS).sort()).toEqual(ids)
  })
  it('deployable is the pilot flag of infra/host/module-profiles.json (a service for it is part of this install)', () => {
    const profiles = JSON.parse(read('infra/host/module-profiles.json')).modules as Record<string, { pilot: boolean }>
    for (const id of ids) expect([id, MODULE_FACTS[id]!.deployable]).toEqual([id, profiles[id]!.pilot])
  })
  it('appHalf is whether the module has an app half (modules/<id>/app)', () => {
    for (const id of ids) expect([id, MODULE_FACTS[id]!.appHalf]).toEqual([id, existsSync(join(REPO, 'modules', id, 'app'))])
  })
  it('heldOff is the held-off list of the customer app (gremion-ui/src/lib/modules/held-off.ts)', () => {
    const block = /HELD_OFF_MODULE_IDS[^=]*=\s*Object\.freeze\(\[([^\]]*)\]\)/.exec(read('gremion-ui/src/lib/modules/held-off.ts'))?.[1] ?? ''
    const held = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!).sort()
    expect(held.length).toBeGreaterThan(0)
    expect(ids.filter((id) => MODULE_FACTS[id]!.heldOff).sort()).toEqual(held)
  })
  it("deniedByGate is the gate's deny list (DENY_REASONS)", () => {
    expect(ids.filter((id) => MODULE_FACTS[id]!.deniedByGate).sort()).toEqual(Object.keys(DENY_REASONS).sort())
  })
})

describe('the customer app asks the same helper (Settings > Module and the panel agree)', () => {
  const lf = (s: string): string => s.replace(/\r\n/g, '\n')
  it("gremion-ui/src/lib/modules/availability.ts is a byte-identical copy (the two images share no package)", () => {
    expect(lf(read('gremion-ui/src/lib/modules/availability.ts'))).toBe(lf(read('apps/control-panel/src/lib/module-availability.ts')))
  })
  it("the customer app's module list is filtered by it, not by a list of its own", () => {
    for (const f of ['gremion-ui/src/lib/server/module-switch/service.ts', 'gremion-ui/src/lib/server/module-switch/operator-modules.ts']) {
      expect(read(f)).toMatch(/moduleUnavailability\(/)
    }
  })
})

describe('moduleUnavailability', () => {
  it.each(['elections', 'finance', 'vault', 'handover'])('%s cannot run on this install and says why in one German line', (id) => {
    const u = moduleUnavailability(id)
    expect(u).not.toBeNull()
    expect(u!.label).toBe('Auf dieser Installation nicht verfügbar')
    expect(UNAVAILABLE_LABEL).toBe(u!.label)
    expect(u!.reason).toMatch(/\S/)
    expect(u!.reason).not.toMatch(/\n/)
    expect(u!.reason.length).toBeLessThan(200)
  })
  it('the reasons name the cause (held off, withheld, not built), not one generic line', () => {
    const reasons = ['elections', 'finance', 'vault', 'handover'].map((id) => moduleUnavailability(id)!.reason)
    expect(new Set(reasons).size).toBeGreaterThanOrEqual(3)
  })
  it.each(['board', 'calendar', 'content', 'files', 'messaging', 'publishing', 'votes'])('%s is available: no answer', (id) => {
    expect(moduleUnavailability(id)).toBeNull()
  })
  it('a module the table does not know is not claimed unavailable (the executor gate still decides)', () => {
    expect(moduleUnavailability('nosuch')).toBeNull()
    expect(moduleUnavailability('')).toBeNull()
  })
  describe('for a customer on a secondary host (the allowed ids are passed in)', () => {
    const allowed = ['board', 'calendar', 'votes']
    it.each(['content', 'files', 'messaging', 'publishing'])('%s is unavailable when the install does not allow it there, with one German line', (id) => {
      const u = moduleUnavailability(id, allowed)
      expect(u).not.toBeNull()
      expect(u!.label).toBe(UNAVAILABLE_LABEL)
      expect(u!.reason).toMatch(/zusätzlichen Host/)
      expect(u!.reason).not.toMatch(/\n/)
      expect(u!.reason.length).toBeLessThan(200)
    })
    it.each(allowed)('%s stays available when the install allows it there', (id) => {
      expect(moduleUnavailability(id, allowed)).toBeNull()
    })
    it('an id the install allows is still unavailable when the install itself cannot run it', () => {
      expect(moduleUnavailability('elections', ['elections'])?.reason).toBe(moduleUnavailability('elections')!.reason)
      expect(moduleUnavailability('finance', ['finance'])?.reason).toBe(moduleUnavailability('finance')!.reason)
    })
    it('without the list (own host) the answer is the install-wide one', () => {
      expect(moduleUnavailability('content')).toBeNull()
      expect(moduleUnavailability('content', null)).toBeNull()
    })
    it('an empty list allows nothing', () => {
      expect(moduleUnavailability('board', [])).not.toBeNull()
    })
  })
  it('every answer carries a reason code, and the helper produces every code it lists (the customer app keeps one text per code)', () => {
    const seen = new Set<string>()
    for (const id of Object.keys(MODULE_FACTS)) {
      const u = moduleUnavailability(id, ['board'])
      if (u) seen.add(u.code)
    }
    seen.add(moduleUnavailability('content', ['board'])!.code)
    expect(UNAVAILABLE_CODES).toContain('secondary-host')
    for (const c of seen) expect(UNAVAILABLE_CODES).toContain(c)
    expect(['no-app', 'held-off-no-service', 'held-back-no-service', 'secondary-host'].every((c) => seen.has(c))).toBe(true)
  })
  it('reads only own keys (no prototype names)', () => {
    expect(moduleUnavailability('constructor')).toBeNull()
    expect(moduleUnavailability('__proto__')).toBeNull()
  })
})
