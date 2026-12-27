// The administrator of one committee ("Darf dieses Gremium verwalten") reads no internal part
// without being on the committee's roster: not with a grant for this committee, not with one for
// its whole body. Against the roster kept in the kernel, which is the only one that gives the role.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '$lib/server/db'
import type { PgTransaction } from '$lib/server/db/tx'
import { setRosterWriter } from '$lib/server/roster/cutover-lock'
import { kernelWrite } from '$lib/server/roster/system-writer'
import { startRightsWorld, type Person, type RightsWorld, type Unit } from '$lib/server/members-admin/testing/world'
import { GET } from '../+server'

const MARKER = 'QUITTENBROT'
let w: RightsWorld
let unit: Unit
let protocolId: string

async function answer(p: Person): Promise<{ status: number; body: Record<string, unknown> }> {
  const event = { locals: { user: { id: p.sub, roles: ['member'] } }, params: { id: protocolId } } as never
  try {
    const response = await w.as(p.sub, () => GET(event))
    return { status: response.status, body: await response.json() }
  } catch (e) {
    const status = (e as { status?: number }).status
    if (!status) throw e
    return { status, body: {} }
  }
}

async function bodyWideAdmin(p: Person): Promise<void> {
  await kernelWrite(async (tx) => {
    await tx`
      INSERT INTO idt.authz_grant (grant_id, customer_id, body_id, subject_person_id, grant_kind, role_key, valid_from, granter_kind, source, state, created_by_kind, updated_by_kind)
      VALUES (uuidv7(), idt.current_customer_id(), ${unit.bodyId}, ${p.personId}, 'role', 'body_admin', now(), 'system', 'migration', 'active', 'system', 'system')`
  })
}

/** With the roster in the kernel the database takes a new or a deleted unit from the structure writer only (migration 0068). */
async function asStructure(write: (tx: PgTransaction) => Promise<unknown>): Promise<void> {
  await getDb().begin(async (tx) => {
    await setRosterWriter(tx, 'structure')
    await write(tx)
  })
}

beforeEach(async () => {
  w = await startRightsWorld()
  unit = await w.unit()
  await asStructure((tx) => tx`INSERT INTO org_units (id, name, kind, visibility) VALUES (${unit.appUnitId}, 'U', 'committee', 'all_members')`)
  const sql = getDb()
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO protocols (committee_id, meeting_date, title, status, body_html, created_by)
    VALUES (${unit.appUnitId}, '2026-06-21', 'Sitzung', 'published', '<p>Öffentlich</p>', 'author') RETURNING id`
  protocolId = row.id
  await sql`INSERT INTO protocol_internal (protocol_id, internal_text) VALUES (${protocolId}, ${MARKER})`
}, 120_000)

afterEach(async () => {
  // close() takes the kernel flag away again: it runs also after a set-up that broke off
  try {
    await getDb()`DELETE FROM protocols WHERE committee_id = ${unit.appUnitId}`
    await asStructure((tx) => tx`DELETE FROM org_units WHERE id = ${unit.appUnitId}`)
  } finally {
    await w?.close()
  }
})

describe('the role body_admin alone opens no internal part', () => {
  // without this the two below would also pass in a world where nobody is on a roster
  it('a person on the kernel roster of the committee is handed it', async () => {
    const onRoster = await w.person()
    await w.member(onRoster, unit)
    expect((await answer(onRoster)).body.internalPart).toBe(MARKER)
  })

  it.each([
    ['a grant for this committee', (p: Person) => w.bodyAdmin(p, unit)],
    ['a grant for its whole body', bodyWideAdmin],
  ])('with %s and no roster entry: open committee 200 without the field, closed committee 404', async (_name, grant) => {
    const holder = await w.person()
    await grant(holder)

    const open = await answer(holder)
    expect(open.status).toBe(200)
    expect('internalPart' in open.body).toBe(false)

    await getDb()`UPDATE org_units SET visibility = 'committee_only' WHERE id = ${unit.appUnitId}`
    expect((await answer(holder)).status).toBe(404)
  })
})
