// can() over a real kernel model (user management, U5; Review Focus 2: removal is immediate and complete).
//
// A throwaway database holds the shipped kernel-api chain and the vendor role rows (vendorRoleSeedSql, the rows the kernel sync
// writes in the product). The app reads it as a NOBYPASSRLS role with exactly the explicit SELECT set of the asserted app reader
// (KERNEL_APP_SELECT): a table the read needs and the set lacks fails HERE. Every change a test makes lands before the next call,
// and every call runs in its own request store, so what the test sees is what the next request would see.
import { randomUUID } from 'node:crypto'
import { vendorRoleSeedSql } from '@gremion/rights/testing'
import { KERNEL_APP_SELECT } from '@gremion/tenant-store/lifecycle'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyKernelChain } from '$lib/server/roster/testing/apply-kernel-chain'
import { createThrowawayDb, type ThrowawayDb } from '$lib/server/roster/testing/throwaway-db'

const CUSTOMER = '0192f3e0-1a2b-7c3d-8e4f-0123456789c1'
const h = vi.hoisted(() => ({ app: null as unknown, served: new Set<string>() }))

vi.mock('$lib/server/roster/kernel-read', async (orig) => {
  const real = await orig<typeof import('$lib/server/roster/kernel-read')>()
  return { ...real, kernelRead: (fn: never, opts: object = {}) => real.kernelRead(fn, { ...opts, db: h.app as never, customerId: CUSTOMER }) }
})
vi.mock('$lib/server/module-gate', async (orig) => {
  const real = await orig<typeof import('$lib/server/module-gate')>()
  return {
    ...real,
    moduleStateForCurrentTenant: async (id: string) => {
      const catalogueId = real.catalogueIdOfManifest(id)
      return catalogueId !== null && h.served.has(catalogueId) ? { served: true as const } : { served: false as const, reason: 'level2-off' as const }
    },
  }
})

import { can, holdsOffice, isVoting } from './can'
import { loadFacts } from './load'
import { runWithRequestStore } from './request-store'

