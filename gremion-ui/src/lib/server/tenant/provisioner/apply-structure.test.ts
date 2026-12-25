// apply-structure: the comparison with what a customer database already holds, and the seed of the tree a request
// carries, over an in-memory store that applies the real planner's operations. The same against PostgreSQL:
// apply-structure.integration.test.ts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertBlueprintIntegrity, labelKey, loadVertical, planSeed, verticalBlueprintSchema, type KindData, type SeedOp, type Vertical } from '@gremion/member-import'
import { checkStructure, DEFAULT_STRUCTURE_KINDS, structureNameKey, type Structure } from '@gremion/provisioning'
import { GREMION_ORG_SCHEMA } from '$lib/server/governance/org-schema'
import {
  applyStructureTree,
  structureBlueprint,
  structureSource,
  type ExistingOffice,
  type ExistingStructure,
  type ExistingStructureUnit,
  type StructureSource,
} from './apply-structure'
import type { OrgStore } from './member-import-adapters'

const vertical = (id: string): Vertical => loadVertical((f) => readFileSync(join(process.cwd(), '..', 'verticals', id, f), 'utf8'), id)

/** A structure as a request carries it, checked: the first unit is the top one. */
function structure(units: Array<Record<string, unknown>>, offices: Array<Record<string, unknown>> = []): Structure {
  const r = checkStructure(
    { start: null, units: units.map((u, i) => (i === 0 ? { kind: 'council', parent: null, ...u } : { kind: 'committee', parent: 0, ...u })), offices },
    { kinds: DEFAULT_STRUCTURE_KINDS, messaging: true, files: true },
  )
  if (!r.ok) throw new Error(JSON.stringify(r.problems))
  return r.structure
}

const TOP = { name: 'Assembly', room: true, folder: true, childTerm: 'Boards' }
const FINANCE = { name: 'Finance', visibility: 'committee_only', authority: 'advisory', kindLabel: 'Panel', childTerm: 'Teams', room: true, folder: true }
const EVENTS = { name: 'Events' }
const AUDIT = { name: 'Audit', parent: 1 }
const CHOIR = { name: 'Choir', kind: 'group', parent: 2 }
const OFFICES = [
  { unit: 0, title: 'Chair', by: 'election' },
  { unit: 1, title: 'Chair', by: 'election' },
  { unit: 1, title: 'Deputy', by: 'appointment' },
]
const wanted = () => structure([TOP, FINANCE, EVENTS, AUDIT, CHOIR], OFFICES)

