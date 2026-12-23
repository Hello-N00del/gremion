// usermgmt U8: derived grants (membership_default, seat_tenure) open and close WITHOUT grant events (the roster row they follow is the
// event). The sweep keeps that rule: it moves the state of a derived grant (scheduled -> active, active -> expired) and emits nothing
// for it, while every other grant keeps its granted and expired events.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sweepGrants } from '../../src/authz/sweep.ts'
import { buildWorld, dayOffset, insertMembership, insertOrgUnit, makeRegistry, originGrants, seedGrant, type World } from './world.ts'

let w: World
let unit: string
const reg = makeRegistry(['publishing', 'votes', 'board', 'calendar', 'finance'])

beforeAll(async () => {
  w = await buildWorld('sweepderived', undefined, ['a', 'b', 'c'])
  unit = await insertOrgUnit(w.db.admin, w.db.customerId, w.bodyA, 'committee', 'Haushalt')
})
afterAll(async () => {
  await w?.db.close()
})

/** The tables' own triggers refuse to move a row back in time: the clock cannot be turned, so a row is put into the state the sweep acts on. */
async function setRow(sql: string): Promise<void> {
  await w.db.admin.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`
    await tx.unsafe(sql)
  })
}
const events = async (subject: string) =>
  (await w.db.admin<{ event_type: string }[]>`SELECT event_type FROM idt.outbox WHERE event_type LIKE 'de.gremion.idt.grant.%' AND data->>'subject_person_id' = ${subject} ORDER BY event_time`).map((r) => r.event_type)

describe('the sweep and derived grants', () => {
  it('activating and expiring a derived grant moves its state and emits no grant event; a directly issued grant keeps both events', async () => {
    const m1 = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: w.persons.a!, validFrom: await dayOffset(w.db.admin, -2) })
    const m2 = await insertMembership(w.db.admin, w.db.customerId, { bodyId: w.bodyA, orgUnitId: unit, personId: w.persons.b!, validFrom: await dayOffset(w.db.admin, -2) })
    const [g1] = await originGrants(w.db.admin, { membershipId: m1 })
    const [g2] = await originGrants(w.db.admin, { membershipId: m2 })
    await setRow(`UPDATE idt.authz_grant SET state = 'scheduled' WHERE grant_id = '${g1!.grant_id}'::uuid`)
    await setRow(`UPDATE idt.authz_grant SET valid_until = now() - interval '1 hour' WHERE grant_id = '${g2!.grant_id}'::uuid`)
    // a directly issued grant in the same two states
    const direct = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.c!, key: 'body_admin', state: 'scheduled', validFrom: new Date(Date.now() - 3600_000).toISOString() })
    const expiring = await seedGrant(w.db.admin, w.db.customerId, { bodyId: w.bodyA, personId: w.persons.c!, key: 'chair', validFrom: new Date(Date.now() - 7200_000).toISOString(), validUntil: new Date(Date.now() - 3600_000).toISOString() })

    const swept = await sweepGrants(w.db.app, reg.read, w.db.customerId)
    expect(swept).toMatchObject({ activated: 2, expired: 2 })
    const state = async (id: string) => (await w.db.admin<{ state: string }[]>`SELECT state FROM idt.authz_grant WHERE grant_id = ${id}::uuid`)[0]!.state
    expect([await state(g1!.grant_id), await state(g2!.grant_id), await state(direct), await state(expiring)]).toEqual(['active', 'expired', 'active', 'expired'])
    expect(await events(w.persons.a!)).toEqual([])
    expect(await events(w.persons.b!)).toEqual([])
    expect(await events(w.persons.c!)).toEqual(expect.arrayContaining(['de.gremion.idt.grant.granted.v1', 'de.gremion.idt.grant.expired.v1']))
  })
})
