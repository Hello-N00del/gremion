// The job that carries out the polls with an action, with a fake clock. The store is a fake with the rules of
// store.ts (store.integration.test.ts holds those against a database); calendar, chat and the rest are fakes
// that remember what they were asked to do.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PollData } from '../polls/poll-events'
import type { PollActionPlan } from './rule'

interface Stored {
  id: string
  roomId: string
  eventId: string
  unitId: string
  createdBy: string | null
  plan: PollActionPlan | null
  claim: string | null
  runAt: number | null
  giveUpAt: number | null
  decision: string | null
  outcome: string | null
  targetId: string | null
  targetDay: string | null
}

interface CreatedEvent {
  id: string
  title: string
  externalId: string | null
  [field: string]: unknown
}

const h = vi.hoisted(() => ({
  rows: [] as Stored[],
  claims: 0,
  audit: [] as { userId: string; field: string; oldValue: string | null; newValue: string }[],
  events: [] as CreatedEvent[],
  messages: [] as { roomId: string; content: Record<string, unknown>; txnId: string }[],
  /** Every call that left the job, in order. */
  calls: [] as string[],
  /** The process has died: nothing answers any more. */
  dead: false,
  /** Run once, after the named call has done its work. */
  after: new Map<string, () => void>(),
  /** Run instead of the named call. */
  instead: new Map<string, () => unknown>(),
  member: true,
  account: { enabled: true } as { enabled: boolean } | 'missing',
  module: { served: true } as { served: boolean; reason?: string },
  roomOf: new Map<string, string | null>(),
  types: [] as { id: string; name: string }[],
  start: null as { type: string; deleted: boolean; sender: string } | null,
  poll: null as PollData | null,
}))

/** One call to the outside: recorded, and failing or replaced where a test says so. */
async function through<T>(name: string, work: () => T): Promise<Awaited<T>> {
  if (h.dead) throw new Error('the process is gone')
  h.calls.push(name)
  const other = h.instead.get(name)
  const result = await (other ? (other() as T) : work())
  const then = h.after.get(name)
  if (then) {
    h.after.delete(name)
    then()
  }
  return result
}

const held = (id: string, claim: string) => h.rows.find((row) => row.id === id && row.claim === claim)
const inMinutes = (minutes: number) => Date.now() + minutes * 60_000

vi.mock('./store', () => ({
  claim: () =>
    through('claim', () => {
      const due = h.rows.filter((row) => row.runAt !== null && row.runAt <= Date.now()).toSorted((a, b) => a.runAt! - b.runAt!)[0]
      if (!due) return null
      due.claim = `claim-${++h.claims}`
      due.runAt = inMinutes(10)
      due.giveUpAt ??= inMinutes(24 * 60)
      return structuredClone({ ...due, overdue: due.giveUpAt <= Date.now() })
    }),
  renew: (id: string, claim: string, minutes = 10) =>
    through('renew', () => {
      const row = held(id, claim)
      if (row) row.runAt = inMinutes(minutes)
      return Boolean(row)
    }),
  renewToWrite: (id: string, claim: string) =>
    through('renewToWrite', () => {
      const row = held(id, claim)
      if (!row || row.outcome !== null) return null
      row.runAt = inMinutes(10)
      return { createdBy: row.createdBy }
    }),
  decide: (id: string, claim: string, answerId: string) =>
    through('decide', () => {
      const row = held(id, claim)
      if (!row) return null
      row.decision ??= answerId
      return row.decision
    }),
  recordOutcome: (id: string, claim: string, result: { outcome: string; targetId?: string; targetDay?: string }) =>
    through('recordOutcome', () => {
      const row = held(id, claim)
      if (!row || row.outcome !== null) return false
      row.outcome = result.outcome
      row.giveUpAt = Math.max(row.giveUpAt ?? 0, inMinutes(60))
      row.targetId = result.targetId ?? null
      row.targetDay = result.targetDay ?? null
      return true
    }),
  close: (id: string, claim: string) =>
    through('close', () => {
      const row = held(id, claim)
      if (row) Object.assign(row, { runAt: null, claim: null, createdBy: null, plan: null })
      return Boolean(row)
    }),
}))

