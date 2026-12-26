// The rows of poll_action against a real database: claims between runs that overlap, a claim that has run
// out, and what closing, waking and removing a row do.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { getDb } from '$lib/server/db'
import type { PollActionPlan } from './rule'
import { claim, close, decide, insert, recordOutcome, remove, renew, renewToWrite, stateOf, wake } from './store'

const PLAN: PollActionPlan = {
  kind: 'meeting',
  title: 'Haushaltsrunde',
  place: 'Raum 1',
  minutes: 90,
  starts: { '1': '2027-01-12T17:00:00Z', '2': '2027-01-13T17:00:00Z' },
}
const UNIT = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'

/** A poll whose end lies `endsInSeconds` from now. */
async function poll(endsInSeconds = -60) {
  const name = { roomId: `!room-${randomUUID()}:matrix.test`, eventId: `$poll-${randomUUID()}` }
  const id = await insert({ ...name, unitId: UNIT, createdBy: 'creator-a', plan: PLAN, endsAt: new Date(Date.now() + endsInSeconds * 1000) })
  return { id, ...name }
}

interface Row {
  created_by: string | null
  plan: unknown
  kind: string
  due_in: number | null
  claim: string | null
  give_up_in: number | null
  decision: string | null
  outcome: string | null
  target_id: string | null
  target_day: string | null
}

/** The row as stored; the two times as seconds from the database's now. */
async function row(id: string): Promise<Row | undefined> {
  const [found] = await getDb()<Row[]>`
    SELECT created_by, plan, kind, claim, decision, outcome, target_id, target_day::text AS target_day,
           extract(epoch FROM run_at - now())::float AS due_in,
           extract(epoch FROM give_up_at - now())::float AS give_up_in
    FROM poll_action WHERE id = ${id}`
  return found
}

/** What time does to a claim nobody renews. */
const lapse = (id: string) => getDb()`UPDATE poll_action SET run_at = now() - interval '1 second' WHERE id = ${id}`

const meetingOutcome = { outcome: 'entered', targetId: 'event-1', targetDay: '2027-01-12' }

beforeEach(async () => {
  await getDb()`TRUNCATE poll_action`
})

afterAll(async () => {
  await getDb()`TRUNCATE poll_action`
})

describe('insert', () => {
  it('stores the choice and is due 30 seconds after the end of the poll', async () => {
    const endsAt = new Date('2027-01-05T12:00:00.000Z')
    const id = await insert({ roomId: '!a:matrix.test', eventId: '$a', unitId: UNIT, createdBy: 'creator-a', plan: PLAN, endsAt })

    const [at] = await getDb()<{ run_at: Date }[]>`SELECT run_at FROM poll_action WHERE id = ${id}`
    expect(at!.run_at.toISOString()).toBe('2027-01-05T12:00:30.000Z')
    expect(await row(id)).toMatchObject({ created_by: 'creator-a', kind: 'meeting', plan: PLAN, claim: null, give_up_in: null })
  })

  it('holds one row per poll', async () => {
    const { roomId, eventId } = await poll()
    await expect(insert({ roomId, eventId, unitId: UNIT, createdBy: 'creator-b', plan: PLAN, endsAt: new Date() })).rejects.toMatchObject({ code: '23505', table_name: 'poll_action' })
  })

  it('is undone with the transaction it was part of', async () => {
    const name = { roomId: '!b:matrix.test', eventId: '$b' }
    await expect(
      getDb().begin(async (tx) => {
        await insert({ ...name, unitId: UNIT, createdBy: 'creator-a', plan: PLAN, endsAt: new Date() }, tx)
        throw new Error('the audit entry failed')
      }),
    ).rejects.toThrow('the audit entry failed')
    expect(await getDb()`SELECT 1 FROM poll_action`).toHaveLength(0)
  })
})