/** What the customer's database holds, as phase A leaves it (the first body) and the seed changes it. */
function world(topName = 'Assembly') {
  let next = 0
  const unit = (over: Partial<ExistingStructureUnit>): ExistingStructureUnit => ({
    id: `id${++next}`,
    parentId: null,
    name: 'x',
    description: null,
    kind: 'committee',
    visibility: 'all_members',
    authority: 'deciding',
    kindLabel: null,
    childTerm: null,
    wantsMatrixRoom: false,
    wantsNextcloudFolder: false,
    ...over,
  })
  const units: ExistingStructureUnit[] = [unit({ name: topName, kind: 'council' })]
  const offices: ExistingOffice[] = []
  const kinds = new Map<string, KindData>(DEFAULT_STRUCTURE_KINDS.map((k) => [k.key, structuredClone(k)]))
  const state = { config: '{}', writes: 0, stopAfter: Number.POSITIVE_INFINITY }

  const apply = (ops: readonly SeedOp[]) => {
    const ids = new Map<string, string>()
    const counts = { units: { created: 0, adopted: 0, present: 0 }, kinds: { upserted: 0, present: 0 }, seats: { created: 0, present: 0 } }
    for (const op of ops) {
      if (op.type === 'present-kind') counts.kinds.present++
      else if (op.type === 'present-seat') counts.seats.present++
      else if (op.type === 'present') {
        ids.set(op.key, op.id)
        counts.units.present++
      } else {
        if (state.stopAfter-- <= 0) throw new Error('stopped')
        state.writes++
        if (op.type === 'upsert-kind') {
          kinds.set(op.key, op.data)
          counts.kinds.upserted++
        } else if (op.type === 'adopt-root') {
          Object.assign(units.find((u) => u.id === op.id)!, op.patch)
          ids.set(op.key, op.id)
          counts.units.adopted++
        } else if (op.type === 'create') {
          const made = unit({ ...op.data, parentId: op.parentKey === null ? null : ids.get(op.parentKey)! })
          units.push(made)
          ids.set(op.key, made.id)
          counts.units.created++
        } else {
          offices.push({ unitId: ids.get(op.orgUnitKey)!, title: op.data.name, by: op.data.isElected ? 'election' : 'appointment' })
          counts.seats.created++
        }
      }
    }
    return counts
  }

  const store = {
    listUnits: async () => structuredClone(units),
    listCatalog: async () => ({ kinds: [...kinds.values()], seats: offices.map((o) => ({ orgUnitId: o.unitId, name: o.title })) }),
    applySeed: async (ops: readonly SeedOp[]) => apply(ops),
  } as unknown as OrgStore

  const run = (s: Structure = wanted(), source: StructureSource = structureSource(null), modules = { messaging: true, files: true }) =>
    applyStructureTree(s, source, {
      read: async (): Promise<ExistingStructure> => structuredClone({ units, offices }),
      seed: { store, modules, readConfig: () => state.config, writeConfig: (t) => void (state.config = t) },
    })

  /** The tree as names, settings and offices, without ids: what two ways to the same tree must agree on. */
  const tree = () => {
    const path = (u: ExistingStructureUnit): string => (u.parentId === null ? u.name : `${path(units.find((p) => p.id === u.parentId)!)}/${u.name}`)
    return {
      units: units.map(({ id: _id, parentId: _parent, ...u }) => ({ ...u, path: path(units.find((x) => x.id === _id)!) })).sort((a, b) => a.path.localeCompare(b.path)),
      offices: offices.map((o) => `${path(units.find((u) => u.id === o.unitId)!)}: ${o.title} (${o.by})`).sort(),
      kinds: [...kinds.values()].sort((a, b) => a.key.localeCompare(b.key)),
    }
  }
  const named = (name: string) => units.find((u) => u.name === name)!
  return { units, offices, kinds, state, run, tree, named, unit }
}

const applied = async (w: ReturnType<typeof world>, ...args: Parameters<ReturnType<typeof world>['run']>) => {
  const r = await w.run(...args)
  if (r.status !== 'applied') throw new Error(JSON.stringify(r))
  return r
}

/** The answer to a request, and whether it wrote anything at all. */
async function answerTo(w: ReturnType<typeof world>, s: Structure = wanted()) {
  const before = JSON.stringify([w.tree(), w.state.writes, w.state.config])
  const answer = await w.run(s)
  return { answer, wrote: JSON.stringify([w.tree(), w.state.writes, w.state.config]) !== before }
}
const kept = (difference: Record<string, unknown>) => ({ answer: { status: 'kept', difference }, wrote: false })

describe('a tree that is new', () => {
  it('is written as the request says, the first body filled in', async () => {
    const w = world()
    const r = await applied(w)
    expect(r.units).toEqual({ created: 4, adopted: 1, present: 0 })
    expect(r.seats).toEqual({ created: 3, present: 0 })
    expect(w.named('Finance')).toMatchObject({ kind: 'committee', visibility: 'committee_only', authority: 'advisory', kindLabel: 'Panel', childTerm: 'Teams', wantsMatrixRoom: true, wantsNextcloudFolder: true })
    expect(w.tree().units.map((u) => u.path)).toEqual(['Assembly', 'Assembly/Events', 'Assembly/Events/Choir', 'Assembly/Finance', 'Assembly/Finance/Audit'])
    expect(w.tree().offices).toEqual(['Assembly/Finance: Chair (election)', 'Assembly/Finance: Deputy (appointment)', 'Assembly: Chair (election)'])
  })

  it('a second time changes nothing', async () => {
    const w = world()
    await applied(w)
    const writes = w.state.writes
    const again = await applied(w)
    expect(again.units).toEqual({ created: 0, adopted: 0, present: 5 })
    expect(again.seats).toEqual({ created: 0, present: 3 })
    expect(again.kinds).toEqual({ upserted: 0, present: 3 })
    expect(w.state.writes).toBe(writes)
  })

  it('a first body whose name differs only in spacing is the same body', async () => {
    const w = world('  Assembly ')
    await applied(w)
    expect(w.units).toHaveLength(5)
  })
})