// A transaction that fails leaves the rows and the trail as they were.
vi.mock('$lib/server/db', () => ({
  getDb: () => ({
    begin: async (work: (tx: string) => Promise<unknown>) => {
      const rows = structuredClone(h.rows)
      const trail = h.audit.length
      try {
        return await work('tx')
      } catch (err) {
        h.rows = rows
        h.audit.length = trail
        throw err
      }
    },
  }),
}))
vi.mock('$lib/server/audit-db', () => ({
  writeAuditEntry: (entry: (typeof h.audit)[number], tx: unknown) =>
    through('audit', () => {
      if (tx !== 'tx') throw new Error('the audit entry is outside the transaction')
      h.audit.push(entry)
    }),
}))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({
  getResource: (unitId: string, subsystem: string) =>
    through('room', () => (subsystem === 'matrix' ? { external_id: h.roomOf.get(unitId) ?? null } : null)),
}))
vi.mock('$lib/server/governance/org-units-db', () => ({ isMemberOf: () => through('member', () => h.member) }))
vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({
    getUser: (id: string) =>
      through('account', () => {
        if (h.account === 'missing') throw new Error('User not found')
        return { id, ...h.account }
      }),
  }),
}))
vi.mock('$lib/server/module-gate', () => ({
  moduleStateForCurrentTenant: (id: string) => through('module', () => (id === 'calendar' ? h.module : { served: false, reason: 'no-manifest' })),
}))
vi.mock('$lib/server/calendar/backend', () => ({
  getCalendarBackend: () => ({
    findEventByExternalId: (source: string, externalId: string) =>
      through('find', () => h.events.find((event) => event.source === source && event.externalId === externalId) ?? null),
    listEventTypes: () => through('type', () => h.types),
    createEvent: (input: Record<string, unknown>) =>
      through('create', () => {
        const event = { ...input, id: `event-${h.events.length + 1}` } as CreatedEvent
        h.events.push(event)
        return event
      }),
  }),
}))
vi.mock('../admin/archive-power-levels', () => ({ withBotAdminRetry: (_room: string, work: () => unknown) => work() }))
vi.mock('../matrix-client', () => ({
  getMatrixClient: () => ({
    getEventAsAdmin: () => through('readStart', () => h.start),
    getPollAsAdmin: () => through('readPoll', () => structuredClone(h.poll)),
    // one message per send id, as send-once.ts has it
    sendMessageAsAdmin: (roomId: string, content: Record<string, unknown>, txnId: string) =>
      through('send', () => {
        if (!h.messages.some((message) => message.txnId === txnId)) h.messages.push({ roomId, content, txnId })
        return '$message'
      }),
  }),
}))

import { runPollActions } from './worker'

const NOW = Date.parse('2027-01-05T12:00:00Z')
const PLAN: Extract<PollActionPlan, { kind: 'meeting' }> = {
  kind: 'meeting',
  title: 'Haushaltsrunde',
  place: 'Raum 1',
  minutes: 90,
  starts: { '1': '2027-01-12T17:00:00Z', '2': '2027-01-13T17:00:00Z' },
}
const WHEN = 'Di., 12.01.2027, 18:00 bis 19:30 Uhr'
const NOTE = 'Meinungsbild, kein Beschluss.'
const OFF = 'Der Kalender ist ausgeschaltet. Bitte nach dem Einschalten nachsehen und den Termin von Hand eintragen, falls er fehlt.'
const ENTERED = `Umfrage beendet: Der Termin 'Haushaltsrunde' steht am ${WHEN} im Kalender. ${NOTE}`
const MINUTE = 60_000

function row(n = 1, more: Partial<Stored> = {}): Stored {
  const added: Stored = {
    id: `row-${n}`,
    roomId: `!room-${n}:matrix.test`,
    eventId: `$poll-${n}`,
    unitId: `unit-${n}`,
    createdBy: 'creator-a',
    plan: structuredClone(PLAN),
    claim: null,
    runAt: NOW - 1000,
    giveUpAt: null,
    decision: null,
    outcome: null,
    targetId: null,
    targetDay: null,
    ...more,
  }
  h.rows.push(added)
  h.roomOf.set(added.unitId, added.roomId)
  return added
}