describe('claim', () => {
  it('leaves a row whose poll has not ended', async () => {
    await poll(3600)
    expect(await claim()).toBeNull()
  })

  it('takes a due row for ten minutes and starts its 24 hours', async () => {
    const { id, roomId, eventId } = await poll()

    const taken = await claim()

    expect(taken).toMatchObject({
      id, roomId, eventId, unitId: UNIT, createdBy: 'creator-a', plan: PLAN,
      decision: null, outcome: null, targetId: null, targetDay: null, overdue: false,
    })
    const after = (await row(id))!
    expect(after.claim).toBe(taken!.claim)
    expect(after.due_in).toBeGreaterThan(590)
    expect(after.due_in).toBeLessThanOrEqual(600)
    expect(after.give_up_in).toBeGreaterThan(86_390)
    expect(after.give_up_in).toBeLessThanOrEqual(86_400)
    expect(await claim()).toBeNull()
  })

  it('skips a row another run holds locked instead of waiting for it', async () => {
    const { id } = await poll()
    await getDb().begin(async (tx) => {
      await tx`SELECT 1 FROM poll_action WHERE id = ${id} FOR UPDATE`
      expect(await claim()).toBeNull()
    })
  })

  it('two claims at once never take the same row', async () => {
    const one = await poll()
    const both = await Promise.all([claim(), claim()])
    expect(both.filter((taken) => taken !== null).map((taken) => taken.id)).toEqual([one.id])

    await getDb()`TRUNCATE poll_action`
    const ids = [(await poll()).id, (await poll()).id]
    const two = await Promise.all([claim(), claim()])
    const byName = (a: string, b: string) => a.localeCompare(b)
    expect(two.map((taken) => taken!.id).toSorted(byName)).toEqual(ids.toSorted(byName))
  })

  it('says when the 24 hours of a row have passed', async () => {
    const { id } = await poll()
    await claim()
    await getDb()`UPDATE poll_action SET give_up_at = now() - interval '1 second', run_at = now() WHERE id = ${id}`

    expect(await claim()).toMatchObject({ id, overdue: true })
  })
})

describe('a claim that has run out', () => {
  it('is taken over, and the late run can write nothing', async () => {
    const { id } = await poll()
    const late = (await claim())!
    await lapse(id)
    const next = (await claim())!
    expect(next.claim).not.toBe(late.claim)

    expect(await renew(id, late.claim)).toBe(false)
    expect(await decide(id, late.claim, '1')).toBeNull()
    expect(await recordOutcome(id, late.claim, meetingOutcome)).toBe(false)
    expect(await close(id, late.claim)).toBe(false)
    expect(await row(id)).toMatchObject({ claim: next.claim, decision: null, outcome: null, created_by: 'creator-a' })

    expect(await decide(id, next.claim, '2')).toBe('2')
  })

  it('gives the message an hour once what happened is kept, and never takes time away', async () => {
    const { id } = await poll()
    const taken = (await claim())!
    await getDb()`UPDATE poll_action SET give_up_at = now() - interval '1 second' WHERE id = ${id}`

    expect(await recordOutcome(id, taken.claim, meetingOutcome)).toBe(true)

    expect((await row(id))!.give_up_in).toBeGreaterThan(3590)
    expect((await row(id))!.give_up_in).toBeLessThanOrEqual(3600)

    const early = await poll()
    const second = (await claim())!
    expect(second.id).toBe(early.id)
    await recordOutcome(early.id, second.claim, meetingOutcome)
    expect((await row(early.id))!.give_up_in).toBeGreaterThan(23 * 3600)
  })

  it('keeps the 24 hours that started at the first attempt', async () => {
    const { id } = await poll()
    await claim()
    await getDb()`UPDATE poll_action SET give_up_at = now() + interval '1 hour', run_at = now() WHERE id = ${id}`

    await claim()

    expect((await row(id))!.give_up_in).toBeLessThanOrEqual(3600)
  })
})

