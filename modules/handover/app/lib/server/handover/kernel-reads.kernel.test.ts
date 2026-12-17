// @vitest-environment node
// The turnover proposals in KERNEL mode (user management, U12a): the people come from the roster port
// (getRosterFacts), never from the legacy tables, and the edge cases of the proposal rules hold: an office that
// ends today, two holders of one office across units, a successor that is not there, a grace period, an office that
// ended at once (not a holder), the ids the port returns (kernel ids of tenures are never stored or compared).
// The roster port is faked, so what is asserted is what the module asks of it and what it makes of the answer; the
// real port against a real kernel model is kernel-reads.kernel.integration.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  source: 'kernel' as 'app' | 'kernel',
  legacyQueries: [] as string[],
  facts: new Map<string, { at: string | null; value: unknown }[]>(),
  factsCalls: [] as { unit: string; at: string | null }[],
  offices: [] as { id: string; orgUnitId: string; name: string }[],
  history: new Map<string, unknown[]>(),
  historyCalls: [] as string[],
  historyFailure: null as Error | null,
  failure: null as Error | null,
}))

vi.mock('$lib/server/rollout', () => ({ getRollout: async () => h.source }))
vi.mock('$lib/server/db', () => ({
  getDb: () => async (strings: TemplateStringsArray) => {
    h.legacyQueries.push(strings.join('?'))
    return []
  },
}))
vi.mock('$lib/server/identity/display-names', () => ({ getDisplayNameResolver: () => ({ resolveMany: async (ids: readonly string[]) => new Map(ids.map((i) => [i, i])) }) }))
vi.mock('./roster-reads', () => ({ allOffices: async () => h.offices }))
vi.mock('$lib/server/governance/governance-db', () => ({
  listHistory: async (unit: string) => {
    h.historyCalls.push(unit)
    if (h.failure) throw h.failure
    if (h.historyFailure) throw h.historyFailure
    return h.history.get(unit) ?? []
  },
}))
vi.mock('$lib/server/roster/read', () => ({
  getRosterFacts: async (unit: string, at?: Date) => {
    h.factsCalls.push({ unit, at: at ? at.toISOString() : null })
    if (h.failure) throw h.failure
    const answers = h.facts.get(unit) ?? []
    const wanted = at ? at.toISOString().slice(0, 10) : null
    const hit = answers.find((a) => a.at === wanted) ?? answers.find((a) => a.at === null && wanted === null)
    return hit?.value ?? { voting: [], nonVoting: [], members: [], holders: [] }
  },
}))

import { roleAssignmentsOfRoles, unitMembersWithTerm } from './kernel-reads'

const UNIT_A = '0192f0c4-1111-7000-8000-00000000000a'
const UNIT_B = '0192f0c4-1111-7000-8000-00000000000b'
// one legacy office (app_seat_id) and one created after the cutover (addressed by its seat id)
const SEAT_LEGACY = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1'
const SEAT_NEW = '0192f0c4-2222-7000-8000-00000000000a'
const SEAT_B = '0192f0c4-2222-7000-8000-00000000000b'

const holder = (seatId: string, userId: string, o: { plannedEndOn?: string | null; endedOn?: string | null; inGrace?: boolean } = {}) => ({
  seatId,
  userId,
  inGrace: o.inGrace ?? false,
  plannedEndOn: o.plannedEndOn ?? null,
  endedOn: o.endedOn ?? null,
})
const facts = (holders: unknown[], members: unknown[] = []) => ({ voting: [], nonVoting: [], members, holders })
const byJson = (a: unknown, b: unknown): number => JSON.stringify(a).localeCompare(JSON.stringify(b))
// what the port's listHistory returns: dates are Date objects (the database's date columns), a person may be null (erased)
const hist = (roleId: string, userId: string | null, reason: 'expired' | 'resigned' | 'removed' | 'recalled', start: string, end: string, id = `tenure-${roleId}-${userId}-${end}`) => ({
  id,
  role_id: roleId,
  user_keycloak_id: userId,
  start_date: new Date(`${start}T00:00:00.000Z`),
  end_date: new Date(`${end}T00:00:00.000Z`),
  ended_reason: reason,
  created_at: new Date(`${end}T00:00:00.000Z`),
})
const setHistory = (unit: string, ...rows: unknown[]) => {
  h.history.set(unit, [...(h.history.get(unit) ?? []), ...rows])
}
const setFacts = (unit: string, value: unknown, at: string | null = null) => {
  h.facts.set(unit, [...(h.facts.get(unit) ?? []), { at, value }])
}

