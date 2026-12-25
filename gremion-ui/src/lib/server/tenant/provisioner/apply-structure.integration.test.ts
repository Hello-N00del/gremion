// apply-structure over a real database with the kernel chain applied (pnpm test:integration): the comparison reads what
// the two roster models really hold, a repeat completes and changes nothing, another tree is kept, and the verb writes
// into a customer that is still being created through that customer's own context.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadVertical, type Vertical } from '@gremion/member-import'
import { checkStructure, tokenFor, type Structure } from '@gremion/provisioning'
import { createTestTenant } from '../../../../../tests/integration/create-test-tenant'
import { structureVerb } from '../../../../../scripts/tenant-provision-structure'
import { getDb } from '../../db'
import type { PgTransaction } from '../../db/tx'
import { createOrgUnit } from '../../governance/org-units-db'
import { resetRolloutCacheForTest } from '../../rollout'
import { setRosterWriter } from '../../roster/cutover-lock'
import { kernelRead } from '../../roster/kernel-read'
import { accounts, clearLegacyRoster, fakeKc, realmKc, resetRosterWorld, sub } from '../../roster/testing/backfill-world'
import { getControlDb } from '../control-db'
import { runControlMigrations } from '../control-migrations'
import { _resetResolutionCacheForTests } from '../registry'
import { applyStructureTree, readExistingStructure, structureSource, type StructureSource } from './apply-structure'
import { inProvisioningContext } from './customer-adapters'
import { adoptKernelRoster } from './kernel-adoption'
import type { OrgStore } from './member-import-adapters'
import { orgStoreForCurrentTenant } from './member-import-kernel'

const vertical = (id: string): Vertical => loadVertical((f) => readFileSync(join(process.cwd(), '..', 'verticals', id, f), 'utf8'), id)
const MODULES = { messaging: true, files: true }

function checked(units: unknown[], offices: unknown[], source: StructureSource): Structure {
  const r = checkStructure({ start: null, units, offices }, { kinds: source.kinds, ...MODULES })
  if (!r.ok) throw new Error(JSON.stringify(r.problems))
  return r.structure
}

/** The starting point of a vertical as a request carries it. */
function startingPoint(v: Vertical): Structure {
  const at = (key: string) => v.start.orgUnits.findIndex((u) => u.key === key)
  const units = v.start.orgUnits.map((u) => ({
    name: u.name,
    kind: u.kind,
    parent: u.parentKey === null ? null : at(u.parentKey),
    visibility: u.visibility,
    room: u.wantsMatrixRoom,
    folder: u.wantsNextcloudFolder,
    childTerm: u.childTerm ?? null,
    kindLabel: u.kindLabel ?? null,
    authority: u.authority ?? 'deciding',
  }))
  const offices = v.start.seats.map((s) => ({ unit: at(s.orgUnitKey), title: s.name, by: s.isElected ? 'election' : 'appointment' }))
  return checked(units, offices, structureSource(v))
}

/** A tree with every setting a request can carry, so that the comparison reads each column back. */
const UNITS = [
  { name: 'Assembly', kind: 'council', parent: null, room: true, folder: true, childTerm: 'Boards' },
  { name: 'Finance', kind: 'committee', parent: 0, visibility: 'committee_only', authority: 'advisory', kindLabel: 'Panel', childTerm: 'Teams', room: true, folder: true },
  { name: 'Events', kind: 'committee', parent: 0 },
  { name: 'Audit', kind: 'committee', parent: 1 },
  { name: 'Choir', kind: 'group', parent: 2 },
]
const OFFICES = [
  { unit: 0, title: 'Chair', by: 'election' },
  { unit: 1, title: 'Chair', by: 'election' },
  { unit: 1, title: 'Deputy', by: 'appointment' },
]
const full = (units: unknown[] = UNITS, offices: unknown[] = OFFICES) => checked(units, offices, structureSource(null))

/** The first body as phase A leaves it. */
const phaseA = (name: string) =>
  createOrgUnit({ name, description: null, parentId: null, kind: 'council', visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false })

/** The move to the kernel roster, as creation runs it: the two administrators, nothing else. */
async function adopt() {
  const council = sub()
  const it_ = sub()
  const kc = fakeKc({ users: accounts(council, it_), roles: { 'council-admin': [council], 'it-admin': [it_] } })
  const realm = realmKc({ [council]: ['council-admin'], [it_]: ['it-admin'] })
  expect((await adoptKernelRoster({ kc: Object.assign({}, kc, realm.kc), nextCommand: 'adopt-kernel-roster x' })).status).toBe('adopted')
}