describe('a repeat after a stop', () => {
  it('completes the tree without doubles, wherever the stop was', async () => {
    // a starting point with its own labels, so that the kinds are written too
    const source = (): StructureSource => ({ ...structureSource(null), kinds: DEFAULT_STRUCTURE_KINDS.map((k) => ({ ...k, label: `own ${k.key}` })) })
    const whole = world()
    await applied(whole, wanted(), source())
    const writes = whole.state.writes
    expect(writes).toBe(3 + 1 + 4 + 3) // kinds, the top unit, the other units, the offices
    for (let stop = 0; stop < writes; stop++) {
      const w = world()
      w.state.stopAfter = stop
      await expect(w.run(wanted(), source())).rejects.toThrow('stopped')
      w.state.stopAfter = Number.POSITIVE_INFINITY
      await applied(w, wanted(), source())
      expect(w.tree(), `stopped after ${stop} writes`).toEqual(whole.tree())
    }
  })

  it('after the second unit: the two are found and the rest is made', async () => {
    const w = world()
    w.state.stopAfter = 3 // the first body filled in, then Finance and Events
    await expect(w.run()).rejects.toThrow('stopped')
    expect(w.units.map((u) => u.name)).toEqual(['Assembly', 'Finance', 'Events'])
    w.state.stopAfter = Number.POSITIVE_INFINITY
    expect((await applied(w)).units).toEqual({ created: 2, adopted: 0, present: 3 })
  })
})

