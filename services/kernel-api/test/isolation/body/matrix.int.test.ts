// TASK-115 (TRD-068, TRD-088): body isolation matrix over a real PG18 kernel database.
// Two bodies A and B of one customer, an initiative created outside the committee hierarchy, the
// verwaltung, and a second customer. Persons: A-only, B-only, both, none, a council admin, the
// initiative's own admin and member. The 'read' column is the PDP's idt.body.read decision, not an enforced read
// (no read path in src asks it; see harness.ts); the switcher and the write column run through code. The matrix
// is a function over a scope implementation that returns a list of problems: the real implementation yields
// none, seeded leaks (a scope query that ignores body_id, a write authorizer that ignores the body) yield some.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decide } from '../../../src/authz/pdp.ts'
import { inCustomerTx, type Sql } from '../../../src/authz/tx.ts'
import { pdpWriteAuthorizer } from '../../../src/authz/write-authorizer.ts'
import type { WriteAuthorizer } from '../../../src/bodies/authz.ts'
import { BodiesError } from '../../../src/bodies/errors.ts'
import { bodiesReads } from '../../../src/bodies/read.ts'
import { bodiesOfPerson } from '../../../src/bodies/scope/index.ts'
import { createBodiesService } from '../../../src/bodies/service.ts'
import { uuidv7 } from '../../authz/db.ts'
import { buildWorld, insertPerson, makeRegistry, seedGrant, type World } from '../../authz/world.ts'
import { matrixProblems, type Expected, type Reach, type ScopeImpl } from './harness.ts'

let w: World
let w2: World
let initiative: string
let bodyA2: string
const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance'])
let n = 0

const PEOPLE = ['aonly', 'bonly', 'both', 'none', 'ca', 'initadmin', 'initmember']
let bodyIds: Record<string, string>

beforeAll(async () => {
  w = await buildWorld('bmatrix', undefined, PEOPLE)
  w2 = await buildWorld('bmatrix2', undefined, ['c2'])
  bodyA2 = w2.bodyA
  const g = (bodyId: string, who: string, key: string, kind: 'role' | 'capability' = 'role') => seedGrant(w.db.admin, w.db.customerId, { bodyId, personId: w.persons[who]!, key, kind })
  await g(w.verwaltung, 'ca', 'council_admin')
  // the initiative is created through the real write path by the council admin, with no parent body
  const created = await realSvc.createBody({ sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'person', id: w.persons.ca! } }, { kindKey: 'initiative', name: 'Initiative Matrix' })
  initiative = created.bodyId
  await g(w.bodyA, 'aonly', 'body_admin')
  await g(w.bodyB, 'bonly', 'body_admin')
  await g(w.bodyA, 'both', 'body_admin')
  await g(w.bodyB, 'both', 'body_admin')
  await g(initiative, 'initadmin', 'body_admin')
  await g(initiative, 'initmember', 'idt.body.read', 'capability')
  await seedGrant(w2.db.admin, w2.db.customerId, { bodyId: bodyA2, personId: w2.persons.c2!, key: 'body_admin' })
  bodyIds = { A: w.bodyA, B: w.bodyB, I: initiative, V: w.verwaltung }
}, 240_000)
afterAll(async () => {
  await Promise.allSettled([w?.db.close(), w2?.db.close()])
})

const realSvc = createBodiesService({ authorizer: pdpWriteAuthorizer(reg.read) })

const EXPECTED: Record<string, Expected> = {
  aonly: { listed: ['A'], read: ['A'], write: ['A'] },
  bonly: { listed: ['B'], read: ['B'], write: ['B'] },
  both: { listed: ['A', 'B'], read: ['A', 'B'], write: ['A', 'B'] },
  none: { listed: [], read: [], write: [] },
  // customer-level roles count in the verwaltung only
  ca: { listed: ['V'], read: ['V'], write: ['V'] },
  initadmin: { listed: ['I'], read: ['I'], write: ['I'] },
  initmember: { listed: ['I'], read: ['I'], write: [] },
}

/** A real write: the domain service on the PDP-backed authorizer (or a seeded one). true = it wrote, false = FORBIDDEN. */
async function tryWrite(authorizer: WriteAuthorizer, personId: string, bodyId: string): Promise<boolean> {
  const svc = createBodiesService({ authorizer })
  try {
    await svc.updateBody({ sql: w.db.app, customerId: w.db.customerId, actor: { kind: 'person', id: personId } }, bodyId, { name: `Matrix ${++n}` })
    return true
  } catch (err) {
    if (err instanceof BodiesError && err.code === 'FORBIDDEN') return false
    throw err
  }
}

const mayRead = async (personId: string, bodyId: string) =>
  (await decide(w.db.app, reg.read, { customerId: w.db.customerId, subject: { personId }, bodyId, capability: 'idt.body.read' })).allow

function impl(opts: { list: (personId: string) => Promise<string[]>; authorizer: WriteAuthorizer }): ScopeImpl {
  return {
    async reach(personId): Promise<Reach> {
      const read: Record<string, boolean> = {}
      const write: Record<string, boolean> = {}
      for (const id of Object.values(bodyIds)) {
        read[id] = await mayRead(personId, id)
        write[id] = await tryWrite(opts.authorizer, personId, id)
      }
      return { listed: await opts.list(personId), read, write }
    },
  }
}

const realList = async (personId: string) => (await bodiesOfPerson(w.db.app, w.db.customerId, { personId })).map((b) => b.bodyId)

