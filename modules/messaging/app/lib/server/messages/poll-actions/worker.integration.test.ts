// One row carried out against a real database: the claim, the transaction that keeps outcome and audit entry
// together, the actor the audit log accepts, and the closing. Chat, calendar, committee and sign-in are fakes;
// worker.test.ts holds the rules of the job.
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDb } from '$lib/server/db'
import { insert } from './store'
import { runPollActions } from './worker'

const h = vi.hoisted(() => ({ roomId: '', sent: [] as unknown[] }))

vi.mock('$lib/server/governance/provisioning/ledger', () => ({ getResource: async () => ({ external_id: h.roomId }) }))
vi.mock('$lib/server/governance/org-units-db', () => ({ isMemberOf: async () => true }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: () => ({ getUser: async () => ({ enabled: true }) }) }))
vi.mock('$lib/server/module-gate', () => ({ moduleStateForCurrentTenant: async () => ({ served: true }) }))
vi.mock('$lib/server/calendar/backend', () => ({
  getCalendarBackend: () => ({
    findEventByExternalId: async () => null,
    listEventTypes: async () => [],
    createEvent: async () => ({ id: 'event-1' }),
  }),
}))
vi.mock('../matrix-client', () => ({
  getMatrixClient: () => ({
    getEventAsAdmin: async () => ({ type: 'org.matrix.msc3381.poll.start', deleted: false, sender: '@a:matrix.test' }),
    getPollAsAdmin: async () => ({
      poll: { question: 'Wann?', answers: [{ id: '1', text: '1' }], maxSelections: 1, hidden: false },
      sender: '@a:matrix.test',
      endedAt: Date.now() - 1000,
      votes: ['@a:matrix.test', '@b:matrix.test'].map((sender) => ({ eventId: `$vote-${sender}`, sender, ts: 1, answers: ['1'] })),
    }),
    sendMessageAsAdmin: async (_roomId: string, content: unknown) => {
      h.sent.push(content)
      return '$message'
    },
  }),
}))

const UNIT = '0192f3e0-1a2b-7c3d-8e4f-0123456789a1'

beforeEach(async () => {
  await getDb()`TRUNCATE poll_action`
  h.sent = []
})

describe('one row of a date poll', () => {
  it('ends entered, with one audit entry of the poll service, and is closed', async () => {
    h.roomId = `!room-${randomUUID()}:matrix.test`
    const id = await insert({
      roomId: h.roomId,
      eventId: '$poll',
      unitId: UNIT,
      createdBy: 'creator-a',
      plan: { kind: 'meeting', title: 'Haushaltsrunde', place: '', minutes: 60, starts: { '1': '2099-01-12T17:00:00Z' } },
      endsAt: new Date(Date.now() - 60_000),
    })

    await runPollActions()

    const [row] = await getDb()`
      SELECT outcome, decision, target_id, target_day::text AS target_day, run_at, claim, created_by, plan
      FROM poll_action WHERE id = ${id}`
    expect(row).toEqual({
      outcome: 'entered', decision: '1', target_id: 'event-1', target_day: '2099-01-12',
      run_at: null, claim: null, created_by: null, plan: null,
    })
    // the trail is never emptied: only the entries of this room
    const trail = await getDb()`SELECT user_id, field, new_value FROM audit_log WHERE new_value LIKE ${`%${h.roomId}%`}`
    expect(trail).toEqual([
      { user_id: 'poll-service', field: 'messages.poll.action', new_value: `${UNIT}:${h.roomId}:$poll:meeting:entered:event-1` },
    ])
    expect(h.sent).toHaveLength(1)
  })
})