describe('a tree of an earlier request is kept', () => {
  const others: Array<[string, Record<string, unknown>, string]> = [
    ['kind', { ...FINANCE, kind: 'group' }, 'kind'],
    ['visibility', { ...FINANCE, visibility: 'all_members' }, 'visibility'],
    ['authority', { ...FINANCE, authority: 'deciding' }, 'authority'],
    ['own label', { ...FINANCE, kindLabel: 'Desk' }, 'kindLabel'],
    ['own label, taken away', { ...FINANCE, kindLabel: null }, 'kindLabel'],
    ['label for the units below', { ...FINANCE, childTerm: 'Crews' }, 'childTerm'],
    ['room', { ...FINANCE, room: false }, 'room'],
    ['folder', { ...FINANCE, folder: false }, 'folder'],
    ['spelling of the name', { ...FINANCE, name: 'FINANCE' }, 'name'],
  ]
  it.each(others)('another %s of a unit', async (_what, finance, setting) => {
    const w = world()
    await applied(w)
    // the group holds no office, so the offices of Finance go with its kind
    const offices = finance.kind === 'group' ? [OFFICES[0]!] : OFFICES
    const units = finance.kind === 'group' ? [TOP, finance, EVENTS, { ...AUDIT, kind: 'group' }, CHOIR] : [TOP, finance, EVENTS, AUDIT, CHOIR]
    expect(await answerTo(w, structure(units, offices))).toEqual(kept({ code: 'unit_differs', unit: 1, setting }))
  })

  it('a room or a folder that was not asked for before is not added to an existing unit below the top', async () => {
    const w = world()
    await applied(w)
    expect(await answerTo(w, structure([TOP, FINANCE, { ...EVENTS, room: true }, AUDIT, CHOIR], OFFICES))).toEqual(kept({ code: 'unit_differs', unit: 2, setting: 'room' }))
    expect(await answerTo(w, structure([TOP, FINANCE, { ...EVENTS, folder: true }, AUDIT, CHOIR], OFFICES))).toEqual(kept({ code: 'unit_differs', unit: 2, setting: 'folder' }))
  })

  it('the request names another top unit', async () => {
    const w = world()
    await applied(w)
    expect(await answerTo(w, structure([{ ...TOP, name: 'Senate' }, FINANCE, EVENTS, AUDIT, CHOIR], OFFICES))).toEqual(kept({ code: 'top_name', unit: 0 }))
  })

  it('the top unit has a room, a folder or a label the request does not ask for', async () => {
    const w = world()
    await applied(w)
    const top = (over: Record<string, unknown>) => structure([{ ...TOP, ...over }, FINANCE, EVENTS, AUDIT, CHOIR], OFFICES)
    expect(await answerTo(w, top({ room: false }))).toEqual(kept({ code: 'unit_differs', unit: 0, setting: 'room' }))
    expect(await answerTo(w, top({ folder: false }))).toEqual(kept({ code: 'unit_differs', unit: 0, setting: 'folder' }))
    expect(await answerTo(w, top({ childTerm: 'Crews' }))).toEqual(kept({ code: 'unit_differs', unit: 0, setting: 'childTerm' }))
    expect(await answerTo(w, top({ childTerm: null }))).toEqual(kept({ code: 'unit_differs', unit: 0, setting: 'childTerm' }))
  })

  it('but a room, a folder and a label that the top unit does not have yet are filled in', async () => {
    const w = world()
    const bare = structure([{ name: 'Assembly' }, FINANCE, EVENTS, AUDIT, CHOIR], OFFICES)
    await applied(w, bare)
    const r = await applied(w)
    expect(r.units).toEqual({ created: 0, adopted: 1, present: 4 })
    expect(w.units[0]).toMatchObject({ childTerm: 'Boards', wantsMatrixRoom: true, wantsNextcloudFolder: true })
  })

  it('a unit the request does not have', async () => {
    const w = world()
    await applied(w)
    expect(await answerTo(w, structure([TOP, FINANCE, EVENTS, AUDIT], OFFICES))).toEqual(kept({ code: 'unit_extra' }))
  })

  it('a unit under another parent', async () => {
    const w = world()
    await applied(w)
    expect(await answerTo(w, structure([TOP, FINANCE, EVENTS, { ...AUDIT, parent: 2 }, CHOIR], OFFICES))).toEqual(kept({ code: 'unit_extra' }))
  })

  it('an office the request does not have', async () => {
    const w = world()
    await applied(w)
    expect(await answerTo(w, structure([TOP, FINANCE, EVENTS, AUDIT, CHOIR], OFFICES.slice(0, 2)))).toEqual(kept({ code: 'office_extra', unit: 1 }))
  })

  it('an office is elected in one and appointed in the other', async () => {
    const w = world()
    await applied(w)
    expect(await answerTo(w, structure([TOP, FINANCE, EVENTS, AUDIT, CHOIR], [OFFICES[0]!, OFFICES[1]!, { ...OFFICES[2]!, by: 'election' }]))).toEqual(kept({ code: 'office_differs', office: 2 }))
  })

  it('an office title is spelled differently', async () => {
    const w = world()
    await applied(w)
    expect(await answerTo(w, structure([TOP, FINANCE, EVENTS, AUDIT, CHOIR], [OFFICES[0]!, OFFICES[1]!, { ...OFFICES[2]!, title: 'DEPUTY' }]))).toEqual(kept({ code: 'office_differs', office: 2 }))
  })

  it('but a request that holds more is completed: a further unit and a further office', async () => {
    const w = world()
    await applied(w)
    const more = structure([TOP, FINANCE, EVENTS, AUDIT, CHOIR, { name: 'Press' }], [...OFFICES, { unit: 2, title: 'Speaker', by: 'election' }])
    const r = await applied(w, more)
    expect(r.units).toEqual({ created: 1, adopted: 0, present: 5 })
    expect(r.seats).toEqual({ created: 1, present: 3 })
  })
})

