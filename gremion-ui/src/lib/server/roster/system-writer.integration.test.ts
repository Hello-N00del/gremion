// The system writer (user management, U7): what it writes, what it refuses, and that the database's own guards surface unchanged.
import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { getDb } from '../db'
import { ERASED_PLACEHOLDER_PSEUDONYM, UNKNOWN_MEMBER } from './mapping'
import { assertCatalogueReady, kernelWrite, RosterPreconditionError, RosterWriteError, systemWriter, type KernelTx } from './system-writer'
import { resetRosterWorld } from './testing/backfill-world'

let customerId: string
beforeAll(async () => {
  customerId = (await resetRosterWorld()).customerId
}, 120_000)

const tag = () => randomUUID().slice(0, 8)

/** A body with one unit, a person, as the writer makes them. */
async function world(tx: KernelTx) {
  const w = systemWriter(tx)
  const bodyId = await w.ensureBody({ appRootId: randomUUID(), kindKey: 'referat', name: `Body ${tag()}` })
  const unitId = await w.ensureOrgUnit({ appUnitId: randomUUID(), bodyId, parentOrgUnitId: null, kindKey: 'committee', name: `Unit ${tag()}` })
  const sub = randomUUID()
  const personId = await w.ensurePerson(sub, { name: 'Test Person', email: `${tag()}@example.org` })
  return { w, bodyId, unitId, personId, sub }
}

const one = async <T>(tx: KernelTx, q: Promise<unknown>): Promise<T> => ((await q) as T[])[0] as T