/** An ended poll: the people in `choices` with the answers each of them chose. */
function ended(...choices: string[][]): PollData {
  return {
    poll: {
      question: 'Wann?',
      answers: Object.keys(PLAN.starts).map((id) => ({ id, text: id })),
      maxSelections: 2,
      hidden: true,
      endsAt: NOW - MINUTE,
    },
    sender: '@creator:matrix.test',
    endedAt: NOW - MINUTE,
    votes: choices.map((answers, i) => ({ eventId: `$vote-${i}`, sender: `@v${i}:matrix.test`, ts: NOW - 2 * MINUTE, answers })),
  }
}

const stored = (n = 1) => h.rows.find((r) => r.id === `row-${n}`)!
const bodies = () => h.messages.map((message) => message.content.body)
const outcomes = () => h.audit.map((entry) => entry.newValue.split(':').slice(-2))
const called = (name: string) => h.calls.filter((call) => call === name).length
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE)
const fail = (name: string, error = 'no answer') => h.instead.set(name, () => Promise.reject(new Error(error)))
/** The log lines of a row that was closed although the room may not have been told. */
const givingUp = () => vi.mocked(console.error).mock.calls.map(([line]) => String(line)).filter((line) => line.includes('may not have been told'))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  Object.assign(h, {
    rows: [],
    claims: 0,
    audit: [],
    events: [],
    messages: [],
    calls: [],
    dead: false,
    member: true,
    account: { enabled: true },
    module: { served: true },
    types: [{ id: 'type-holiday', name: 'Feiertag' }, { id: 'type-treffen', name: 'Treffen' }],
    start: { type: 'org.matrix.msc3381.poll.start', deleted: false, sender: '@creator:matrix.test' },
    poll: ended(['1'], ['1', '2']),
  })
  h.after.clear()
  h.instead.clear()
  h.roomOf.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('an installation without a waiting row', () => {
  it('asks the store once and touches nothing else', async () => {
    await runPollActions()

    expect(h.calls).toEqual(['claim'])
  })

  it('leaves a row that is not due', async () => {
    row(1, { runAt: NOW + MINUTE })

    await runPollActions()

    expect(h.calls).toEqual(['claim'])
  })
})