const store = () => orgStoreForCurrentTenant({ kc: {} as never })
const apply = async (s: Structure, source: StructureSource = structureSource(null), through?: OrgStore) =>
  applyStructureTree(s, source, {
    read: readExistingStructure,
    seed: { store: through ?? (await store()), modules: MODULES, readConfig: () => '{}', writeConfig: () => {} },
  })
const applied = async (...args: Parameters<typeof apply>) => {
  const r = await apply(...args)
  if (r.status !== 'applied') throw new Error(JSON.stringify(r))
  return r
}

/** A store that writes the seed up to and including its `creates`th new unit and then fails. */
function stopping(real: OrgStore, creates: number): OrgStore {
  return {
    ...real,
    async applySeed(ops) {
      let n = 0
      const cut = ops.findIndex((op) => op.type === 'create' && ++n > creates)
      await real.applySeed(ops.slice(0, cut))
      throw new Error('stopped')
    },
  }
}

const names = async () => ((await getDb()`SELECT name FROM org_units ORDER BY name`) as unknown as { name: string }[]).map((r) => r.name)
const kernelNames = async () =>
  (await kernelRead(async (tx) => (await tx`SELECT name FROM idt.org_unit WHERE app_unit_id IS NOT NULL ORDER BY name`) as unknown as { name: string }[])).map((r) => r.name)

// the kind catalogue is shared by every suite on this database, and a starting point rewrites its labels
let catalogue: Array<{ key: string; label: string; child_term: string | null; allowed_parent_kinds: string[]; can_be_root: boolean; root_min: number; root_max: number | null; sort_order: number }> | null = null

beforeEach(async () => {
  await resetRosterWorld()
  resetRolloutCacheForTest()
  catalogue ??= [...(await getDb()<NonNullable<typeof catalogue>>`SELECT * FROM org_unit_kind`)]
}, 120_000)
afterEach(async () => {
  await clearLegacyRoster()
  await getDb()`DELETE FROM org_unit_kind`
  for (const k of catalogue ?? []) {
    await getDb()`INSERT INTO org_unit_kind (key, label, child_term, allowed_parent_kinds, can_be_root, root_min, root_max, sort_order)
                  VALUES (${k.key}, ${k.label}, ${k.child_term}, ${k.allowed_parent_kinds}, ${k.can_be_root}, ${k.root_min}, ${k.root_max}, ${k.sort_order})`
  }
})

describe.each(['stura', 'university', 'municipal'])('the starting point of %s', (id) => {
  const v = () => vertical(id)

  it('is written after the first body and the move, and a second time changes nothing', async () => {
    const s = startingPoint(v())
    await phaseA(s.units[0]!.name)
    await adopt()
    const first = await applied(s, structureSource(v()))
    expect(first.units.created).toBe(s.units.length - 1)
    expect(first.seats.created).toBe(s.offices.length)
    const second = await applied(s, structureSource(v()))
    expect(second.units).toEqual({ created: 0, adopted: 0, present: s.units.length })
    expect(second.seats).toEqual({ created: 0, present: s.offices.length })
    expect(second.kinds.upserted).toBe(0)
    expect(await kernelNames()).toEqual(await names())
  })

  it('written before the move, moves with it and is found again', async () => {
    const s = startingPoint(v())
    await phaseA(s.units[0]!.name)
    expect((await applied(s, structureSource(v()))).units.created).toBe(s.units.length - 1)
    await adopt()
    const after = await applied(s, structureSource(v()))
    expect(after.units).toEqual({ created: 0, adopted: 0, present: s.units.length })
    expect(after.seats).toEqual({ created: 0, present: s.offices.length })
    expect(await kernelNames()).toEqual(await names())
  })
})

const MODELS: Array<[string, () => Promise<void>]> = [
  ['the old model', async () => {}],
  ['the kernel model', adopt],
]

