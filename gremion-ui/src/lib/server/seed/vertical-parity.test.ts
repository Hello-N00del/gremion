// gremion-ui/src/lib/server/seed/vertical-parity.test.ts
// TASK-031 G5: verticals/stura/ (the vertical as DATA, read by @gremion/member-import's
// loader; kernel-owned since the operator decision of 2026-10-27) IS the StuRa blueprint:
// the registry serves STURA_BLUEPRINT@1 from it, there is no second copy in code. What this
// file still guards: the data files load, the registry serves exactly the data, and the
// fictional-people fixture (stura-fixture.ts, test-only) stays consistent with the data
// tree it is layered on. The product repo keeps its own guard against ITS fork.
import { readdirSync, readFileSync } from 'node:fs'
import { loadVertical, planSeed } from '@gremion/member-import'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { STURA_BLUEPRINT } from './stura-fixture'
import { resolveBlueprint } from './blueprint-registry'
import { validateBlueprint } from './org-blueprint'
import { orgSchemaFromBlueprint } from '../governance/org-schema'

const DIR = join(import.meta.dirname, '..', '..', '..', '..', '..', 'verticals', 'stura')
const read = (file: string): unknown => JSON.parse(readFileSync(join(DIR, file), 'utf8'))

describe('verticals/stura loads through the kernel loader', () => {
  it('id stura, its files parse, the blueprint is internally consistent', () => {
    const v = loadVertical((f) => readFileSync(join(DIR, f), 'utf8'), 'stura')
    expect(v.manifest.id).toBe('stura')
    expect(v.blueprint.orgUnits).toHaveLength(11)
    expect(v.blueprint.seats.length).toBeGreaterThan(0)
  })
})

describe('verticals/stura is the StuRa blueprint (G5)', () => {
  const blueprint = read('blueprint.json') as { schema_version: number; orgUnits: unknown[]; seats: unknown[]; orgSchema?: unknown }

  it('vertical.json names its data files and the id stura', () => {
    expect(read('vertical.json')).toEqual({
      schema_version: 1,
      id: 'stura',
      name: expect.any(String),
      blueprint: 'blueprint.json',
      start: 'start.json',
      wording: 'wording.de.json',
      roles: 'roles.json',
    })
  })

  it('the registry serves the data tree and offices unchanged (11 units)', () => {
    const served = resolveBlueprint('STURA_BLUEPRINT@1')
    expect(blueprint.schema_version).toBe(1)
    expect(blueprint.orgUnits).toHaveLength(11)
    expect(served.orgUnits).toEqual(blueprint.orgUnits)
    expect(served.roles).toEqual(blueprint.seats)
    expect(served.orgSchema).toEqual(blueprint.orgSchema)
    expect(served.users).toEqual([])
  })

  it('the people fixture sits on the data tree: it validates, and owns no tree of its own', () => {
    expect(STURA_BLUEPRINT.orgUnits).toEqual(resolveBlueprint('STURA_BLUEPRINT@1').orgUnits)
    const schema = STURA_BLUEPRINT.orgSchema ? orgSchemaFromBlueprint(STURA_BLUEPRINT.orgSchema) : undefined
    expect(validateBlueprint(STURA_BLUEPRINT, schema)).toEqual([])
  })

  it('carries no pointer into code (no blueprintRef, no *_BLUEPRINT token)', () => {
    for (const f of ['vertical.json', 'blueprint.json', 'start.json', 'wording.de.json', 'roles.json']) {
      const text = readFileSync(join(DIR, f), 'utf8')
      expect(text, f).not.toMatch(/blueprint_?ref/i)
      expect(text, f).not.toMatch(/\b[A-Z][A-Z0-9_]*_BLUEPRINT\b/)
    }
  })

  it('wording is a flat string record (StuRa defines no overrides: the code defaults are its terms)', () => {
    const wording = read('wording.de.json') as Record<string, unknown>
    for (const v of Object.values(wording)) expect(typeof v).toBe('string')
  })
})