describe('an ended date poll', () => {
  it('enters the winning date for the committee, never in public, and tells the room once', async () => {
    row()

    await runPollActions()

    expect(h.events).toEqual([
      {
        id: 'event-1',
        title: 'Haushaltsrunde',
        description: 'Aus einer Chat-Umfrage übernommen, kein Beschluss.',
        location: 'Raum 1',
        startAt: new Date('2027-01-12T17:00:00Z'),
        endAt: new Date('2027-01-12T18:30:00Z'),
        allDay: false,
        isPublic: false,
        eventTypeId: 'type-treffen',
        isMultiCommittee: false,
        createdBy: 'creator-a',
        source: 'manual',
        externalId: 'poll:row-1',
        committeeIds: ['unit-1'],
        recurrence: null,
      },
    ])
    expect(h.messages).toEqual([
      { roomId: '!room-1:matrix.test', txnId: 'row-1', content: { msgtype: 'm.text', body: ENTERED, 'm.mentions': {} } },
    ])
    expect(h.audit).toEqual([
      {
        userId: 'poll-service',
        field: 'messages.poll.action',
        oldValue: null,
        newValue: 'unit-1:!room-1:matrix.test:$poll-1:meeting:entered:event-1',
      },
    ])
    expect(stored()).toMatchObject({ outcome: 'entered', targetId: 'event-1', targetDay: '2027-01-12', runAt: null, plan: null })
  })

  it('enters an event without a type where the customer has removed the one for meetings', async () => {
    row()
    h.types = [{ id: 'type-holiday', name: 'Feiertag' }]

    await runPollActions()

    expect(h.events[0]!.eventTypeId).toBeNull()
  })

  it('renews its claim directly before the write, after every check', async () => {
    row()

    await runPollActions()

    expect(h.calls.slice(h.calls.indexOf('module'), h.calls.indexOf('create') + 1)).toEqual([
      'module', 'find', 'member', 'account', 'type', 'renewToWrite', 'create',
    ])
  })

  it('looks at the room before it uses the service account', async () => {
    row()

    await runPollActions()

    expect(h.calls.indexOf('room')).toBeLessThan(h.calls.indexOf('readStart'))
  })

  it('takes the earlier of two tied dates', async () => {
    row()
    h.poll = ended(['2'], ['1'])

    await runPollActions()

    expect(h.events[0]!.startAt).toEqual(new Date('2027-01-12T17:00:00Z'))
  })

  it('names the second day of a meeting that runs past midnight', async () => {
    row(1, { plan: { ...PLAN, starts: { '1': '2027-01-12T22:30:00Z' }, minutes: 60 } })
    h.poll = ended(['1'], ['1'])

    await runPollActions()

    expect(bodies()).toEqual([
      `Umfrage beendet: Der Termin 'Haushaltsrunde' steht am Di., 12.01.2027, 23:30 bis Mi., 13.01.2027, 00:30 Uhr im Kalender. ${NOTE}`,
    ])
  })

  it('enters nothing when under two people voted', async () => {
    row()
    h.poll = ended(['1'])

    await runPollActions()

    expect(called('create')).toBe(0)
    expect(bodies()).toEqual([`Umfrage beendet: Es haben weniger als 2 Personen abgestimmt. Es wurde nichts eingetragen. ${NOTE}`])
    expect(stored().runAt).toBeNull()
  })

  it('enters nothing when the winning date has passed, and says which it was', async () => {
    row()
    vi.setSystemTime(new Date('2027-01-20T12:00:00Z'))

    await runPollActions()

    expect(h.events).toEqual([])
    expect(bodies()).toEqual([`Umfrage beendet: Der gewählte Termin (${WHEN}) liegt schon in der Vergangenheit. Es wurde nichts eingetragen. ${NOTE}`])
  })

  it('does not act while the poll reads as open, whatever the date of the row says', async () => {
    row()
    h.poll = { ...ended(['1'], ['1']), endedAt: null }

    await runPollActions()

    expect(h.calls).not.toContain('decide')
    expect(stored()).toMatchObject({ outcome: null, runAt: NOW + 5 * MINUTE })
    h.poll = ended(['1'], ['1'])
    later(5)
    await runPollActions()
    expect(h.events).toHaveLength(1)
  })

  it('ends a row without a word when its poll still reads as open a day later', async () => {
    row()
    h.poll = { ...ended(), endedAt: null }

    await runPollActions()
    later(24 * 60)
    await runPollActions()
    await runPollActions()

    expect(stored()).toMatchObject({ outcome: 'no_result', runAt: null })
    expect(h.messages).toEqual([])
  })
})