describe('the writes of the run that holds the claim', () => {
  it('renew moves the next look ahead, by ten minutes or by what is asked', async () => {
    const { id } = await poll()
    const taken = (await claim())!
    await getDb()`UPDATE poll_action SET run_at = now() + interval '1 second' WHERE id = ${id}`

    expect(await renew(id, taken.claim)).toBe(true)
    expect((await row(id))!.due_in).toBeGreaterThan(590)
    expect(await renew(id, taken.claim, 5)).toBe(true)
    expect((await row(id))!.due_in).toBeGreaterThan(290)
    expect((await row(id))!.due_in).toBeLessThanOrEqual(300)
  })

  it('the renewal before a write says who the creator is now, and nothing to a run without the claim', async () => {
    const { id } = await poll()
    const taken = (await claim())!
    await getDb()`UPDATE poll_action SET run_at = now() + interval '1 second' WHERE id = ${id}`

    expect(await renewToWrite(id, taken.claim)).toEqual({ createdBy: 'creator-a' })
    expect((await row(id))!.due_in).toBeGreaterThan(590)
    // what an erasure does between the claim and the write
    await getDb()`UPDATE poll_action SET created_by = NULL WHERE id = ${id}`
    expect(await renewToWrite(id, taken.claim)).toEqual({ createdBy: null })
    expect(await renewToWrite(id, randomUUID())).toBeNull()
    // once it is kept what happened, nothing more is written
    expect(await recordOutcome(id, taken.claim, meetingOutcome)).toBe(true)
    expect(await renewToWrite(id, taken.claim)).toBeNull()
  })

  it('the first decision stays, whatever a repeat brings', async () => {
    const { id } = await poll()
    const taken = (await claim())!

    expect(await decide(id, taken.claim, '2')).toBe('2')
    expect(await decide(id, taken.claim, '1')).toBe('2')
    await lapse(id)
    const again = (await claim())!
    expect(again.decision).toBe('2')
    expect(await decide(id, again.claim, '1')).toBe('2')
  })

  it('the outcome is stored once and leaves the row open for the message', async () => {
    const { id } = await poll()
    const taken = (await claim())!

    expect(await recordOutcome(id, taken.claim, meetingOutcome)).toBe(true)
    expect(await recordOutcome(id, taken.claim, { outcome: 'other' })).toBe(false)

    expect(await row(id)).toMatchObject({
      outcome: 'entered', target_id: 'event-1', target_day: '2027-01-12',
      created_by: 'creator-a', plan: PLAN, claim: taken.claim,
    })
    await lapse(id)
    expect(await claim()).toMatchObject({ outcome: 'entered', targetId: 'event-1', targetDay: '2027-01-12' })
  })

  it('an outcome is undone with the transaction it was part of', async () => {
    const { id } = await poll()
    const taken = (await claim())!

    await expect(
      getDb().begin(async (tx) => {
        expect(await recordOutcome(id, taken.claim, meetingOutcome, tx)).toBe(true)
        throw new Error('the audit entry failed')
      }),
    ).rejects.toThrow('the audit entry failed')

    expect((await row(id))!.outcome).toBeNull()
  })

  it('close empties the creator and the choice and the row never runs again', async () => {
    const { id } = await poll()
    const taken = (await claim())!
    await recordOutcome(id, taken.claim, meetingOutcome)

    expect(await close(id, taken.claim)).toBe(true)

    expect(await row(id)).toMatchObject({
      created_by: null, plan: null, claim: null, due_in: null,
      kind: 'meeting', outcome: 'entered', target_id: 'event-1', target_day: '2027-01-12',
    })
    expect(await claim()).toBeNull()
    expect(await renew(id, taken.claim)).toBe(false)
  })
})

describe('wake', () => {
  it('makes a row nobody has claimed due now, and only that poll', async () => {
    const early = await poll(3600)
    const other = await poll(3600)

    await wake(early.roomId, early.eventId)

    expect(await claim()).toMatchObject({ id: early.id })
    expect((await row(other.id))!.due_in).toBeGreaterThan(3500)
  })

  it('leaves a row that has been claimed, and a closed one', async () => {
    const { id, roomId, eventId } = await poll()
    const taken = (await claim())!

    await wake(roomId, eventId)
    expect((await row(id))!.due_in).toBeGreaterThan(590)

    await close(id, taken.claim)
    await wake(roomId, eventId)
    expect((await row(id))!.due_in).toBeNull()
  })
})

describe('stateOf', () => {
  it('gives the card the title while the row is open, and what happened once it is closed', async () => {
    const { id, roomId, eventId } = await poll()
    expect(await stateOf(roomId, eventId)).toStrictEqual({ kind: 'meeting', title: 'Haushaltsrunde', outcome: null, decision: null, targetDay: null })

    const taken = (await claim())!
    await decide(id, taken.claim, '1')
    await recordOutcome(id, taken.claim, meetingOutcome)
    await close(id, taken.claim)

    expect(await stateOf(roomId, eventId)).toStrictEqual({ kind: 'meeting', title: null, outcome: 'entered', decision: '1', targetDay: '2027-01-12' })
  })

  it('finds nothing for a poll without a row', async () => {
    const { roomId } = await poll()

    expect(await stateOf(roomId, '$another:matrix.test')).toBeNull()
  })
})

describe('remove', () => {
  it('takes the row of one poll away, and a run that held it writes nothing', async () => {
    const gone = await poll()
    const kept = await poll(3600)
    const taken = (await claim())!

    await remove(gone.roomId, gone.eventId)

    expect(await row(gone.id)).toBeUndefined()
    expect(await row(kept.id)).toBeDefined()
    expect(await renew(gone.id, taken.claim)).toBe(false)
  })
})