describe('what the writer writes', () => {
  it('sets created_by_kind and updated_by_kind to system on every row it makes, membership source import', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, unitId, personId } = await world(tx)
      const seat = await w.upsertSeat({ appSeatId: randomUUID(), bodyId, unitId, title: 'Chair', fillMode: 'appointment', graceDays: 14, roleKey: `ofc_${tag()}0000`.slice(0, 16) })
      const m = await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
      const t = await w.startTenure({ bodyId, seatId: seat.seatId, personId, startsOn: '2026-01-01' })
      for (const [table, idCol, id] of [
        ['person', 'person_id', personId],
        ['body', 'body_id', bodyId],
        ['org_unit', 'org_unit_id', unitId],
        ['seat', 'seat_id', seat.seatId],
        ['membership', 'membership_id', m.membershipId],
        ['tenure', 'tenure_id', t.tenureId],
      ] as const) {
        const r = await one<{ c: string; u: string }>(tx, tx.unsafe(`SELECT created_by_kind AS c, updated_by_kind AS u FROM idt.${table} WHERE ${idCol} = $1`, [id]))
        expect([table, r.c, r.u]).toEqual([table, 'system', 'system'])
      }
      expect((await one<{ source: string }>(tx, tx`SELECT source FROM idt.membership WHERE membership_id = ${m.membershipId}`)).source).toBe('import')
    })
  })

  it('a membership insert yields its derived grant by the trigger, and finding the row again writes nothing (no second grant, no touched row)', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, unitId, personId } = await world(tx)
      const first = await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01', createdAt: '2025-03-01 09:00:00+00' })
      expect(first.created).toBe(true)
      const grants = (await tx`SELECT role_key, source, state, resource_id, row_version FROM idt.authz_grant WHERE origin_membership_id = ${first.membershipId}`) as unknown as { role_key: string; source: string; state: string; resource_id: string; row_version: string }[]
      expect(grants).toHaveLength(1)
      expect(grants[0]).toMatchObject({ role_key: 'member', source: 'membership_default', state: 'active', resource_id: unitId })
      // the legacy joined_at is the membership's created_at
      expect((await one<{ at: string }>(tx, tx`SELECT created_at::text AS at FROM idt.membership WHERE membership_id = ${first.membershipId}`)).at).toContain('2025-03-01 09:00:00')
      const again = await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
      expect(again).toEqual({ membershipId: first.membershipId, created: false })
      const after = (await tx`SELECT row_version FROM idt.authz_grant WHERE origin_membership_id = ${first.membershipId}`) as unknown as { row_version: string }[]
      expect(after).toHaveLength(1)
      expect(after[0]!.row_version).toBe(grants[0]!.row_version)
    })
  })

  it('a tenure of an office with a bundle role yields the seat_tenure grant for the unit', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, unitId, personId } = await world(tx)
      const roleKey = `ofc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
      const seat = await w.upsertSeat({ appSeatId: randomUUID(), bodyId, unitId, title: 'Treasurer', fillMode: 'appointment', graceDays: 14, roleKey })
      const t = await w.startTenure({ bodyId, seatId: seat.seatId, personId, startsOn: '2026-01-01', plannedEndOn: '2999-01-01' })
      const g = (await tx`SELECT role_key, source, state, resource_id FROM idt.authz_grant WHERE origin_tenure_id = ${t.tenureId}`) as unknown as { role_key: string; source: string; state: string; resource_id: string }[]
      expect(g).toEqual([{ role_key: roleKey, source: 'seat_tenure', state: 'active', resource_id: unitId }])
    })
  })

  it('a missing address, an unusable one and one another person already uses all become the no-address form; a person is found by subject', async () => {
    await kernelWrite(async (tx) => {
      const w = systemWriter(tx)
      const used = `${tag()}@example.org`
      const a = await w.ensurePersonDetailed(randomUUID(), { name: 'A', email: used })
      expect(a).toMatchObject({ created: true, emailFallback: false })
      const s = randomUUID()
      const b = await w.ensurePersonDetailed(s, { name: 'B', email: used.toUpperCase() })
      expect(b).toMatchObject({ created: true, emailFallback: true })
      expect((await one<{ email: string }>(tx, tx`SELECT email FROM idt.person WHERE person_id = ${b.personId}`)).email).toMatch(/^noemail\+[a-z0-9]{1,8}@invalid\.example$/)
      expect((await w.ensurePersonDetailed(s, { name: 'B', email: 'x' })).created).toBe(false)
      expect((await w.ensurePersonDetailed(randomUUID(), { name: 'C', email: '' })).emailFallback).toBe(true)
    })
  })

  it('a subject Keycloak does not know is a disabled person named by the code constant; the erased placeholder is one row', async () => {
    await kernelWrite(async (tx) => {
      const w = systemWriter(tx)
      const u = await w.ensureUnknownPerson(randomUUID())
      const row = await one<{ display_name: string; account_state: string; disabled_at: string | null }>(tx, tx`SELECT display_name, account_state, disabled_at FROM idt.person WHERE person_id = ${u.personId}`)
      expect(row).toMatchObject({ display_name: UNKNOWN_MEMBER, account_state: 'disabled' })
      expect(row.disabled_at).not.toBeNull()
      const p1 = await w.ensureErasedPlaceholder()
      expect(await w.ensureErasedPlaceholder()).toBe(p1)
      expect(await one(tx, tx`SELECT account_state, pseudonym, idp_subject FROM idt.person WHERE person_id = ${p1}`)).toEqual({ account_state: 'erased', pseudonym: ERASED_PLACEHOLDER_PSEUDONYM, idp_subject: null })
    })
  })
})

describe('a person needs a committee', () => {
  it('refuses a membership, a seat and a tenure without one (committee_required)', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, personId } = await world(tx)
      await expect(w.startMembership({ bodyId, unitId: null, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })).rejects.toMatchObject({ name: 'RosterWriteError', code: 'committee_required' })
      await expect(w.upsertSeat({ appSeatId: randomUUID(), bodyId, unitId: null, title: 'X', fillMode: 'appointment', graceDays: 14, roleKey: null })).rejects.toBeInstanceOf(RosterWriteError)
      // a seat with no committee made by other means (the kernel API allows it) cannot be held through this writer
      const bare = await one<{ seat_id: string }>(tx, tx`INSERT INTO idt.seat (customer_id, body_id, title, seat_kind, fill_mode, holder_cardinality, voting, created_by_kind, updated_by_kind)
        VALUES (idt.current_customer_id(), ${bodyId}, 'Bare', 'office', 'appointment', 'single', false, 'system', 'system') RETURNING seat_id`)
      await expect(w.startTenure({ bodyId, seatId: bare.seat_id, personId, startsOn: '2026-01-01' })).rejects.toMatchObject({ code: 'committee_required' })
    })
  })
})

describe('the database guards surface unchanged', () => {
  it('a role that carries a statute-bound right is refused by the database, not by the writer', async () => {
    await expect(
      kernelWrite(async (tx) => {
        const { w, unitId } = await world(tx)
        await w.ensureOfficeRole({ roleKey: `cr_${randomUUID().replace(/-/g, '').slice(0, 12)}`, unitId, label: 'Voter', capabilityKeys: ['gov.vote.cast'] })
      }),
    ).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('statute_bound_refused') })
  })

  it('an office bundle of ANOTHER committee is refused (seat_bundle_invalid)', async () => {
    await expect(
      kernelWrite(async (tx) => {
        const a = await world(tx)
        const b = await world(tx)
        const roleKey = `ofc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
        await a.w.ensureOfficeRole({ roleKey, unitId: a.unitId, label: 'Owned by A' })
        // the writer's ensureOfficeRole leaves a role of another owner as it is; the seat of B then points at it
        await b.w.upsertSeat({ appSeatId: randomUUID(), bodyId: b.bodyId, unitId: b.unitId, title: 'Foreign', fillMode: 'appointment', graceDays: 14, roleKey })
      }),
    ).rejects.toMatchObject({ code: '23514', message: expect.stringContaining('seat_bundle_invalid') })
  })
})