describe('what was changed in the app is kept', () => {
  const after = async () => {
    const w = world()
    await applied(w)
    return w
  }

  it('a renamed unit', async () => {
    const w = await after()
    w.named('Events').name = 'Festivals'
    // Events is missing and Festivals is nobody's: nothing is written, so no second Events appears
    expect(await answerTo(w)).toEqual(kept({ code: 'unit_extra' }))
    expect(w.units).toHaveLength(5)
  })

  it('a renamed top unit', async () => {
    const w = await after()
    w.units[0]!.name = 'Senate'
    expect(await answerTo(w)).toEqual(kept({ code: 'top_name', unit: 0 }))
  })

  it('an added unit, an added second top unit, a second unit of one name', async () => {
    for (const over of [{ name: 'Press' }, { name: 'Office', parentId: null }, { name: 'events' }]) {
      const w = await after()
      w.units.push(w.unit({ parentId: w.units[0]!.id, ...over }))
      expect(await answerTo(w)).toEqual(kept({ code: 'unit_extra' }))
    }
  })

  it('a description, which a request never carries', async () => {
    const w = await after()
    w.named('Events').description = 'Parties'
    expect(await answerTo(w)).toEqual(kept({ code: 'unit_differs', unit: 2, setting: 'description' }))
  })

  it('an added office, a renamed office, a second office of one title', async () => {
    const added = await after()
    added.offices.push({ unitId: added.named('Events').id, title: 'Speaker', by: 'election' })
    expect(await answerTo(added)).toEqual(kept({ code: 'office_extra', unit: 2 }))
    const renamed = await after()
    renamed.offices[0]!.title = 'President'
    expect(await answerTo(renamed)).toEqual(kept({ code: 'office_extra', unit: 0 }))
    const twice = await after()
    twice.offices.push({ ...twice.offices[0]! })
    expect(await answerTo(twice)).toEqual(kept({ code: 'office_extra', unit: 0 }))
  })

  it('an office that is filled in neither way a request knows', async () => {
    const w = await after()
    w.offices[0]!.by = 'other'
    expect(await answerTo(w)).toEqual(kept({ code: 'office_differs', office: 0 }))
  })

  it('an office that was never made is made, not kept', async () => {
    const w = await after()
    w.offices.splice(0, 1)
    expect((await applied(w)).seats).toEqual({ created: 1, present: 2 })
  })
})

// Labels of the kind catalogue belong to the starting point, not to the tree: the seed sets them. A kind an earlier
// request added stays, because the seed never removes one.
describe('kinds that differ only in their labels', () => {
  const simple = () => structure([{ name: 'Assembly' }, { name: 'Finance' }])
  const municipal = () => structureSource(vertical('municipal'))

  it('the labels of the starting point replace the ones every database starts with', async () => {
    const w = world()
    await applied(w, simple(), municipal())
    expect([w.kinds.get('council')!.label, w.kinds.get('committee')!.label]).toEqual(['Gemeinderat', 'Ausschuss'])
  })

  it('the labels of an earlier request are replaced, the tree is not kept for them', async () => {
    const w = world()
    await applied(w, simple(), municipal())
    const r = await applied(w, simple())
    expect(r.units).toEqual({ created: 0, adopted: 0, present: 2 })
    expect(r.kinds.upserted).toBeGreaterThan(0)
    expect([w.kinds.get('council')!.label, w.kinds.get('committee')!.label]).toEqual(['Gremium', 'Referat'])
    expect(w.kinds.has('district_council')).toBe(true)
  })

  it('a tree that is kept leaves the labels as they are', async () => {
    const w = world()
    await applied(w, simple(), municipal())
    expect((await w.run(structure([{ name: 'Assembly' }]))).status).toBe('kept')
    expect(w.kinds.get('committee')!.label).toBe('Ausschuss')
  })
})

