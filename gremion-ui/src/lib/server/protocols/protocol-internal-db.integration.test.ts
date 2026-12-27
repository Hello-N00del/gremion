// The internal part of the minutes against a real database: what is stored and digested, that it
// lives and ends with the minutes, and that a save cannot slip past a submit that is under way.
import { createHash } from 'node:crypto'
import { describe, it, expect, beforeEach } from 'vitest'
import { getDb } from '$lib/server/db'
import { createOrgUnit } from '../governance/org-units-db'
import { actor } from '../audit-test-actor'
import { createProtocol, deleteProtocol, withdrawSubmission } from './protocol-db'
import { internalPartDigest, readInternalPart, writeInternalPart } from './protocol-internal-db'

const MISSING_ID = '00000000-0000-4000-8000-000000000000'
const TEXT = 'Personalie: Übernahme beschlossen.\n\n<nur intern>'

async function seed() {
  const unit = await createOrgUnit({
    name: 'Rat', description: null, parentId: null, kind: 'council',
    visibility: 'all_members', wantsMatrixRoom: false, wantsNextcloudFolder: false,
  })
  return createProtocol({ committeeId: unit.id, meetingDate: '2026-06-21', title: 'Sitzung', createdBy: 'author-1' })
}

const setStatus = (id: string, status: string) => getDb()`UPDATE protocols SET status = ${status} WHERE id = ${id}`

async function rows(): Promise<number> {
  const [row] = await getDb()<{ n: number }[]>`SELECT count(*)::int AS n FROM protocol_internal`
  return row.n
}

/** Poll until the save is blocked behind the open transaction. */
async function waitUntilBlocked(statement: string): Promise<void> {
  const sql = getDb()
  for (let i = 0; i < 100; i++) {
    const [row] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND query ILIKE ${'%' + statement + '%'}`
    if (row.n > 0) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`no "${statement}" statement became blocked within 5s`)
}

describe('the internal part of the minutes (real Postgres)', { timeout: 30_000 }, () => {
  beforeEach(async () => {
    const sql = getDb()
    await sql`DELETE FROM protocols`
    await sql`DELETE FROM org_unit_members`
    await sql`TRUNCATE org_units RESTART IDENTITY CASCADE`
  })

  it('is stored as typed, and its digest is the sha256 of the text', async () => {
    const protocol = await seed()
    expect(await readInternalPart(protocol.id)).toBeNull()
    expect(await internalPartDigest(protocol.id)).toBeNull()

    expect(await writeInternalPart(protocol.id, TEXT)).toEqual({ refused: null, internalPart: TEXT })
    expect(await readInternalPart(protocol.id)).toBe(TEXT)
    expect(await internalPartDigest(protocol.id)).toBe(createHash('sha256').update(TEXT, 'utf8').digest('hex'))

    await writeInternalPart(protocol.id, 'zweiter Stand')
    expect(await readInternalPart(protocol.id)).toBe('zweiter Stand')
    expect(await rows()).toBe(1)
  })

  it('takes an empty save as a success, with and without a row', async () => {
    const protocol = await seed()
    for (let i = 0; i < 2; i++) expect(await writeInternalPart(protocol.id, '')).toEqual({ refused: null, internalPart: null })
    await writeInternalPart(protocol.id, TEXT)
    expect(await writeInternalPart(protocol.id, ' \n ')).toEqual({ refused: null, internalPart: null })
    expect(await rows()).toBe(0)
  })

  it.each(['submitted', 'published'])('is not changed once the minutes are %s', async (status) => {
    const protocol = await seed()
    await writeInternalPart(protocol.id, TEXT)
    await setStatus(protocol.id, status)
    expect(await writeInternalPart(protocol.id, 'anders')).toEqual({ refused: 'notDraft' })
    expect(await writeInternalPart(protocol.id, '')).toEqual({ refused: 'notDraft' })
    expect(await readInternalPart(protocol.id)).toBe(TEXT)
  })

  it('says so for minutes that do not exist', async () => {
    expect(await writeInternalPart(MISSING_ID, TEXT)).toEqual({ refused: 'missing' })
    expect(await rows()).toBe(0)
  })

  it('stays when the submission is withdrawn', async () => {
    const protocol = await seed()
    await writeInternalPart(protocol.id, TEXT)
    await setStatus(protocol.id, 'submitted')
    expect(await withdrawSubmission(protocol.id, actor('admin-user-1'))).not.toBeNull()
    expect(await readInternalPart(protocol.id)).toBe(TEXT)
  })

  it('is deleted with the minutes', async () => {
    const protocol = await seed()
    await writeInternalPart(protocol.id, TEXT)
    expect(await rows()).toBe(1)
    await deleteProtocol(protocol.id, { draftOnly: true })
    expect(await rows()).toBe(0)
  })

  it('a save that meets a submit under way waits for it and then changes nothing', async () => {
    const protocol = await seed()
    await writeInternalPart(protocol.id, TEXT)

    let commit!: () => void
    const gate = new Promise<void>((r) => { commit = r })
    let locked!: () => void
    const isLocked = new Promise<void>((r) => { locked = r })
    const submit = getDb().begin(async (tx) => {
      await tx`UPDATE protocols SET status = 'submitted' WHERE id = ${protocol.id}`
      locked()
      await gate
    })
    await isLocked

    let save: ReturnType<typeof writeInternalPart>
    try {
      save = writeInternalPart(protocol.id, 'zu spät')
      await waitUntilBlocked('FOR SHARE')
    } finally {
      commit()
      await submit
    }
    expect(await save).toEqual({ refused: 'notDraft' })
    expect(await readInternalPart(protocol.id)).toBe(TEXT)
  })
})