let db: ThrowawayDb
const uuid7 = (): string => {
  // a v7-shaped id: the tables check the version nibble
  const hex = Date.now().toString(16).padStart(12, '0')
  const r = randomUUID().replaceAll('-', '')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${r.slice(1, 4)}-8${r.slice(5, 8)}-${r.slice(8, 20)}`
}

// ids in the kernel vocabulary and, for the units, a DIFFERENT id in the app's: Scope.unit is the app id
const BODY_A = uuid7()
const BODY_B = uuid7()
const VERWALTUNG = uuid7()
const UNIT_A = uuid7()
const UNIT_B = uuid7()
const APP_A = randomUUID()
const APP_B = randomUUID()

const sub = (n: string) => `sub-${n}`
const asUser = (n: string) => ({ id: sub(n) })
/** one request: its own store, so no memo is shared with another call */
const request = <T>(fn: () => Promise<T>): Promise<T> => runWithRequestStore({ accessToken: 'tok' }, fn)

async function owner<T>(fn: (tx: import('postgres').TransactionSql) => Promise<T>): Promise<T> {
  return (await db.owner.begin(async (tx) => {
    await tx`SELECT set_config('gremion.customer_id', ${CUSTOMER}, true)`
    return fn(tx)
  })) as T
}

async function person(n: string, state: 'active' | 'disabled' = 'active'): Promise<string> {
  const id = uuid7()
  await owner((tx) => tx`
    INSERT INTO idt.person (person_id, customer_id, idp_subject, display_name, email, account_state, pseudonym, activated_at, disabled_at, created_by_kind, updated_by_kind)
    VALUES (${id}::uuid, ${CUSTOMER}::uuid, ${sub(n)}, ${n}, ${n + '@example.org'}, ${state}, ${'ps-' + id}, now(), ${state === 'disabled' ? new Date() : null}, 'system', 'system')`)
  return id
}

async function membership(personId: string, unit: string, body: string, kind: 'elected_member' | 'non_voting_helper', voting: boolean): Promise<string> {
  const id = uuid7()
  await owner((tx) => tx`
    INSERT INTO idt.membership (membership_id, customer_id, body_id, org_unit_id, person_id, participation_kind, voting, valid_from, source, created_by_kind, updated_by_kind)
    VALUES (${id}::uuid, ${CUSTOMER}::uuid, ${body}::uuid, ${unit}::uuid, ${personId}::uuid, ${kind}, ${voting}, current_date - 1, 'admin', 'system', 'system')`)
  return id
}

async function grant(personId: string, roleKey: string, body: string, resource: { kind: string; id: string } | null, validUntil: string | null = null): Promise<string> {
  const id = uuid7()
  const granter = uuid7()
  await owner((tx) => tx`
    INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, resource_kind, resource_id, valid_from, valid_until,
      granter_kind, granted_by, source, state, created_by_kind, created_by, updated_by_kind, updated_by)
    VALUES (${id}::uuid, ${CUSTOMER}::uuid, ${body}::uuid, ${personId}::uuid, 'role', ${roleKey}, ${resource?.kind ?? null}, ${resource?.id ?? null}::uuid,
      now() - interval '1 minute', ${validUntil}::timestamptz, 'operator', ${granter}::uuid, 'control_panel', 'active',
      'operator', ${granter}::uuid, 'operator', ${granter}::uuid)`.then(() => undefined))
  return id
}

const revoke = (grantId: string) =>
  owner((tx) => tx`UPDATE idt.authz_grant SET state = 'revoked', revoked_at = now(), revoked_by_kind = 'operator', revoked_by = uuidv7(), revoke_reason = 'manual' WHERE grant_id = ${grantId}::uuid`)

beforeAll(async () => {
  db = await createThrowawayDb('u5_can', process.env.DATABASE_URL ?? '')
  h.app = db.app
  await applyKernelChain(db.owner)
  // exactly the explicit set of the asserted app reader (U3): USAGE on idt and SELECT on the named tables, nothing else
  await db.owner.unsafe(`GRANT USAGE ON SCHEMA idt TO ${db.appRole}`)
  for (const t of KERNEL_APP_SELECT) await db.owner.unsafe(`GRANT SELECT ON idt.${t} TO ${db.appRole}`)
  await owner(async (tx) => {
    await tx`INSERT INTO idt.database_binding (customer_id, tenant_token, context_code) VALUES (${CUSTOMER}::uuid, ${'t' + CUSTOMER.replaceAll('-', '').slice(0, 12)}, 'idt')`
    for (const [kind, level, parents] of [['fachschaftsrat', 'body', ['stura']], ['verwaltung', 'body', []], ['stura', 'body', []], ['committee', 'unit', ['committee']], ['group', 'unit', ['committee']]] as const) {
      await tx`
        INSERT INTO idt.org_unit_kind (kind_key, customer_id, level, label_de, label_en, is_organ, can_hold_seats, may_adopt_beschluesse, allowed_parent_kinds, origin, created_by_kind, updated_by_kind)
        VALUES (${kind}, ${CUSTOMER}::uuid, ${level}, ${kind}, ${kind}, false, true, 'undecided', ${[...parents]}::text[], 'vendor_default', 'system', 'system')`
    }
    await tx.unsafe(vendorRoleSeedSql())
    for (const [id, kind] of [[BODY_A, 'fachschaftsrat'], [BODY_B, 'fachschaftsrat'], [VERWALTUNG, 'verwaltung']] as const) {
      await tx`INSERT INTO idt.body (body_id, customer_id, kind_key, name, created_by_kind, updated_by_kind) VALUES (${id}::uuid, ${CUSTOMER}::uuid, ${kind}, ${kind + id.slice(-6)}, 'system', 'system')`
    }
    for (const [id, body, app, name] of [[UNIT_A, BODY_A, APP_A, 'A'], [UNIT_B, BODY_B, APP_B, 'B']] as const) {
      await tx`INSERT INTO idt.org_unit (org_unit_id, customer_id, body_id, kind_key, name, app_unit_id, created_by_kind, updated_by_kind) VALUES (${id}::uuid, ${CUSTOMER}::uuid, ${body}::uuid, 'committee', ${name}, ${app}::uuid, 'system', 'system')`
    }
  })
}, 120_000)

afterAll(async () => {
  await db?.drop()
}, 60_000)

beforeEach(() => {
  h.served = new Set(['votes', 'board', 'calendar', 'files', 'messaging', 'publishing', 'content', 'elections', 'handover'])
})

describe('the seed of the test world is the world of a synced customer', () => {
  it('the four statute-bound keys carry the flag and no other key does; a second run changes no row', async () => {
    const flagged = await owner((tx) => tx`SELECT capability_key FROM idt.capability WHERE statute_bound ORDER BY capability_key`)
    expect(flagged.map((r) => r.capability_key)).toEqual(['gov.office.hold', 'gov.portfolio.hold', 'gov.quorum.count', 'gov.vote.cast'])
    const before = await owner((tx) => tx`SELECT sum(row_version)::int AS v, count(*)::int AS n FROM idt.capability`)
    await owner((tx) => tx.unsafe(vendorRoleSeedSql()))
    const after = await owner((tx) => tx`SELECT sum(row_version)::int AS v, count(*)::int AS n FROM idt.capability`)
    expect(after[0]).toEqual(before[0])
  })

  it('a stale flag on a row is repaired by the next run', async () => {
    await owner((tx) => tx`UPDATE idt.capability SET statute_bound = false WHERE capability_key = 'gov.vote.cast'`)
    await owner((tx) => tx.unsafe(vendorRoleSeedSql()))
    const r = await owner((tx) => tx`SELECT statute_bound FROM idt.capability WHERE capability_key = 'gov.vote.cast'`)
    expect(r[0]!.statute_bound).toBe(true)
  })
})

describe('can()', () => {
  it('a member of unit A holds the member rights in A (app id) and not the management rights; a person without a row holds the floor only', async () => {
    const p = await person('m1')
    await membership(p, UNIT_A, BODY_A, 'elected_member', true)
    expect(await request(() => can(asUser('m1'), 'files.use', { unit: APP_A }))).toBe(true)
    expect(await request(() => can(asUser('m1'), 'files.use', 'customer'))).toBe(true)
    expect(await request(() => can(asUser('m1'), 'idt.membership.manage', { unit: APP_A }))).toBe(false)
    // the kernel id of the unit is NOT the app's scope
    expect(await request(() => can(asUser('m1'), 'idt.membership.manage', { unit: UNIT_A }))).toBe(false)
    expect(await request(() => can(asUser('nobody'), 'idt.public.read', 'customer'))).toBe(true)
    expect(await request(() => can(asUser('nobody'), 'files.use', 'customer'))).toBe(false)
  })

  it('a body_admin grant is effective on the very next call, in its own unit only, and gone on the next call after it ends', async () => {
    const p = await person('adm')
    expect(await request(() => can(asUser('adm'), 'idt.membership.manage', { unit: APP_A }))).toBe(false)
    const g = await grant(p, 'body_admin', BODY_A, { kind: 'org_unit', id: UNIT_A })
    expect(await request(() => can(asUser('adm'), 'idt.membership.manage', { unit: APP_A }))).toBe(true)
    expect(await request(() => can(asUser('adm'), 'idt.membership.manage', { unit: APP_B }))).toBe(false)
    expect(await request(() => can(asUser('adm'), 'idt.settings.manage', 'customer'))).toBe(false)
    await revoke(g)
    expect(await request(() => can(asUser('adm'), 'idt.membership.manage', { unit: APP_A }))).toBe(false)
  })

  it("'any-unit' answers the unit-level admin rights for a committee admin, who never holds them for the whole customer", async () => {
    const p = await person('anyadm')
    await person('anymem')
    for (const r of ['idt.role.manage', 'idt.invite.send', 'idt.structure.manage'] as const) {
      expect(await request(() => can(asUser('anyadm'), r, 'any-unit')), `${r} before`).toBe(false)
    }
    const g = await grant(p, 'body_admin', BODY_A, { kind: 'org_unit', id: UNIT_A })
    for (const r of ['idt.role.manage', 'idt.invite.send', 'idt.structure.manage'] as const) {
      expect(await request(() => can(asUser('anyadm'), r, 'customer')), `${r} customer`).toBe(false)
      expect(await request(() => can(asUser('anyadm'), r, 'any-unit')), `${r} any-unit`).toBe(true)
      expect(await request(() => can(asUser('anymem'), r, 'any-unit')), `${r} plain member`).toBe(false)
    }
    await revoke(g)
    expect(await request(() => can(asUser('anyadm'), 'idt.role.manage', 'any-unit'))).toBe(false)
  })

  it('a grant whose resource is not a committee never turns into a body-wide grant', async () => {
    const p = await person('mtg')
    const future = new Date(Date.now() + 86_400_000).toISOString()
    await grant(p, 'body_admin', BODY_A, { kind: 'meeting', id: uuid7() }, future)
    expect(await request(() => can(asUser('mtg'), 'idt.membership.manage', { unit: APP_A }))).toBe(false)
  })

  it('a customer-wide admin role in the administration body holds the customer rights and reaches every unit', async () => {
    const p = await person('ca')
    await grant(p, 'council_admin', VERWALTUNG, null)
    expect(await request(() => can(asUser('ca'), 'idt.portal.manage', 'customer'))).toBe(true)
    expect(await request(() => can(asUser('ca'), 'idt.membership.manage', { unit: APP_B }))).toBe(true)
    expect(await request(() => can(asUser('ca'), 'files.use', 'customer'))).toBe(false)
  })

  it('a disabled account holds the floor only on the very next call', async () => {
    const p = await person('dis')
    await membership(p, UNIT_A, BODY_A, 'elected_member', true)
    expect(await request(() => can(asUser('dis'), 'files.use', { unit: APP_A }))).toBe(true)
    await owner((tx) => tx`UPDATE idt.person SET account_state = 'disabled', disabled_at = now() WHERE person_id = ${p}::uuid`)
    expect(await request(() => can(asUser('dis'), 'files.use', { unit: APP_A }))).toBe(false)
    expect(await request(() => can(asUser('dis'), 'idt.public.read', 'customer'))).toBe(true)
  })

  it('a right of a module that is not served is false, and a module the registry does not know is disabled too', async () => {
    const p = await person('mod')
    await membership(p, UNIT_A, BODY_A, 'elected_member', true)
    expect(await request(() => can(asUser('mod'), 'files.use', 'customer'))).toBe(true)
    h.served.delete('files')
    expect(await request(() => can(asUser('mod'), 'files.use', 'customer'))).toBe(false)
    // the calendar floor too: a disabled module's floor right is denied
    h.served.delete('calendar')
    expect(await request(() => can(asUser('mod'), 'cal.event.view', 'customer'))).toBe(false)
    // finance has no manifest in this tree: never served
    expect((await request(() => loadFacts(asUser('mod')))).disabledModules.has('finance')).toBe(true)
  })

  it('two requests do not share the memo: one request keeps what it loaded, the next sees what changed', async () => {
    const p = await person('memo')
    const first = request(async () => {
      expect(await can(asUser('memo'), 'idt.membership.manage', { unit: APP_A })).toBe(false)
      await grant(p, 'body_admin', BODY_A, { kind: 'org_unit', id: UNIT_A })
      // same request: the memo answers, no second read
      expect(await can(asUser('memo'), 'idt.membership.manage', { unit: APP_A })).toBe(false)
      const facts = await loadFacts(asUser('memo'))
      expect(await loadFacts(asUser('memo'))).toBe(facts)
    })
    await first
    expect(await request(() => can(asUser('memo'), 'idt.membership.manage', { unit: APP_A }))).toBe(true)
    const [a, b] = await Promise.all([request(() => loadFacts(asUser('memo'))), request(() => loadFacts(asUser('memo')))])
    expect(a).not.toBe(b)
  })

  it('outside a request nothing is memoised: every call reads the roster again', async () => {
    const p = await person('nostore')
    expect(await can(asUser('nostore'), 'idt.membership.manage', { unit: APP_A })).toBe(false)
    await grant(p, 'body_admin', BODY_A, { kind: 'org_unit', id: UNIT_A })
    expect(await can(asUser('nostore'), 'idt.membership.manage', { unit: APP_A })).toBe(true)
  })

  it('a read that fails denies (and loadFacts throws, so the wrapper can tell)', async () => {
    const real = h.app
    h.app = { begin: async () => { throw new Error('connection lost') } }
    try {
      expect(await request(() => can(asUser('m1'), 'files.use', 'customer'))).toBe(false)
      await expect(request(() => loadFacts(asUser('m1')))).rejects.toThrow('connection lost')
    } finally {
      h.app = real
    }
  })

  it('the clock of the facts is the database clock', async () => {
    const facts = await request(() => loadFacts(asUser('m1')))
    const [{ now }] = await owner((tx) => tx<{ now: Date }[]>`SELECT now() AS now`)
    expect(Math.abs(facts.now.getTime() - now!.getTime())).toBeLessThan(5_000)
  })
})

describe('idt.role.manage for the whole customer (what a reserved office title asks for)', () => {
  it('a council_admin holds it at scope customer; a body_admin of one committee holds it there only', async () => {
    await grant(await person('title-ca'), 'council_admin', VERWALTUNG, null)
    await grant(await person('title-ba'), 'body_admin', BODY_A, { kind: 'org_unit', id: UNIT_A })
    expect(await request(() => can(asUser('title-ca'), 'idt.role.manage', 'customer'))).toBe(true)
    expect(await request(() => can(asUser('title-ba'), 'idt.role.manage', { unit: APP_A }))).toBe(true)
    expect(await request(() => can(asUser('title-ba'), 'idt.role.manage', 'customer'))).toBe(false)
  })
})

describe('the statute facts come from the roster, never from a grant', () => {
  it('a voting member votes in their unit (app id); a non-voting helper holding the member grant does not', async () => {
    const v = await person('vot')
    await membership(v, UNIT_A, BODY_A, 'elected_member', true)
    const n = await person('nonvot')
    await membership(n, UNIT_A, BODY_A, 'non_voting_helper', false)
    expect(await request(() => can(asUser('vot'), 'gov.vote.cast', { unit: APP_A }))).toBe(true)
    expect(await request(() => can(asUser('vot'), 'gov.vote.cast', { unit: APP_B }))).toBe(false)
    expect(await request(() => isVoting(asUser('vot'), APP_A))).toBe(true)
    expect(await request(() => can(asUser('nonvot'), 'gov.vote.cast', { unit: APP_A }))).toBe(false)
    expect(await request(() => isVoting(asUser('nonvot'), APP_A))).toBe(false)
  })

  it('a voting membership that ends now is gone on the very next call', async () => {
    const p = await person('endnow')
    const m = await membership(p, UNIT_A, BODY_A, 'elected_member', true)
    expect(await request(() => isVoting(asUser('endnow'), APP_A))).toBe(true)
    await owner((tx) => tx`UPDATE idt.membership SET valid_until = current_date, end_reason = 'removed', ended_at = now() WHERE membership_id = ${m}::uuid`)
    expect(await request(() => isVoting(asUser('endnow'), APP_A))).toBe(false)
    expect(await request(() => can(asUser('endnow'), 'files.use', { unit: APP_A }))).toBe(false)
  })

  it('an office holder holds the office in the seat unit, by seat id too, and an office ended now is gone at once', async () => {
    const p = await person('office')
    const seat = uuid7()
    await owner((tx) => tx`
      INSERT INTO idt.seat (seat_id, customer_id, body_id, org_unit_id, title, seat_kind, fill_mode, holder_cardinality, voting, created_by_kind, updated_by_kind)
      VALUES (${seat}::uuid, ${CUSTOMER}::uuid, ${BODY_A}::uuid, ${UNIT_A}::uuid, 'Chair', 'office', 'appointment', 'single', false, 'system', 'system')`)
    const t = uuid7()
    await owner((tx) => tx`
      INSERT INTO idt.tenure (tenure_id, customer_id, body_id, seat_id, seat_holder_cardinality, person_id, starts_on, source, created_by_kind, updated_by_kind)
      VALUES (${t}::uuid, ${CUSTOMER}::uuid, ${BODY_A}::uuid, ${seat}::uuid, 'single', ${p}::uuid, current_date - 1, 'appointment', 'system', 'system')`)
    expect(await request(() => holdsOffice(asUser('office'), APP_A))).toBe(true)
    expect(await request(() => holdsOffice(asUser('office'), APP_A, seat))).toBe(true)
    expect(await request(() => holdsOffice(asUser('office'), APP_A, uuid7()))).toBe(false)
    expect(await request(() => holdsOffice(asUser('office'), APP_B))).toBe(false)
    expect(await request(() => can(asUser('office'), 'gov.office.hold', { unit: APP_A }))).toBe(true)
    await owner((tx) => tx`UPDATE idt.tenure SET ended_on = current_date, end_reason = 'removed', ended_at = now() WHERE tenure_id = ${t}::uuid`)
    expect(await request(() => holdsOffice(asUser('office'), APP_A))).toBe(false)
    expect(await request(() => can(asUser('office'), 'gov.office.hold', { unit: APP_A }))).toBe(false)
  })
})