// seeded leak 1: a scope query that ignores body_id (any grant of the person lists every body of the customer)
const leakyList = async (personId: string): Promise<string[]> =>
  inCustomerTx(w.db.app, w.db.customerId, async (tx: Sql) => {
    const rows = await tx<{ body_id: string }[]>`
      SELECT b.body_id::text FROM idt.body b
       WHERE b.customer_id = ${w.db.customerId}::uuid
         AND EXISTS (SELECT 1 FROM idt.authz_grant g WHERE g.subject_person_id = ${personId}::uuid AND g.state = 'active')`
    return rows.map((r) => r.body_id)
  })

// seeded leak 2: a write authorizer that never looks at the body the write is scoped to
const leakyAuthorizer: WriteAuthorizer = {
  async authorize(req) {
    if (req.actor.kind !== 'person') return false
    const rows = await req.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM idt.authz_grant WHERE subject_person_id = ${req.actor.id}::uuid AND role_key = 'body_admin' AND state = 'active'`
    return rows[0]!.n > 0
  },
}

describe('body isolation matrix (TRD-068, TRD-088)', () => {
  it('the real scope implementation shows no deviation for any of the seven persons', async () => {
    const problems = await matrixProblems(impl({ list: realList, authorizer: pdpWriteAuthorizer(reg.read) }), w.persons, bodyIds, EXPECTED)
    expect(problems).toEqual([])
  })

  it('the PDP denies A-only idt.body.read and any write in B; both reaches A and B in one session; none reaches nothing (spelled out)', async () => {
    const p = w.persons
    expect(await mayRead(p.aonly!, w.bodyA)).toBe(true)
    expect(await mayRead(p.aonly!, w.bodyB)).toBe(false)
    expect(await tryWrite(pdpWriteAuthorizer(reg.read), p.aonly!, w.bodyB)).toBe(false)
    expect(await tryWrite(pdpWriteAuthorizer(reg.read), p.aonly!, w.bodyA)).toBe(true)
    expect(new Set(await realList(p.both!))).toEqual(new Set([w.bodyA, w.bodyB]))
    expect(await mayRead(p.both!, w.bodyA)).toBe(true)
    expect(await mayRead(p.both!, w.bodyB)).toBe(true)
    expect(await realList(p.none!)).toEqual([])
    for (const id of Object.values(bodyIds)) expect(await mayRead(p.none!, id)).toBe(false)
  })

  it('the initiative sits outside the hierarchy and is reachable only by its own members', async () => {
    const [row] = await w.db.admin<{ kind_key: string; parent_body_id: string | null }[]>`SELECT kind_key, parent_body_id::text FROM idt.body WHERE body_id = ${initiative}::uuid`
    expect(row).toEqual({ kind_key: 'initiative', parent_body_id: null })
    const reachers: string[] = []
    for (const who of PEOPLE) if ((await realList(w.persons[who]!)).includes(initiative)) reachers.push(who)
    expect(reachers.sort()).toEqual(['initadmin', 'initmember'])
    // neither the admins of A and B nor the council admin read it
    for (const who of ['aonly', 'bonly', 'both', 'ca']) expect(await mayRead(w.persons[who]!, initiative)).toBe(false)
  })

  it('the second customer: a subject shared by both customers lists each customer\'s own bodies only', async () => {
    const sub = 'sub-shared-matrix'
    const p1 = uuidv7()
    const p2 = uuidv7()
    await insertPerson(w.db.admin, w.db.customerId, p1, sub)
    await insertPerson(w2.db.admin, w2.db.customerId, p2, sub)
    await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: p1, key: 'member' })
    await seedGrant(w2.db.admin, w2.db.customerId, { bodyId: bodyA2, personId: p2, key: 'member' })
    expect((await bodiesOfPerson(w.db.app, w.db.customerId, { sub })).map((b) => b.bodyId)).toEqual([w.bodyA])
    expect((await bodiesOfPerson(w2.db.app, w2.db.customerId, { sub })).map((b) => b.bodyId)).toEqual([bodyA2])
    // customer 2's admin, asked in customer 1's context, is nobody
    expect(await bodiesOfPerson(w.db.app, w.db.customerId, { personId: w2.persons.c2! })).toEqual([])
  })

  it('customer 2 never sees customer 1: tree and record reads under the other customer id come back empty or NOT_FOUND', async () => {
    const own = await bodiesReads.tree({ sql: w.db.app, customerId: w.db.customerId })
    expect(own.bodies.map((b) => b.bodyId).sort()).toEqual(Object.values(bodyIds).sort())
    const foreign = { sql: w.db.app, customerId: w2.db.customerId }
    expect((await bodiesReads.tree(foreign)).bodies).toEqual([])
    for (const id of Object.values(bodyIds)) {
      await expect(bodiesReads.seats(foreign, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
      await expect(bodiesReads.memberships(foreign, id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    }
    // twin: the owner customer reads the same record
    await expect(bodiesReads.seats({ sql: w.db.app, customerId: w.db.customerId }, w.bodyA)).resolves.toMatchObject({ bodyId: w.bodyA })
  })
})

describe('the matrix is not a rubber stamp: seeded leaks turn it RED', () => {
  it('a scope query that ignores body_id is caught by the switcher column', async () => {
    const problems = await matrixProblems(impl({ list: leakyList, authorizer: pdpWriteAuthorizer(reg.read) }), w.persons, bodyIds, EXPECTED)
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.join('\n')).toMatch(/aonly: switcher lists/)
    expect(problems.join('\n')).toMatch(/initmember: switcher lists/)
  })

  it('a write authorizer that ignores the body is caught by the write column', async () => {
    const problems = await matrixProblems(impl({ list: realList, authorizer: leakyAuthorizer }), w.persons, bodyIds, EXPECTED)
    expect(problems.join('\n')).toMatch(/aonly: write of B is true, expected false/)
  })
})