describe('the room and the poll', () => {
  it('waits while the room is no longer the committee\'s, and does not use the service account', async () => {
    row()
    h.roomOf.set('unit-1', null)

    await runPollActions()

    expect(h.calls).toEqual(['claim', 'room', 'renew', 'claim'])
    expect(stored()).toMatchObject({ outcome: null, runAt: NOW + 5 * MINUTE })
  })

  it('ends without a word when the room has not come back after 24 hours', async () => {
    row()
    h.roomOf.set('unit-1', '!another:matrix.test')

    await runPollActions()
    later(24 * 60)
    await runPollActions()

    expect(stored()).toMatchObject({ outcome: 'room_gone', runAt: null })
    expect(called('readStart')).toBe(0)
    expect(h.messages).toEqual([])
    expect(outcomes()).toEqual([['meeting', 'room_gone']])
  })

  it('ends without a word when the poll was deleted', async () => {
    row()
    h.start = { ...h.start!, deleted: true }

    await runPollActions()

    expect(stored()).toMatchObject({ outcome: 'poll_gone', runAt: null })
    expect(h.messages).toEqual([])
    expect(called('create')).toBe(0)
  })

  it('ends without a word when the event under its id is no poll', async () => {
    row()
    h.start = { type: 'm.room.message', deleted: false, sender: '@creator:matrix.test' }

    await runPollActions()

    expect(stored()).toMatchObject({ outcome: 'poll_gone', runAt: null })
    expect(called('readPoll')).toBe(0)
    expect(h.events).toEqual([])
    expect(h.messages).toEqual([])
  })

  it('tells a poll that is not found from a deleted one: it looks again, for 24 hours', async () => {
    row()
    h.start = null

    await runPollActions()

    expect(stored()).toMatchObject({ outcome: null, runAt: NOW + 5 * MINUTE })
    later(24 * 60)
    await runPollActions()
    expect(stored()).toMatchObject({ outcome: 'poll_gone', runAt: null })
    expect(h.messages).toEqual([])
  })
})

describe('the creator', () => {
  const goneText = `Umfrage beendet: Gewählt wurde ${WHEN}. Der Termin wurde nicht eingetragen. Bitte von Hand im Kalender eintragen. ${NOTE}`

  it.each([
    ['has left the committee', () => (h.member = false)],
    ['has a disabled account', () => (h.account = { enabled: false })],
    ['has no account any more', () => (h.account = 'missing')],
    ['was erased', () => (stored().createdBy = null)],
    ['is erased between the claim and the write', () => h.after.set('type', () => (stored().createdBy = null))],
  ])('who %s has nothing entered, and the room gets the date', async (_what, change) => {
    row()
    change()

    await runPollActions()

    expect(h.events).toEqual([])
    expect(bodies()).toEqual([goneText])
    expect(stored()).toMatchObject({ outcome: 'creator_gone', runAt: null })
  })

  it('is asked about again when the sign-in service does not answer', async () => {
    row()
    fail('account', 'HTTP 502')

    await runPollActions()

    expect(stored()).toMatchObject({ outcome: null, decision: '1', runAt: NOW + 5 * MINUTE })
    expect(h.messages).toEqual([])
  })

  it('a title emptied by an erasure is not sent after all', async () => {
    row(1, { outcome: 'entered', decision: '1', createdBy: null, plan: { ...PLAN, title: '', place: '' } })

    await runPollActions()

    expect(bodies()).toEqual([`Umfrage beendet: Der Termin steht am ${WHEN} im Kalender. ${NOTE}`])
    expect(called('readStart')).toBe(0)
  })
})