describe('verticals/stura roles.json: the helper default (PRD-IDN-003)', () => {
  const doc = read('roles.json') as {
    schema_version: number
    roles: Array<{ key: string; importable: boolean; membership_type: string; voting: boolean; capabilities: string[]; withheld: string[] }>
  }
  const role = (k: string) => doc.roles.find((r) => r.key === k)!

  it('member = elected + voting; helper = unelected + non-voting', () => {
    expect(role('member')).toMatchObject({ importable: true, membership_type: 'elected', voting: true })
    expect(role('helper')).toMatchObject({ importable: true, membership_type: 'unelected', voting: false })
  })

  it('five granted, four withheld, no id both granted and withheld', () => {
    const h = role('helper')
    expect(h.capabilities).toEqual(['gov.nonpublic.read', 'gov.agenda_item.propose', 'gov.motion.propose', 'brd.card.own', 'brd.card.be_assigned'])
    expect(h.withheld).toEqual(['gov.vote.cast', 'gov.quorum.count', 'gov.office.hold', 'gov.portfolio.hold'])
    expect(h.capabilities.filter((c) => h.withheld.includes(c))).toEqual([])
  })

  it('role keys are unique', () => {
    const keys = doc.roles.map((r) => r.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('verticals/municipal is the municipal blueprint (data, not code)', () => {
  const MDIR = join(import.meta.dirname, '..', '..', '..', '..', '..', 'verticals', 'municipal')
  const mread = (file: string): unknown => JSON.parse(readFileSync(join(MDIR, file), 'utf8'))

  it('loads through the kernel loader: id municipal, four top-level bodies, three Fraktionen', () => {
    const v = loadVertical((f) => readFileSync(join(MDIR, f), 'utf8'), 'municipal')
    expect(v.manifest.id).toBe('municipal')
    expect(v.blueprint.orgUnits).toHaveLength(7)
    expect(v.blueprint.orgUnits.filter((u) => u.parentKey === null)).toHaveLength(4)
    expect(v.blueprint.caucuses?.caucuses).toHaveLength(3)
    expect(v.blueprint.demoSeeder).toBe('municipal')
  })

  it('carries no person: no user in the data, no caucus member', () => {
    const bp = mread('blueprint.json') as { users?: unknown; memberships?: unknown; caucuses: { caucuses: Array<{ members: unknown[] }> } }
    expect(bp.users).toBeUndefined()
    expect(bp.memberships).toBeUndefined()
    for (const c of bp.caucuses.caucuses) expect(c.members).toEqual([])
    expect(readFileSync(join(MDIR, 'blueprint.json'), 'utf8')).not.toMatch(/@|dev\.admin|councillor/)
  })

  it('carries no pointer into code', () => {
    for (const f of ['vertical.json', 'blueprint.json', 'start.json', 'wording.de.json', 'roles.json']) {
      const text = readFileSync(join(MDIR, f), 'utf8')
      expect(text, f).not.toMatch(/blueprint_?ref/i)
      expect(text, f).not.toMatch(/\b[A-Z][A-Z0-9_]*_BLUEPRINT\b/)
    }
  })
})

// A starting point is what a new customer may begin with: very little, every line editable, no name of an
// organisation or a person. It is separate from the blueprint, which stays the example set.
describe('the starting points of the verticals', () => {
  const ROOT = join(DIR, '..')
  const ids = readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  const load = (id: string) => loadVertical((f) => readFileSync(join(ROOT, id, f), 'utf8'), id)
  const outline = (id: string) => {
    const { start } = load(id)
    const name = new Map(start.orgUnits.map((u) => [u.key, u.name]))
    return {
      units: start.orgUnits.map((u) => ({ name: u.name, kind: u.kind, parent: u.parentKey === null ? null : name.get(u.parentKey) })),
      offices: start.seats.map((s) => `${name.get(s.orgUnitKey)}: ${s.name}`),
    }
  }

  it('every vertical loads and has one', () => {
    expect(ids).toEqual(['municipal', 'stura', 'university'])
    for (const id of ids) expect(load(id).start.orgUnits.length, id).toBeGreaterThan(0)
  })
  it('student council: the council and its board, two offices on the board', () => {
    expect(outline('stura')).toEqual({
      units: [
        { name: 'Studierendenrat', kind: 'council', parent: null },
        { name: 'Vorstand', kind: 'committee', parent: 'Studierendenrat' },
      ],
      offices: ['Vorstand: Vorsitz', 'Vorstand: Stellvertretung'],
    })
  })
  it('university committee: the senate and two offices, and its committees are called Kommission', () => {
    expect(outline('university')).toEqual({
      units: [{ name: 'Senat', kind: 'council', parent: null }],
      offices: ['Senat: Vorsitz', 'Senat: Stellvertretung'],
    })
    expect(load('university').start.orgSchema?.find((k) => k.key === 'committee')?.label).toBe('Kommission')
  })
  it('municipal council: the council alone, with the kinds of the example set', () => {
    expect(outline('municipal')).toEqual({ units: [{ name: 'Gemeinderat', kind: 'council', parent: null }], offices: [] })
    const { start, blueprint } = load('municipal')
    const kinds = (bp: typeof blueprint) => bp.orgSchema?.map((k) => ({ key: k.key, label: k.label, parents: k.allowedParentKinds, canBeRoot: k.canBeRoot }))
    expect(kinds(start)).toEqual(kinds(blueprint))
  })
  it('the seed accepts every starting point on a fresh customer, and a second run changes nothing', () => {
    for (const id of ids) {
      const { start } = load(id)
      const modules = { messaging: true, files: true }
      const root = { id: 'root', parentId: null, name: 'Body', childTerm: null, wantsMatrixRoom: false, wantsNextcloudFolder: false }
      const first = planSeed(start, [root], modules)
      expect(first.filter((o) => o.type === 'create-seat'), id).toHaveLength(start.seats.length)
      expect(first.filter((o) => o.type === 'create'), id).toHaveLength(start.orgUnits.length - 1)

      // what the tenant holds after that run, then the same start again
      const idOf = new Map(start.orgUnits.map((u) => [u.key, u.parentKey === null ? 'root' : u.key]))
      const units = start.orgUnits.map((u) => ({
        ...root,
        id: idOf.get(u.key)!,
        parentId: u.parentKey === null ? null : idOf.get(u.parentKey)!,
        name: u.parentKey === null ? root.name : u.name,
        childTerm: u.childTerm ?? null,
        wantsMatrixRoom: u.wantsMatrixRoom,
        wantsNextcloudFolder: u.wantsNextcloudFolder,
      }))
      const kinds = first.flatMap((o) => (o.type === 'upsert-kind' ? [o.data] : []))
      const seats = start.seats.map((s) => ({ orgUnitId: idOf.get(s.orgUnitKey)!, name: s.name }))
      const again = planSeed(start, units, modules, { kinds, seats })
      expect(again.filter((o) => !o.type.startsWith('present')), id).toEqual([])
      expect(again, id).toHaveLength(first.length)
    }
  })
})