describe.each(MODELS)('a tree with every setting, in %s', (_model, move) => {
  beforeEach(async () => {
    await phaseA('Assembly')
    await move()
  })

  it('is read back as it was asked for: a second time changes nothing', async () => {
    expect((await applied(full())).units).toEqual({ created: 4, adopted: 1, present: 0 })
    const again = await applied(full())
    expect(again.units).toEqual({ created: 0, adopted: 0, present: 5 })
    expect(again.seats).toEqual({ created: 0, present: 3 })
  })

  it('stopped after the second unit, is completed by a repeat without doubles', async () => {
    await expect(apply(full(), structureSource(null), stopping(await store(), 2))).rejects.toThrow('stopped')
    expect(await names()).toEqual(['Assembly', 'Events', 'Finance'])
    const rest = await applied(full())
    expect(rest.units).toEqual({ created: 2, adopted: 0, present: 3 })
    expect(rest.seats).toEqual({ created: 3, present: 0 })
    expect(await names()).toEqual(['Assembly', 'Audit', 'Choir', 'Events', 'Finance'])
  })

  it('keeps another tree and writes nothing', async () => {
    await applied(full())
    const before = await readExistingStructure()
    const others: Array<[Structure, Record<string, unknown>]> = [
      [full([UNITS[0], { ...UNITS[1], visibility: 'all_members' }, ...UNITS.slice(2)]), { code: 'unit_differs', unit: 1, setting: 'visibility' }],
      [full(UNITS.slice(0, 4)), { code: 'unit_extra' }],
      [full(UNITS, [OFFICES[0], OFFICES[1], { ...OFFICES[2], by: 'election' }]), { code: 'office_differs', office: 2 }],
      [full(UNITS, OFFICES.slice(0, 2)), { code: 'office_extra', unit: 1 }],
    ]
    for (const [s, difference] of others) expect(await apply(s)).toEqual({ status: 'kept', difference })
    expect(await readExistingStructure()).toEqual(before)
  })

  it('keeps a unit that was renamed after it was written', async () => {
    await applied(full())
    // a unit's name is one of the columns the kernel model mirrors, so the rename says who writes it
    await getDb().begin(async (tx) => {
      await setRosterWriter(tx as unknown as PgTransaction, 'structure')
      await tx`UPDATE org_units SET name = 'Festivals' WHERE name = 'Events'`
    })
    expect(await apply(full())).toEqual({ status: 'kept', difference: { code: 'unit_extra' } })
  })
})

describe('the verb, for a customer that is still being created', () => {
  const root = () => mkdtempSync(join(tmpdir(), 'structure-'))
  let dir = ''
  let dataRoot: string | undefined

  beforeAll(async () => {
    await runControlMigrations()
  })
  beforeEach(async () => {
    dataRoot = process.env.TENANT_DATA_ROOT
    dir = root()
    mkdirSync(join(dir, 'structure-proof'))
    copyFileSync(join(dataRoot!, 'fixture', 'config.json'), join(dir, 'structure-proof', 'config.json'))
    process.env.TENANT_DATA_ROOT = dir
    process.env.GREMION_VERTICALS_DIR = join(process.cwd(), '..', 'verticals')
    await getControlDb()`TRUNCATE tenant, tenant_provisioning_resource RESTART IDENTITY CASCADE`
    _resetResolutionCacheForTests()
  })
  afterEach(async () => {
    process.env.TENANT_DATA_ROOT = dataRoot
    delete process.env.GREMION_VERTICALS_DIR
    await getControlDb()`TRUNCATE tenant, tenant_provisioning_resource RESTART IDENTITY CASCADE`
    _resetResolutionCacheForTests()
    rmSync(dir, { recursive: true, force: true })
  })
  // The case below fills the kernel schema for its own customer, and the suites share one database: leave it seeded for
  // the fixture customer, whose context a hook here runs in.
  afterAll(async () => {
    await resetRosterWorld()
  }, 120_000)

  it('writes the tree through that customer\'s own context, after the move, and a second run changes nothing', async () => {
    const t = await createTestTenant({ slug: 'structure-proof', host: 'structure-proof.example.test', status: 'provisioning' })
    const c = { id: t.id, slug: t.slug, token: tokenFor(t.slug), realm: t.realmName, host: t.host }
    await inProvisioningContext(c, async () => {
      await resetRosterWorld()
      await phaseA('Assembly')
      await adopt()
    })
    const file = join(dir, 'structure.json')
    writeFileSync(file, JSON.stringify({ start: null, units: UNITS, offices: OFFICES }))
    const deps = {
      control: { getBySlug: async () => ({ id: t.id, slug: t.slug, status: 'provisioning', realm: t.realmName, host: t.host }) },
      modules: { enabled: async () => ['messaging', 'files'] },
    }
    const run = async () => {
      const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      try {
        await structureVerb('apply-structure', {
          withLive: async (_opts, fn) => fn(deps as never),
          writeConfigFile: (path, text) => writeFileSync(path, text),
          reqFlag: () => file,
          positional: () => t.slug,
          usage: (m) => new Error(m),
          log: () => {},
        })
        return JSON.parse(String(out.mock.calls.at(-1)![0])) as Record<string, unknown>
      } finally {
        out.mockRestore()
      }
    }
    expect(await run()).toMatchObject({ status: 'applied', units: { created: 4, adopted: 1, present: 0 }, seats: { created: 3, present: 0 } })
    expect(await run()).toMatchObject({ status: 'applied', units: { created: 0, adopted: 0, present: 5 }, seats: { created: 0, present: 3 } })
    await inProvisioningContext(c, async () => {
      expect(await kernelNames()).toEqual(['Assembly', 'Audit', 'Choir', 'Events', 'Finance'])
    })
  }, 120_000)
})
