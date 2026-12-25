// The container verb apply-structure: which customers it writes to, what it refuses before it reads a database, and the
// one line it answers. The context of a customer and its database are stubbed; the seed against PostgreSQL is in
// apply-structure.integration.test.ts.
import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { structureVerb, STRUCTURE_USAGE, STRUCTURE_VERBS } from '../../../../../scripts/tenant-provision-structure'

const seen = vi.hoisted(() => ({
  contexts: [] as string[],
  applied: [] as Array<{ type: string; key: string }>,
  units: [] as Array<Record<string, unknown>>,
}))
vi.mock('./customer-adapters', () => ({
  inProvisioningContext: async (c: { slug: string }, fn: () => Promise<unknown>) => {
    seen.contexts.push(c.slug)
    return fn()
  },
  inActiveContext: async () => {
    throw new Error('the structure is never written through the context of a live customer')
  },
}))
vi.mock('./member-import-kernel', () => ({
  orgStoreForCurrentTenant: async () => ({
    listUnits: async () => seen.units,
    listCatalog: async () => ({ kinds: [], seats: [] }),
    applySeed: async (ops: Array<{ type: string; key: string }>) => {
      seen.applied.push(...ops)
      return { units: { created: 1, adopted: 0, present: 1 }, kinds: { upserted: 0, present: 3 }, seats: { created: 0, present: 0 } }
    },
  }),
}))
vi.mock('./apply-structure', async (original) => ({
  ...(await original<typeof import('./apply-structure')>()),
  readExistingStructure: async () => ({ units: seen.units, offices: [] }),
}))
vi.mock('$lib/server/tenant/registry', async (original) => ({
  ...(await original<typeof import('$lib/server/tenant/registry')>()),
  getTenantById: async () => ({ slug: 'acme' }),
  configPathForTenant: () => configFile,
}))

let dir = ''
let configFile = ''
let out: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'structure-'))
  configFile = join(dir, 'config.json')
  writeFileSync(configFile, '{}')
  process.env.GREMION_VERTICALS_DIR = join(process.cwd(), '..', 'verticals')
  out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  seen.contexts.length = 0
  seen.applied.length = 0
  seen.units = [{ id: 'root', parentId: null, name: 'Assembly', description: null, kind: 'council', visibility: 'all_members', authority: 'deciding', kindLabel: null, childTerm: null, wantsMatrixRoom: false, wantsNextcloudFolder: false }]
})
afterEach(() => {
  out.mockRestore()
  rmSync(dir, { recursive: true, force: true })
  delete process.env.GREMION_VERTICALS_DIR
  process.exitCode = 0
})

const TREE = { start: null, units: [{ name: 'Assembly', kind: 'council', parent: null }, { name: 'Finance', kind: 'committee', parent: 0 }], offices: [] }

async function run(body: unknown, o: { status?: string; enabled?: string[]; unknown?: boolean } = {}) {
  const file = join(dir, 'structure.json')
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body))
  const enabled = vi.fn(async () => o.enabled ?? ['messaging', 'files'])
  const log: string[] = []
  const deps = {
    control: { getBySlug: async () => (o.unknown ? null : { id: 'c-1', slug: 'acme', status: o.status ?? 'provisioning', realm: 'acme', host: 'acme.example.test' }) },
    modules: { enabled },
  }
  await structureVerb('apply-structure', {
    withLive: async (_opts, fn) => fn(deps as never),
    writeConfigFile: (path, text) => writeFileSync(path, text),
    reqFlag: (n) => (n === '--structure-json' ? file : (() => { throw new Error(`${n} is required`) })()),
    positional: () => 'acme',
    usage: (m) => new Error(m),
    log: (l) => log.push(l),
  })
  expect(out).toHaveBeenCalledTimes(1)
  const line = String(out.mock.calls[0]![0])
  out.mockClear()
  return { answer: JSON.parse(line) as Record<string, unknown>, line, log, enabled }
}

