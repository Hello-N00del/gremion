// The governance database of an existing customer, over the recording fakes:
// `governanceEnsure` makes the same four calls as the create step
// governance_database_created and records that step, and with `check` it only
// reads the post-condition. One result per customer row, in the order given.
import { describe, expect, it, vi } from 'vitest'
import { EXECUTION_ORDER, governanceEnsure, provisioningStatus, type ControlRow, type CustomerStatus } from '../src/index.ts'
import { deps, OPERATOR, world, type World } from './fakes.ts'

const KIND = 'governance_database_created'
const ENSURE = { operatorId: OPERATOR, check: false }
const CHECK = { operatorId: OPERATOR, check: true }
const FOREIGN = '01927f00-0000-7000-8000-0000000000ff'

let seq = 0
function customer(w: World, slug: string, status: CustomerStatus = 'active', host: string | null = `rat.${slug}.example`): ControlRow {
  const row: ControlRow = { id: `01927f00-0000-7000-8000-00000000a${String(++seq).padStart(3, '0')}`, slug, status, realm: slug, host }
  w.control.set(slug, row)
  return row
}

/** A customer created before the governance step existed: every other step is recorded, that one has no row. */
async function seedEarlierSteps(d: ReturnType<typeof deps>, id: string): Promise<void> {
  for (const kind of EXECUTION_ORDER) if (kind !== KIND) await d.ledger.append(id, kind, 'done', OPERATOR)
}

/** A governance database that already exists, put there without any port call. */
function seedDatabase(w: World, row: ControlRow, over: { migrated?: boolean; boundTo?: string } = {}): void {
  w.governance.set(row.id, {
    exists: true,
    migrated: over.migrated ?? true,
    boundTo: { customerId: over.boundTo ?? row.id, tenantToken: row.slug.replaceAll('-', '_') },
    credentialFile: true,
  })
}

function spies(d: ReturnType<typeof deps>) {
  return {
    ensureDatabase: vi.spyOn(d.governance, 'ensureDatabase'),
    migrate: vi.spyOn(d.governance, 'migrate'),
    bind: vi.spyOn(d.governance, 'bind'),
    postCondition: vi.spyOn(d.governance, 'postCondition'),
    append: vi.spyOn(d.ledger, 'append'),
  }
}

const doneRows = async (d: ReturnType<typeof deps>, id: string) => (await d.ledger.rows(id)).filter((r) => r.kind === KIND && r.status === 'done')