beforeEach(() => {
  h.source = 'kernel'
  h.legacyQueries = []
  h.facts = new Map()
  h.factsCalls = []
  h.history = new Map()
  h.historyCalls = []
  h.historyFailure = null
  h.failure = null
  h.offices = [
    { id: SEAT_LEGACY, orgUnitId: UNIT_A, name: 'Vorsitz' },
    { id: SEAT_NEW, orgUnitId: UNIT_A, name: 'Kasse' },
    { id: SEAT_B, orgUnitId: UNIT_B, name: 'Vorsitz' },
  ]
})

describe('roleAssignmentsOfRoles in kernel mode', () => {
  it('reads the holders from the roster port and never touches the legacy tables', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { plannedEndOn: '2027-03-31' })]))
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ roleId: SEAT_LEGACY, userId: 'alice', endDate: '2027-03-31' })
    expect(h.legacyQueries).toEqual([])
    expect(h.factsCalls).toEqual([{ unit: UNIT_A, at: null }])
  })

  it('a stored legacy office id and an office created after the cutover (seat id) both resolve; the id of a row is no tenure id of the port', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { plannedEndOn: '2027-03-31' }), holder(SEAT_NEW, 'bob', { plannedEndOn: '2027-04-30' })]))
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY, SEAT_NEW])
    expect(rows.map((r) => [r.roleId, r.userId, r.endDate]).sort(byJson)).toEqual(
      [
        [SEAT_LEGACY, 'alice', '2027-03-31'],
        [SEAT_NEW, 'bob', '2027-04-30'],
      ].sort(byJson),
    )
    // the row ids are made here, from the office, the person and the dates: they are never the kernel's tenure ids and are unique
    expect(new Set(rows.map((r) => r.id)).size).toBe(2)
  })

  it('only the asked offices come back, and an unknown office asks nothing', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { plannedEndOn: '2027-03-31' }), holder(SEAT_NEW, 'bob', { plannedEndOn: '2027-04-30' })]))
    expect((await roleAssignmentsOfRoles([SEAT_NEW])).map((r) => r.userId)).toEqual(['bob'])
    h.factsCalls.length = 0
    expect(await roleAssignmentsOfRoles(['0192f0c4-9999-7000-8000-000000000999'])).toEqual([])
    expect(h.factsCalls).toEqual([])
    expect(await roleAssignmentsOfRoles([])).toEqual([])
  })

  it('an office that ends today is a holder with that end date (a planned end today stays live to the end of the day)', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { endedOn: '2027-03-01' })]))
    const [row] = await roleAssignmentsOfRoles([SEAT_LEGACY])
    expect(row).toMatchObject({ userId: 'alice', endDate: '2027-03-01' })
  })

  it('a person whose office ended at once, or who was recalled, is not a holder: the port does not list them and their history rows (removed, resigned, recalled) are no late handover', async () => {
    setFacts(UNIT_A, facts([]))
    setHistory(
      UNIT_A,
      hist(SEAT_LEGACY, 'frank', 'removed', '2026-01-01', '2027-03-01'),
      hist(SEAT_LEGACY, 'gina', 'recalled', '2026-01-01', '2027-03-01'),
      hist(SEAT_LEGACY, 'hana', 'resigned', '2026-01-01', '2027-03-01'),
    )
    expect(await roleAssignmentsOfRoles([SEAT_LEGACY])).toEqual([])
  })

  it('a LATE handover: an office that ended by date (history reason expired) is still a row, with its start and end day, as app mode keeps it', async () => {
    setFacts(UNIT_A, facts([]))
    setHistory(UNIT_A, hist(SEAT_LEGACY, 'alice', 'expired', '2026-03-01', '2027-02-19'))
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ roleId: SEAT_LEGACY, userId: 'alice', startDate: '2026-03-01', endDate: '2027-02-19' })
    // the id of the row is made here, never the kernel's tenure id
    expect(rows[0]!.id).not.toContain('tenure-')
    expect(h.legacyQueries).toEqual([])
  })

  it('late handovers only for the asked offices, never an erased person, and each unit once', async () => {
    setFacts(UNIT_A, facts([]))
    setHistory(
      UNIT_A,
      hist(SEAT_LEGACY, 'alice', 'expired', '2026-03-01', '2027-02-19'),
      hist(SEAT_NEW, 'bob', 'expired', '2026-03-01', '2027-02-19'),
      hist(SEAT_LEGACY, null, 'expired', '2026-03-01', '2027-02-18'),
    )
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY])
    expect(rows.map((r) => r.userId)).toEqual(['alice'])
    expect(h.historyCalls).toEqual([UNIT_A])
  })

  it('an office that was filled again has no late handover: the current holder (another person or the same, re-elected) comes first and only their own row stays', async () => {
    // refilled by another person: the old term ended by date, the seat is held again: app mode archives the old row at the assignment
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'hana', { plannedEndOn: '2028-03-31' })]))
    setHistory(UNIT_A, hist(SEAT_LEGACY, 'alice', 'expired', '2025-04-01', '2027-02-19'))
    const refilled = await roleAssignmentsOfRoles([SEAT_LEGACY])
    expect(refilled.map((r) => [r.userId, r.endDate])).toEqual([['hana', '2028-03-31']])
    // the same person re-elected: the stale row of the old term must not hide the real end of the new one
    h.facts = new Map()
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { plannedEndOn: '2028-03-31' })]))
    const reelected = await roleAssignmentsOfRoles([SEAT_LEGACY])
    expect(reelected.map((r) => [r.userId, r.endDate])).toEqual([['alice', '2028-03-31']])
  })

  it('a later history row of the same office (any reason) also ends the late handover of the earlier one; the newest ended-by-date term is still late', async () => {
    setFacts(UNIT_A, facts([]))
    setHistory(
      UNIT_A,
      hist(SEAT_LEGACY, 'alice', 'expired', '2024-04-01', '2025-03-31'),
      hist(SEAT_LEGACY, 'bob', 'expired', '2025-04-01', '2026-03-31'),
      hist(SEAT_LEGACY, 'carla', 'removed', '2026-04-01', '2026-09-30'),
      hist(SEAT_NEW, 'dave', 'expired', '2024-04-01', '2025-03-31'),
      hist(SEAT_NEW, 'erin', 'expired', '2025-04-01', '2026-03-31'),
    )
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY, SEAT_NEW])
    // SEAT_LEGACY was refilled after bob (carla, removed at once: no late handover of her own); SEAT_NEW: only erin, the last term
    expect(rows.map((r) => [r.roleId, r.userId, r.endDate])).toEqual([[SEAT_NEW, 'erin', '2026-03-31']])
  })

  it('a holder of another office does not end the late handover of this one', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_NEW, 'bob', { plannedEndOn: '2028-03-31' })]))
    setHistory(UNIT_A, hist(SEAT_LEGACY, 'alice', 'expired', '2025-04-01', '2027-02-19'))
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY, SEAT_NEW])
    expect(rows.map((r) => [r.roleId, r.userId]).sort(byJson)).toEqual([[SEAT_LEGACY, 'alice'], [SEAT_NEW, 'bob']].sort(byJson))
  })

  it('a holder in grace keeps the planned end that has passed (the late handover)', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { plannedEndOn: '2027-02-20', inGrace: true })]))
    expect((await roleAssignmentsOfRoles([SEAT_LEGACY]))[0]).toMatchObject({ userId: 'alice', endDate: '2027-02-20' })
  })

  it('a holder with no end at all has a null end date (proposes nothing, never throws)', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice')]))
    expect((await roleAssignmentsOfRoles([SEAT_LEGACY]))[0]).toMatchObject({ userId: 'alice', endDate: null, startDate: null })
  })

  it('two holders of one office name across two units are two rows, each in its own unit', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { plannedEndOn: '2027-03-10' })]))
    setFacts(UNIT_B, facts([holder(SEAT_B, 'bob', { plannedEndOn: '2027-03-12' })]))
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY, SEAT_B])
    expect(rows.map((r) => [r.roleId, r.userId]).sort(byJson)).toEqual([[SEAT_LEGACY, 'alice'], [SEAT_B, 'bob']].sort(byJson))
    expect(h.factsCalls.map((c) => c.unit).sort()).toEqual([UNIT_A, UNIT_B])
  })

  it('a successor that is not there is simply missing: no row, no failure', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { endedOn: '2027-03-20' })]))
    setFacts(UNIT_A, facts([]), '2027-03-21')
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY])
    expect(rows).toHaveLength(1)
    expect(h.factsCalls).toContainEqual({ unit: UNIT_A, at: '2027-03-21T12:00:00.000Z' })
  })

  it('a successor who starts the day after the end shows as a row that starts then (kernel mode ends the predecessor the day before)', async () => {
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { endedOn: '2027-03-20' })]))
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'bob', { plannedEndOn: '2028-03-20' })]), '2027-03-21')
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY])
    const succ = rows.find((r) => r.userId === 'bob')
    expect(succ).toMatchObject({ roleId: SEAT_LEGACY, startDate: '2027-03-21', endDate: '2028-03-20' })
    expect(rows.find((r) => r.userId === 'alice')).toMatchObject({ startDate: null, endDate: '2027-03-20' })
  })

  it('a co-holder who was there before is no successor', async () => {
    const co = holder(SEAT_LEGACY, 'carla', { plannedEndOn: '2028-01-01' })
    setFacts(UNIT_A, facts([holder(SEAT_LEGACY, 'alice', { endedOn: '2027-03-20' }), co]))
    setFacts(UNIT_A, facts([co]), '2027-03-21')
    const rows = await roleAssignmentsOfRoles([SEAT_LEGACY])
    expect(rows.filter((r) => r.userId === 'carla')).toHaveLength(1)
    expect(rows.find((r) => r.userId === 'carla')!.startDate).toBeNull()
  })

  it('a failing read is thrown, never an empty answer', async () => {
    h.failure = new Error('kernel model unreadable')
    await expect(roleAssignmentsOfRoles([SEAT_LEGACY])).rejects.toThrow('kernel model unreadable')
  })

  it('a failing history read is thrown too, never "no late handovers"', async () => {
    setFacts(UNIT_A, facts([]))
    h.historyFailure = new Error('history unreadable')
    await expect(roleAssignmentsOfRoles([SEAT_LEGACY])).rejects.toThrow('history unreadable')
  })
})