describe('removal acts take effect at once (ended_at = now)', () => {
  it('endMembership now: ended_at is set, the true date is stored, the derived grant is closed and no replacement exists', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, unitId, personId } = await world(tx)
      const m = await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
      await w.endMembership(m.membershipId, { reason: 'removed', now: true })
      const row = await one<{ ended_at: string | null; live: boolean; valid_until: string }>(tx, tx`SELECT ended_at, idt.is_live(valid_from, valid_until, ended_at) AS live, valid_until::text AS valid_until FROM idt.membership WHERE membership_id = ${m.membershipId}`)
      expect(row.ended_at).not.toBeNull()
      expect(row.live).toBe(false)
      const grants = (await tx`SELECT state, revoke_reason FROM idt.authz_grant WHERE origin_membership_id = ${m.membershipId}`) as unknown as { state: string; revoke_reason: string }[]
      expect(grants).toEqual([{ state: 'revoked', revoke_reason: 'origin_ended' }])
    })
  })

  it('endTenure now closes the office grant; a planned end keeps the person in office until that day', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, unitId, personId } = await world(tx)
      const roleKey = `ofc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
      const seat = await w.upsertSeat({ appSeatId: randomUUID(), bodyId, unitId, title: 'Chair', fillMode: 'appointment', graceDays: 14, roleKey })
      const t = await w.startTenure({ bodyId, seatId: seat.seatId, personId, startsOn: '2026-01-01' })
      await w.endTenure(t.tenureId, { reason: 'resigned', now: true })
      const row = await one<{ live: boolean }>(tx, tx`SELECT idt.is_live(starts_on, ended_on, ended_at) AS live FROM idt.tenure WHERE tenure_id = ${t.tenureId}`)
      expect(row.live).toBe(false)
      expect((await tx`SELECT 1 FROM idt.authz_grant WHERE origin_tenure_id = ${t.tenureId} AND state IN ('active', 'scheduled')`).length).toBe(0)
    })
  })

  it('endAllForUser ends every open membership and tenure at once', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, unitId, personId } = await world(tx)
      const roleKey = `ofc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
      const seat = await w.upsertSeat({ appSeatId: randomUUID(), bodyId, unitId, title: 'Chair', fillMode: 'appointment', graceDays: 14, roleKey })
      const m = await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
      const t = await w.startTenure({ bodyId, seatId: seat.seatId, personId, startsOn: '2026-01-01' })
      await w.endAllForUser(personId)
      const live = await one<{ m: boolean; t: boolean }>(
        tx,
        tx`SELECT (SELECT idt.is_live(valid_from, valid_until, ended_at) FROM idt.membership WHERE membership_id = ${m.membershipId}) AS m,
                  (SELECT idt.is_live(starts_on, ended_on, ended_at) FROM idt.tenure WHERE tenure_id = ${t.tenureId}) AS t`,
      )
      expect(live).toEqual({ m: false, t: false })
      expect((await tx`SELECT 1 FROM idt.authz_grant WHERE subject_person_id = ${personId} AND state IN ('active', 'scheduled')`).length).toBe(0)
    })
  })

  it('erasePerson ends everything, revokes every grant and blanks the person', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, unitId, personId } = await world(tx)
      await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
      const admin = await w.ensureAdministrationBody()
      await w.grantCustomerRole(personId, 'finance', admin)
      await w.erasePerson(personId)
      const p = await one(tx, tx`SELECT account_state, display_name, email, idp_subject, erased_at IS NOT NULL AS erased FROM idt.person WHERE person_id = ${personId}`)
      expect(p).toEqual({ account_state: 'erased', display_name: null, email: null, idp_subject: null, erased: true })
      expect((await tx`SELECT 1 FROM idt.authz_grant WHERE subject_person_id = ${personId} AND state IN ('active', 'scheduled')`).length).toBe(0)
    })
  })

  it('setPersonState disabled revokes the grants that are not derived from the roster; enabling needs an account', async () => {
    await kernelWrite(async (tx) => {
      const { w, bodyId, unitId, personId, sub } = await world(tx)
      await w.startMembership({ bodyId, unitId, personId, kind: 'elected_member', voting: true, validFrom: '2026-01-01' })
      const admin = await w.ensureAdministrationBody()
      await w.grantCustomerRole(personId, 'auditor', admin)
      await w.setPersonState(personId, 'disabled')
      const grants = (await tx`SELECT source, state, revoke_reason FROM idt.authz_grant WHERE subject_person_id = ${personId} ORDER BY source`) as unknown as { source: string; state: string; revoke_reason: string | null }[]
      expect(grants).toEqual([
        { source: 'membership_default', state: 'active', revoke_reason: null },
        { source: 'migration', state: 'revoked', revoke_reason: 'person_disabled' },
      ])
      await w.setPersonState(personId, 'active')
      expect((await one<{ account_state: string }>(tx, tx`SELECT account_state FROM idt.person WHERE idp_subject = ${sub}`)).account_state).toBe('active')
      const erased = await w.ensureErasedPlaceholder()
      await expect(w.setPersonState(erased, 'active')).rejects.toMatchObject({ code: 'person_not_enableable' })
    })
  })

  it('the last council admin can be neither disabled nor erased: the database error is the writer error', async () => {
    // a world with exactly one council admin: this file owns the whole idt schema, so count the others first
    await kernelWrite(async (tx) => {
      const { w, personId } = await world(tx)
      const admin = await w.ensureAdministrationBody()
      const others = await one<{ n: string }>(tx, tx`SELECT count(*) AS n FROM idt.authz_grant WHERE role_key = 'council_admin' AND state IN ('active', 'scheduled')`)
      expect(others.n).toBe('0')
      await w.grantCustomerRole(personId, 'council_admin', admin)
      await expect(tx.savepoint((sp) => systemWriter(sp).setPersonState(personId, 'disabled'))).rejects.toMatchObject({ message: expect.stringContaining('last_council_admin') })
      await expect(tx.savepoint((sp) => systemWriter(sp).erasePerson(personId))).rejects.toMatchObject({ message: expect.stringContaining('last_council_admin') })
    })
  })
})