describe('the calendar', () => {
  it('that is switched off gets nothing, and the room is told with the result', async () => {
    row()
    h.module = { served: false, reason: 'level2-off' }

    await runPollActions()

    expect(called('find')).toBe(0)
    expect(bodies()).toEqual([`Umfrage beendet: Gewählt wurde ${WHEN}. ${OFF} ${NOTE}`])
  })

  it('whose switch cannot be read is not taken as off', async () => {
    row()
    h.module = { served: false, reason: 'unavailable' }

    await runPollActions()

    expect(stored()).toMatchObject({ outcome: null, runAt: NOW + 5 * MINUTE })
    expect(h.messages).toEqual([])
  })

  it('that lost the answer to a create is asked first the next time: one event', async () => {
    row()
    h.after.set('create', () => {
      throw new Error('timeout')
    })

    await runPollActions()
    expect(stored().outcome).toBeNull()
    later(5)
    await runPollActions()

    expect(h.events).toHaveLength(1)
    expect(stored()).toMatchObject({ outcome: 'entered', targetId: 'event-1' })
    expect(bodies()).toEqual([ENTERED])
  })

  it('that already holds the event is believed, also when the creator has left since', async () => {
    row()
    h.after.set('create', () => {
      throw new Error('timeout')
    })
    await runPollActions()
    h.member = false
    later(5)

    await runPollActions()

    expect(stored().outcome).toBe('entered')
    expect(bodies()).toEqual([ENTERED])
  })

  it('that was out until the winning date had passed gets no event in the past', async () => {
    row()
    fail('find')
    await runPollActions()
    h.instead.clear()
    vi.setSystemTime(new Date('2027-01-20T12:00:00Z'))

    await runPollActions()

    expect(h.events).toEqual([])
    expect(stored()).toMatchObject({ outcome: 'past', runAt: null })
    expect(bodies()).toEqual([`Umfrage beendet: Der gewählte Termin (${WHEN}) liegt schon in der Vergangenheit. Es wurde nichts eingetragen. ${NOTE}`])
  })

  // The create worked and its answer was lost: the message must not say that the date is not there.
  it('that is switched off before a lost create is looked up is not said to hold nothing', async () => {
    row()
    h.after.set('create', () => {
      throw new Error('timeout')
    })
    await runPollActions()
    h.module = { served: false, reason: 'level2-off' }
    later(5)

    await runPollActions()

    expect(h.events).toHaveLength(1)
    expect(bodies()).toEqual([`Umfrage beendet: Gewählt wurde ${WHEN}. ${OFF} ${NOTE}`])
  })

  it('keeps the first answer, whatever the poll reads as on a later attempt', async () => {
    row()
    fail('create')
    await runPollActions()
    h.instead.clear()
    h.poll = ended(['2'], ['2'])
    later(5)

    await runPollActions()

    expect(h.events[0]!.startAt).toEqual(new Date('2027-01-12T17:00:00Z'))
    expect(called('readPoll')).toBe(1)
  })

  it('that does not answer for 24 hours is given up, and the room is told', async () => {
    row()
    fail('find')

    await runPollActions()
    later(24 * 60)
    await runPollActions()
    expect(stored().outcome).toBe('failed')
    later(5)
    await runPollActions()

    expect(bodies()).toEqual([
      `Umfrage beendet: Gewählt wurde ${WHEN}. Der Termin konnte nicht eingetragen werden. Bitte im Kalender nachsehen und falls nötig von Hand eintragen. ${NOTE}`,
    ])
    expect(stored().runAt).toBeNull()
    expect(outcomes()).toEqual([['meeting', 'failed']])
  })

  it('is given the first attempt however late, with its 24 hours counted from there', async () => {
    row(1, { runAt: NOW - 3 * 24 * 60 * MINUTE })
    fail('find')

    await runPollActions()

    expect(stored()).toMatchObject({ outcome: null, runAt: NOW + 5 * MINUTE })
  })
})

describe('a process that dies', () => {
  it.each(['claim', 'decide', 'create', 'audit', 'send'])('after %s leaves one event, one entry and one message', async (step) => {
    row()
    h.after.set(step, () => (h.dead = true))
    await runPollActions().catch(() => {})

    h.dead = false
    later(10)
    await runPollActions()

    expect(h.events).toHaveLength(1)
    expect(outcomes()).toEqual([['entered', 'event-1']])
    expect(bodies()).toEqual([ENTERED])
    expect(stored().runAt).toBeNull()
  })

  it('keeps outcome and audit entry together', async () => {
    row()
    fail('audit', 'the database is gone')

    await runPollActions()

    expect(stored().outcome).toBeNull()
    expect(h.messages).toEqual([])
  })
})