describe('unitMembersWithTerm in kernel mode', () => {
  it('lists the members that have an end of membership, from the port, in order of the end and the person', async () => {
    setFacts(
      UNIT_A,
      facts(
        [],
        [
          { userId: 'bob', validUntil: '2027-06-30' },
          { userId: 'alice', validUntil: '2027-03-31' },
          { userId: 'carla', validUntil: null },
        ],
      ),
    )
    expect(await unitMembersWithTerm([UNIT_A])).toEqual([
      { orgUnitId: UNIT_A, userId: 'alice', termEnd: '2027-03-31' },
      { orgUnitId: UNIT_A, userId: 'bob', termEnd: '2027-06-30' },
    ])
    expect(h.legacyQueries).toEqual([])
  })

  it('asks nothing for no units, and a failing read is thrown', async () => {
    expect(await unitMembersWithTerm([])).toEqual([])
    expect(h.factsCalls).toEqual([])
    h.failure = new Error('kernel model unreadable')
    await expect(unitMembersWithTerm([UNIT_A])).rejects.toThrow('kernel model unreadable')
  })
})

describe('app mode is unchanged', () => {
  it('reads the legacy tables and never the roster port', async () => {
    h.source = 'app'
    await roleAssignmentsOfRoles([SEAT_LEGACY])
    await unitMembersWithTerm([UNIT_A])
    expect(h.legacyQueries.map((q) => /FROM (role_assignments|org_unit_members)/.exec(q)?.[1])).toEqual(['role_assignments', 'org_unit_members'])
    expect(h.factsCalls).toEqual([])
  })
})