describe('the wording of the starting point', () => {
  const source = (): StructureSource => ({ ...structureSource(null), wording: { committee: 'Board' } })
  it('is merged into the customer configuration with the tree, and not where the tree is kept', async () => {
    const w = world()
    await applied(w, wanted(), source())
    expect(JSON.parse(w.state.config)).toEqual({ terms: { committee: 'Board' } })
    const other = world()
    await applied(other)
    await other.run(structure([TOP]), source())
    expect(other.state.config).toBe('{}')
  })
})

describe('the blueprint built from a request', () => {
  // the kernel model stores how an office is filled from electionMethod, the old one from both
  it('has an elected office filled by election and an appointed one by hand', () => {
    const s = structure([TOP], [{ unit: 0, title: 'Chair', by: 'election' }, { unit: 0, title: 'Deputy', by: 'appointment' }])
    expect(structureBlueprint(s, DEFAULT_STRUCTURE_KINDS).seats.map((o) => [o.name, o.electionMethod, o.isElected])).toEqual([
      ['Chair', 'helios', true],
      ['Deputy', 'manual', false],
    ])
  })

  it.each(['stura', 'municipal', 'university'])('of the starting point of %s is one the vertical loader would accept', (id) => {
    const v = vertical(id)
    const units = v.start.orgUnits.map((u) => ({
      name: u.name,
      kind: u.kind,
      parent: u.parentKey === null ? null : v.start.orgUnits.findIndex((p) => p.key === u.parentKey),
      visibility: u.visibility,
      room: u.wantsMatrixRoom,
      folder: u.wantsNextcloudFolder,
      childTerm: u.childTerm ?? null,
      kindLabel: u.kindLabel ?? null,
      authority: u.authority ?? 'deciding',
    }))
    const offices = v.start.seats.map((s) => ({ unit: v.start.orgUnits.findIndex((u) => u.key === s.orgUnitKey), title: s.name, by: s.isElected ? 'election' : 'appointment' }))
    const source = structureSource(v)
    const checked = checkStructure({ start: id, units, offices }, { kinds: source.kinds, messaging: true, files: true })
    expect(checked).toMatchObject({ ok: true })
    if (!checked.ok) return
    const bp = structureBlueprint(checked.structure, source.kinds)
    expect(() => assertBlueprintIntegrity(verticalBlueprintSchema.parse(bp))).not.toThrow()
    // and the planner places every one of its units and offices under a fresh first body
    const ops = planSeed(bp, [{ id: 'root', parentId: null, name: bp.orgUnits[0]!.name, childTerm: null, wantsMatrixRoom: false, wantsNextcloudFolder: false }], { messaging: true, files: true })
    expect(ops.filter((o) => o.type === 'create')).toHaveLength(units.length - 1)
    expect(ops.filter((o) => o.type === 'create-seat')).toHaveLength(offices.length)
  })
})

describe('the rules say what the code elsewhere says', () => {
  it('the default kinds are the ones every customer database starts with', () => {
    expect(Object.fromEntries(DEFAULT_STRUCTURE_KINDS.map((k) => [k.key, k]))).toEqual(GREMION_ORG_SCHEMA.kinds)
    expect(structureSource(null).kinds).toEqual(DEFAULT_STRUCTURE_KINDS)
    // a starting point without its own kinds has the default ones
    expect(structureSource(vertical('stura')).kinds).toEqual(DEFAULT_STRUCTURE_KINDS)
  })

  it('two names are the same to the rules exactly when they are to the seed', () => {
    for (const raw of ['  Bu\u0308ro   NORD ', 'b\u00fcro nord', 'AG\tSport', 'Stra\u00dfe', 'STRASSE', '\u0130stanbul', 'a\u00a0b']) {
      expect(structureNameKey(raw)).toBe(labelKey(raw))
    }
  })
})