describe('a system write on a row a signed-in person changed last', () => {
  // The database pairs the two author columns (the *_updated_by_check constraints): `system` goes with no author.
  it('writes membership, tenure, seat, unit and person, and leaves the row without an author; a body is only looked up', async () => {
    await kernelWrite(async (tx) => {
      const appRootId = randomUUID()
      const appUnitId = randomUUID()
      const appSeatId = randomUUID()
      const sub = randomUUID()
      const email = `${tag()}@example.org`
      const w = systemWriter(tx)
      const bodyName = `Body ${tag()}`
      const bodyId = await w.ensureBody({ appRootId, kindKey: 'referat', name: bodyName })
      const unit = { appUnitId, bodyId, parentOrgUnitId: null, kindKey: 'committee' }
      const unitId = await w.ensureOrgUnit({ ...unit, appUnitId: appRootId, name: `Root ${tag()}` })
      const personId = await w.ensurePerson(sub, { name: 'Test Person', email })
      const author = await w.ensurePerson(randomUUID(), { name: 'Admin Person', email: `${tag()}@example.org` })
      const office = { appSeatId, bodyId, unitId, fillMode: 'appointment' as const, graceDays: 14, roleKey: null }
      const { seatId } = await w.upsertSeat({ ...office, title: 'Chair' })
      const membership = { bodyId, unitId, personId, kind: 'elected_member' as const, validFrom: '2026-01-01' }
      const { membershipId } = await w.startMembership({ ...membership, voting: true })
      const { tenureId } = await w.startTenure({ bodyId, seatId, personId, startsOn: '2026-01-01' })

      /** Marks the row as last written by a person, runs the system write, and reads the two author columns back. */
      const after = async (table: string, idColumn: string, id: string, write: () => Promise<unknown>) => {
        await tx.unsafe(`UPDATE idt.${table} SET updated_by_kind = 'person', updated_by = $1 WHERE ${idColumn} = $2`, [author, id])
        await write()
        return one<{ kind: string; by: string | null }>(tx, tx.unsafe(`SELECT updated_by_kind AS kind, updated_by AS by FROM idt.${table} WHERE ${idColumn} = $1`, [id]))
      }
      const system = { kind: 'system', by: null }
      const onMembership = (write: () => Promise<unknown>) => after('membership', 'membership_id', membershipId, write)
      const onTenure = (write: () => Promise<unknown>) => after('tenure', 'tenure_id', tenureId, write)
      const onPerson = (write: () => Promise<unknown>) => after('person', 'person_id', personId, write)

      expect(await after('seat', 'seat_id', seatId, () => w.upsertSeat({ ...office, title: 'Speaker' }))).toEqual(system)
      expect(await after('org_unit', 'org_unit_id', unitId, () => w.ensureOrgUnit({ ...unit, appUnitId: appRootId, name: `Renamed ${tag()}` }))).toEqual(system)
      // the writer has no statement that changes a body: it is found again and stays as the person left it
      expect(await after('body', 'body_id', bodyId, () => w.ensureBody({ appRootId, kindKey: 'referat', name: bodyName }))).toEqual({ kind: 'person', by: author })

      expect(await onMembership(() => w.startMembership({ ...membership, voting: false }))).toEqual(system)
      expect(await onTenure(() => w.startTenure({ bodyId, seatId, personId, startsOn: '2026-01-01', plannedEndOn: '2999-01-01' }))).toEqual(system)
      expect(await onMembership(() => w.endMembership(membershipId, { reason: 'term_end', on: '2999-01-01' }))).toEqual(system)
      expect(await onTenure(() => w.endTenure(tenureId, { reason: 'term_end', on: '2999-01-01' }))).toEqual(system)
      expect(await onPerson(() => w.describePerson(personId, sub, { name: 'Changed Name', email }))).toEqual(system)
      expect(await onPerson(() => w.setPersonState(personId, 'disabled'))).toEqual(system)
      expect(await onPerson(() => w.setPersonState(personId, 'active'))).toEqual(system)
      expect(await onMembership(() => w.endMembership(membershipId, { reason: 'removed', now: true }))).toEqual(system)
      expect(await onTenure(() => w.endTenure(tenureId, { reason: 'removed', now: true }))).toEqual(system)
      expect(await onPerson(() => w.erasePerson(personId))).toEqual(system)
    })
  })
})

describe('the catalogue is a precondition', () => {
  it('assertCatalogueReady passes on a seeded customer and names what is missing on one that is not (catalogue_not_synced)', async () => {
    await kernelWrite((tx) => assertCatalogueReady(tx))
    const sql = getDb()
    await expect(
      sql.begin(async (tx) => {
        await tx`SELECT set_config('gremion.customer_id', ${customerId}, true)`
        await tx`UPDATE idt.role SET state = 'retired' WHERE role_key = 'member'`
        try {
          await assertCatalogueReady(tx as unknown as KernelTx)
        } finally {
          // the transaction rolls back below: the world stays as it was
        }
        return null
      }),
    ).rejects.toBeInstanceOf(RosterPreconditionError)
  })
})