describe('governanceEnsure without check', () => {
  it.each(['active', 'suspended'] as const)('creates what is missing for an %s customer and records the step once', async (status) => {
    const w = world()
    const d = deps(w)
    const row = customer(w, 'musterstadt', status)
    await seedEarlierSteps(d, row.id)
    const earlier = await d.ledger.rows(row.id)
    expect((await provisioningStatus(row.slug, d)).complete).toBe(false)
    w.mutations.length = 0
    const s = spies(d)

    const results = await governanceEnsure([row], ENSURE, d)

    expect(results).toEqual([expect.objectContaining({ customerId: row.id, outcome: 'pass' })])
    expect(w.mutations).toEqual([`governance:ensure ${row.id}`, `governance:migrate ${row.id}`, `governance:bind ${row.id}`, `ledger:${KIND}=done`])
    expect(s.postCondition).toHaveBeenCalledTimes(1)
    expect((await doneRows(d, row.id)).map((r) => r.operatorId)).toEqual([OPERATOR])
    expect((await d.ledger.rows(row.id)).filter((r) => r.kind !== KIND)).toEqual(earlier)
    expect((await provisioningStatus(row.slug, d)).complete).toBe(true)
  })

  it('a second run writes nothing new', async () => {
    const w = world()
    const d = deps(w)
    const row = customer(w, 'musterstadt')
    await seedEarlierSteps(d, row.id)
    await governanceEnsure([row], ENSURE, d)
    const mutations = w.mutations.length
    const rows = await d.ledger.rows(row.id)

    const results = await governanceEnsure([row], ENSURE, d)

    expect(results).toEqual([expect.objectContaining({ customerId: row.id, outcome: 'pass' })])
    expect(w.mutations.slice(mutations)).toEqual([])
    expect(await d.ledger.rows(row.id)).toEqual(rows)
  })

  it('a step recorded as done with no database still gets the database, and no second done row', async () => {
    const w = world()
    const d = deps(w)
    const row = customer(w, 'musterstadt')
    await seedEarlierSteps(d, row.id)
    await d.ledger.append(row.id, KIND, 'done', OPERATOR)
    w.mutations.length = 0

    const results = await governanceEnsure([row], ENSURE, d)

    expect(results).toEqual([expect.objectContaining({ customerId: row.id, outcome: 'pass' })])
    expect(w.mutations).toEqual([`governance:ensure ${row.id}`, `governance:migrate ${row.id}`, `governance:bind ${row.id}`])
    expect(await doneRows(d, row.id)).toHaveLength(1)
  })

  it('a done row that a concurrent run recorded first gives pass', async () => {
    const w = world()
    const d = deps(w)
    const row = customer(w, 'musterstadt')
    await seedEarlierSteps(d, row.id)
    const real = d.ledger.append.bind(d.ledger)
    // between this run's read of the ledger and its append, another run records the step
    const append = vi.spyOn(d.ledger, 'append').mockImplementation(async (id, kind, status, operatorId) => {
      await real(id, kind, status, operatorId)
      return real(id, kind, status, operatorId)
    })

    const results = await governanceEnsure([row], ENSURE, d)

    expect(append).toHaveBeenCalledTimes(1)
    expect(results).toEqual([{ customerId: row.id, outcome: 'pass' }])
    expect(await doneRows(d, row.id)).toHaveLength(1)
  })

  it('a database bound to another customer fails, keeps its binding and records nothing as done', async () => {
    const w = world()
    const d = deps(w)
    const row = customer(w, 'musterstadt')
    await seedEarlierSteps(d, row.id)
    seedDatabase(w, row, { boundTo: FOREIGN })

    const results = await governanceEnsure([row], ENSURE, d)

    expect(results).toEqual([expect.objectContaining({ customerId: row.id, outcome: 'fail' })])
    expect(w.governance.get(row.id)!.boundTo!.customerId).toBe(FOREIGN)
    expect(await doneRows(d, row.id)).toEqual([])
  })

  it('one failure does not stop the others', async () => {
    const w = world()
    const d = deps(w)
    const unreachable = customer(w, 'first-town')
    const foreign = customer(w, 'second-town')
    const good = customer(w, 'third-town')
    for (const row of [unreachable, foreign, good]) await seedEarlierSteps(d, row.id)
    seedDatabase(w, foreign, { boundTo: FOREIGN })
    const real = d.governance.ensureDatabase.bind(d.governance)
    vi.spyOn(d.governance, 'ensureDatabase').mockImplementation(async (c) => {
      if (c.id === unreachable.id) throw new Error('connect ECONNREFUSED')
      return real(c)
    })

    const results = await governanceEnsure([unreachable, foreign, good], ENSURE, d)

    expect(results.map((r) => [r.customerId, r.outcome])).toEqual([
      [unreachable.id, 'fail'],
      [foreign.id, 'fail'],
      [good.id, 'pass'],
    ])
    expect(await doneRows(d, unreachable.id)).toEqual([])
    expect(await doneRows(d, foreign.id)).toEqual([])
    expect(await doneRows(d, good.id)).toHaveLength(1)
  })
})

describe('governanceEnsure skips a customer that is not active or suspended', () => {
  it.each([
    ['provisioning', false],
    ['provisioning', true],
    ['deleting', false],
    ['deleting', true],
    ['deleted', false],
    ['deleted', true],
  ] as const)('%s (check: %s): no port is called', async (status, check) => {
    const w = world()
    const d = deps(w)
    // no primary host: a create that stopped early, and nothing here needs one
    const row = customer(w, 'musterstadt', status, null)
    const s = spies(d)

    const results = await governanceEnsure([row], { operatorId: OPERATOR, check }, d)

    expect(results).toEqual([expect.objectContaining({ customerId: row.id, outcome: 'skipped' })])
    for (const spy of Object.values(s)) expect(spy).not.toHaveBeenCalled()
  })
})