describe('apply-structure', () => {
  it('is the one verb of its file and says what it takes', () => {
    expect([...STRUCTURE_VERBS]).toEqual(['apply-structure'])
    expect(STRUCTURE_USAGE).toContain('apply-structure <slug> --structure-json <file>')
  })

  it('writes the tree of a customer still being created, in that customer\'s context', async () => {
    const r = await run(TREE)
    expect(r.answer).toMatchObject({ status: 'applied', units: { created: 1, present: 1 } })
    expect(seen.contexts).toEqual(['acme'])
    expect(seen.applied.filter((op) => op.type === 'create')).toHaveLength(1)
    expect(process.exitCode).toBe(0)
  })

  it.each(['active', 'suspended'])('writes nothing to a customer that is %s, and does not read the request', async (status) => {
    const r = await run('not json', { status })
    expect(r.answer).toEqual({ status: 'skipped' })
    expect(seen.contexts).toEqual([])
    expect(r.enabled).not.toHaveBeenCalled()
    expect(process.exitCode).toBe(0)
  })

  it('fails for a customer that is being deleted', async () => {
    await expect(run(TREE, { status: 'deleting' })).rejects.toThrow(/deleting/)
    expect(seen.contexts).toEqual([])
  })

  it('fails for a customer it does not know', async () => {
    await expect(run(TREE, { unknown: true })).rejects.toThrow('customer acme has no control row')
    expect(seen.contexts).toEqual([])
  })

  it('refuses a tree that breaks a rule, before any database of the customer is opened', async () => {
    const r = await run({ ...TREE, units: [...TREE.units, { name: 'Finance', kind: 'committee', parent: 0 }] })
    expect(r.answer).toEqual({ status: 'refused', problems: [{ code: 'name_twice', unit: 2 }] })
    expect(seen.contexts).toEqual([])
    expect(process.exitCode).toBe(1)
  })

  it('takes the modules from what the platform enabled for the customer', async () => {
    const tree = { ...TREE, units: [{ ...TREE.units[0], room: true }] }
    expect((await run(tree, { enabled: ['files'] })).answer).toEqual({ status: 'refused', problems: [{ code: 'room_without_chat', unit: 0 }] })
    process.exitCode = 0
    expect((await run(tree, { enabled: ['messaging'] })).answer).toMatchObject({ status: 'applied' })
  })

  it('takes the kinds from the starting point', async () => {
    // the municipal starting point has committees below the council only
    const deep = { start: 'municipal', units: [...TREE.units, { name: 'Audit', kind: 'committee', parent: 1 }], offices: [] }
    expect((await run(deep)).answer).toEqual({ status: 'refused', problems: [{ code: 'kind_place', unit: 2 }] })
  })

  it.each(['nonexistent', '../stura', 'README.md'])('refuses the starting point %s', async (start) => {
    expect((await run({ ...TREE, start })).answer).toEqual({ status: 'refused', problems: [{ code: 'start' }] })
    expect(process.exitCode).toBe(1)
  })

  // The verticals are files of the image. What is wrong with them is not the request's fault: the verb fails, which the
  // dispatcher reports on stderr with exit 1.
  const edit = (file: string, change: (doc: Record<string, unknown>) => void) => (folder: string) => {
    const doc = JSON.parse(readFileSync(join(folder, file), 'utf8')) as Record<string, unknown>
    change(doc)
    writeFileSync(join(folder, file), JSON.stringify(doc))
  }
  it.each<[string, (folder: string) => void, RegExp]>([
    ['has a manifest that is not JSON', (f) => writeFileSync(join(f, 'vertical.json'), '{'), /vertical\.json: is not valid JSON/],
    ['has no manifest', (f) => unlinkSync(join(f, 'vertical.json')), /vertical\.json: cannot be read/],
    ['names another id than its folder', edit('vertical.json', (d) => { d.id = 'other' }), /not the requested vertical/],
    ['has no starting point file', (f) => unlinkSync(join(f, 'start.json')), /start\.json: cannot be read/],
    ['has a starting point the loader refuses', edit('start.json', (d) => { d.seats = [{}] }), /start\.json/],
    ['has a blueprint that is not JSON', (f) => writeFileSync(join(f, 'blueprint.json'), '{'), /blueprint\.json: is not valid JSON/],
  ])('fails, and does not blame the request, when the vertical %s', async (_case, breakIt, message) => {
    const folder = join(dir, 'verticals', 'stura')
    cpSync(join(process.cwd(), '..', 'verticals', 'stura'), folder, { recursive: true })
    process.env.GREMION_VERTICALS_DIR = join(dir, 'verticals')
    breakIt(folder)
    await expect(run({ ...TREE, start: 'stura' })).rejects.toThrow(message)
    expect(out).not.toHaveBeenCalled()
    expect(seen.contexts).toEqual([])
  })

  it.each([
    ['is missing', () => join(dir, 'no-such-folder')],
    ['is not a folder', () => configFile],
  ])('fails, and does not blame the request, when the verticals folder %s', async (_case, at) => {
    process.env.GREMION_VERTICALS_DIR = at()
    await expect(run({ ...TREE, start: 'stura' })).rejects.toThrow(/ENOENT|ENOTDIR/)
    expect(out).not.toHaveBeenCalled()
    expect(seen.contexts).toEqual([])
  })

  it('refuses a file that is not JSON', async () => {
    expect((await run('{')).answer).toEqual({ status: 'refused', problems: [{ code: 'shape' }] })
  })

  it('answers kept, with exit 0 and no names, when the customer holds another tree', async () => {
    seen.units.push({ ...seen.units[0]!, id: 'other', parentId: 'root', kind: 'committee', name: 'Secretariat' })
    const r = await run(TREE)
    expect(r.answer).toEqual({ status: 'kept', difference: { code: 'unit_extra' } })
    expect(seen.applied).toEqual([])
    expect(process.exitCode).toBe(0)
    expect(r.line + r.log.join(' ')).not.toMatch(/Secretariat|Assembly|Finance/)
  })

  it('the dispatcher passes the verb and its usage on', () => {
    const wired = readFileSync('scripts/tenant-provision.ts', 'utf8')
    expect(wired).toMatch(/case 'apply-structure':/)
    expect(wired).toContain('${STRUCTURE_USAGE}')
  })
})