describe('the message to the room', () => {
  it('is tried again while the chat refuses it; the event stands', async () => {
    row()
    fail('send', 'HTTP 429')
    await runPollActions()
    expect(stored()).toMatchObject({ outcome: 'entered', runAt: NOW + 5 * MINUTE })
    h.instead.clear()
    later(5)

    await runPollActions()

    expect(bodies()).toEqual([ENTERED])
    expect(called('create')).toBe(1)
    expect(stored().runAt).toBeNull()
  })

  it('is given up after 24 hours', async () => {
    row()
    fail('send', 'HTTP 500')
    await runPollActions()
    later(24 * 60)

    await runPollActions()

    expect(stored().runAt).toBeNull()
    expect(h.events).toHaveLength(1)
    expect(givingUp()).toEqual([expect.stringContaining('"id":"row-1","outcome":"entered"')])
  })

  // the day of a row counts from its first attempt, which can be long over when the outcome is kept
  it('is tried again also when what happened was kept after the day was over', async () => {
    row(1, { giveUpAt: NOW - 1 })
    fail('send', 'HTTP 500')
    await runPollActions()
    expect(stored()).toMatchObject({ outcome: 'entered', runAt: NOW + 5 * MINUTE })
    h.instead.clear()
    later(5)

    await runPollActions()

    expect(bodies()).toEqual([ENTERED])
    expect(stored().runAt).toBeNull()
  })

  it('about a row that was given up is tried for an hour and then dropped, with a line in the log', async () => {
    row()
    fail('find')
    await runPollActions()
    later(24 * 60)
    await runPollActions()
    expect(stored().outcome).toBe('failed')
    fail('send', 'HTTP 500')

    for (let minute = 5; minute <= 120; minute += 5) {
      later(5)
      await runPollActions()
    }

    expect(called('send')).toBe(12)
    expect(stored().runAt).toBeNull()
    expect(givingUp()).toEqual([expect.stringContaining('"id":"row-1","outcome":"failed"')])
  })

  it('that was never sent is named in the log when the room has gone for good', async () => {
    row(1, { giveUpAt: NOW - 1, decision: '1', outcome: 'entered' })
    h.roomOf.set('unit-1', null)

    await runPollActions()

    expect(stored().runAt).toBeNull()
    expect(givingUp()).toEqual([expect.stringContaining('"id":"row-1","outcome":"entered"')])
  })
})

describe('the tick', () => {
  it('moves on after two minutes from a chat request that never answers', async () => {
    row(1, { runAt: NOW - 2000 })
    row(2)
    let asked = 0
    h.instead.set('readStart', () => (++asked === 1 ? new Promise(() => {}) : h.start))

    const tick = runPollActions()
    await vi.advanceTimersByTimeAsync(2 * MINUTE - 1)
    expect(h.events).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await tick

    expect(h.events.map((event) => event.externalId)).toEqual(['poll:row-2'])
    expect(stored(1)).toMatchObject({ outcome: null, runAt: Date.now() + 5 * MINUTE })
  })

  it('does not let an attempt it has given up on write afterwards', async () => {
    row(1, { giveUpAt: NOW - 1, decision: '1' })
    let answer!: (start: unknown) => void
    h.instead.set('readStart', () => new Promise((resolve) => (answer = resolve)))
    const tick = runPollActions()
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    await tick
    expect(stored().outcome).toBe('failed')

    answer(h.start)
    await vi.advanceTimersByTimeAsync(0)

    expect(h.calls).toContain('renewToWrite')
    expect(h.events).toEqual([])
  })

  it('keeps no audit entry and tells the room nothing when its claim is taken over after the create', async () => {
    row()
    h.after.set('create', () => (stored().claim = 'another-run'))

    await runPollActions()

    expect(h.audit).toEqual([])
    expect(h.messages).toEqual([])
    expect(stored()).toMatchObject({ outcome: null, claim: 'another-run' })
  })

  it('writes nothing for a row whose claim another run has taken over', async () => {
    row()
    h.after.set('type', () => (stored().claim = 'another-run'))

    await runPollActions()

    expect(h.events).toEqual([])
    expect(h.messages).toEqual([])
    expect(stored()).toMatchObject({ outcome: null, claim: 'another-run' })
  })

  it('takes at most 20 rows of a customer', async () => {
    for (let n = 1; n <= 21; n++) row(n)

    await runPollActions()

    expect(h.events).toHaveLength(20)
  })

  it('leaves a task poll for a version that knows how to carry it out', async () => {
    row(1, { plan: { kind: 'task', title: 'Plakate', creates: ['1'] } })

    await runPollActions()

    expect(h.calls).toEqual(['claim', 'claim'])
    expect(stored()).toMatchObject({ outcome: null, runAt: NOW + 10 * MINUTE })
  })
})