describe('governanceEnsure reads each customer again right before it', () => {
  it('a customer set to deleted while an earlier one is migrated is skipped: nothing is called for it', async () => {
    const w = world()
    const d = deps(w)
    const first = customer(w, 'first-town')
    const second = customer(w, 'second-town')
    for (const row of [first, second]) await seedEarlierSteps(d, row.id)
    const real = d.governance.migrate.bind(d.governance)
    const s = spies(d)
    s.migrate.mockImplementation(async (c) => {
      // a new object: the list handed to governanceEnsure keeps the old status
      w.control.set(second.slug, { ...second, status: 'deleted' })
      return real(c)
    })
    w.mutations.length = 0

    const results = await governanceEnsure([first, second], ENSURE, d)

    expect(results).toEqual([
      { customerId: first.id, outcome: 'pass' },
      { customerId: second.id, outcome: 'skipped', status: 'deleted' },
    ])
    for (const spy of [s.ensureDatabase, s.migrate, s.bind, s.postCondition]) {
      expect(spy.mock.calls.map(([c]) => c.id)).toEqual([first.id])
    }
    expect(s.append.mock.calls.map(([id]) => id)).toEqual([first.id])
    expect(w.mutations.filter((m) => m.includes(second.id))).toEqual([])
    expect(await doneRows(d, second.id)).toEqual([])
  })

  it('a customer listed as provisioning that has become active meanwhile is handled', async () => {
    const w = world()
    const d = deps(w)
    const first = customer(w, 'first-town')
    const second = customer(w, 'second-town', 'provisioning')
    for (const row of [first, second]) await seedEarlierSteps(d, row.id)
    const real = d.governance.migrate.bind(d.governance)
    spies(d).migrate.mockImplementation(async (c) => {
      w.control.set(second.slug, { ...second, status: 'active' })
      return real(c)
    })

    const results = await governanceEnsure([first, second], ENSURE, d)

    expect(results.map((r) => r.outcome)).toEqual(['pass', 'pass'])
    expect(await doneRows(d, second.id)).toHaveLength(1)
  })

  it.each([
    ['the row is no longer there', false, (w: World, row: ControlRow): void => { w.control.delete(row.slug) }],
    ['the row is no longer there', true, (w: World, row: ControlRow): void => { w.control.delete(row.slug) }],
    ['the slug now names another row', false, (w: World, row: ControlRow): void => { w.control.set(row.slug, { ...row, id: FOREIGN }) }],
    ['the slug now names another row', true, (w: World, row: ControlRow): void => { w.control.set(row.slug, { ...row, id: FOREIGN }) }],
  ] as const)('%s (check: %s): the listed customer is skipped as gone and no port is called', async (_name, check, change) => {
    const w = world()
    const d = deps(w)
    const row = customer(w, 'musterstadt')
    change(w, row)
    const s = spies(d)

    const results = await governanceEnsure([row], { operatorId: OPERATOR, check }, d)

    expect(results).toEqual([{ customerId: row.id, outcome: 'skipped', status: 'gone' }])
    for (const spy of Object.values(s)) expect(spy).not.toHaveBeenCalled()
  })

  it('a row that cannot be read again fails that customer and the next one is still handled', async () => {
    const w = world()
    const d = deps(w)
    const unread = customer(w, 'first-town')
    const good = customer(w, 'second-town')
    const real = d.control.getBySlug.bind(d.control)
    vi.spyOn(d.control, 'getBySlug').mockImplementation(async (slug) => {
      if (slug === unread.slug) throw new Error('connect ECONNREFUSED')
      return real(slug)
    })

    const results = await governanceEnsure([unread, good], ENSURE, d)

    expect(results.map((r) => [r.customerId, r.outcome])).toEqual([
      [unread.id, 'fail'],
      [good.id, 'pass'],
    ])
    expect(w.governance.has(unread.id)).toBe(false)
  })
})

describe('governanceEnsure with check', () => {
  it('passes a sound database by reading it, and calls no writing port even when the step is not recorded', async () => {
    const w = world()
    const d = deps(w)
    const row = customer(w, 'musterstadt')
    await seedEarlierSteps(d, row.id)
    seedDatabase(w, row)
    const rows = await d.ledger.rows(row.id)
    const s = spies(d)

    const results = await governanceEnsure([row], CHECK, d)

    expect(results).toEqual([expect.objectContaining({ customerId: row.id, outcome: 'pass' })])
    expect(s.postCondition).toHaveBeenCalledTimes(1)
    expect(s.ensureDatabase).not.toHaveBeenCalled()
    expect(s.migrate).not.toHaveBeenCalled()
    expect(s.bind).not.toHaveBeenCalled()
    expect(s.append).not.toHaveBeenCalled()
    expect(await d.ledger.rows(row.id)).toEqual(rows)
  })

  it.each([
    ['a missing database', (_w: World, _row: ControlRow) => {}],
    ['an unmigrated database', (w: World, row: ControlRow) => seedDatabase(w, row, { migrated: false })],
    ['a binding of another customer', (w: World, row: ControlRow) => seedDatabase(w, row, { boundTo: FOREIGN })],
  ])('fails %s and repairs nothing', async (_name, arrange) => {
    const w = world()
    const d = deps(w)
    const row = customer(w, 'musterstadt')
    await seedEarlierSteps(d, row.id)
    arrange(w, row)
    const database = structuredClone(w.governance.get(row.id))
    const rows = await d.ledger.rows(row.id)
    const s = spies(d)

    const results = await governanceEnsure([row], CHECK, d)

    expect(results).toEqual([expect.objectContaining({ customerId: row.id, outcome: 'fail' })])
    expect(s.ensureDatabase).not.toHaveBeenCalled()
    expect(s.migrate).not.toHaveBeenCalled()
    expect(s.bind).not.toHaveBeenCalled()
    expect(s.append).not.toHaveBeenCalled()
    expect(w.governance.get(row.id)).toEqual(database)
    expect(await d.ledger.rows(row.id)).toEqual(rows)
  })

  it('one failure does not stop the others', async () => {
    const w = world()
    const d = deps(w)
    const missing = customer(w, 'first-town')
    const sound = customer(w, 'second-town', 'suspended')
    seedDatabase(w, sound)

    const results = await governanceEnsure([missing, sound], CHECK, d)

    expect(results.map((r) => [r.customerId, r.outcome])).toEqual([
      [missing.id, 'fail'],
      [sound.id, 'pass'],
    ])
  })
})
