// Polls whose result does something, as the routes see them: creating a date poll, asking what a room allows,
// the state on the card, and waking the job when a poll is ended early. The routes, the content builders, the
// parser and the counting run for real; the chat, the rows, the ledger, the membership and the module switch
// are replaced. No database, no chat server.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePollStart, type PollData, type PollInfo } from '$lib/server/messages/polls/poll-events'

const h = vi.hoisted(() => ({
  getJoinedRooms: vi.fn(),
  getPoll: vi.fn(),
  sendPollEvent: vi.fn(),
  redactEvent: vi.fn(),
  getEvent: vi.fn(),
  unitIdsHolding: vi.fn(),
  isMemberOf: vi.fn(),
  getOrgUnit: vi.fn(),
  moduleState: vi.fn(),
  insert: vi.fn(),
  stateOf: vi.fn(),
  wake: vi.fn(),
  writeAuditEntry: vi.fn(),
  begin: vi.fn(),
}))

vi.mock('$lib/server/tenant/context', () => ({
  currentTenantId: () => 'default',
  getTenant: () => ({ id: 'default', slug: 'default' }),
}))
vi.mock('$lib/server/messages/backend', () => ({
  getMessagesBackend: () => ({
    resolveMatrixCreds: async () => ({ userId: '@creator:matrix.test', accessToken: 'token-of-the-caller' }),
    matrix: () => ({
      getJoinedRooms: h.getJoinedRooms,
      getPoll: h.getPoll,
      sendPollEvent: h.sendPollEvent,
      redactEvent: h.redactEvent,
      getEvent: h.getEvent,
    }),
  }),
}))
vi.mock('$lib/server/messages/admin/room-admin', () => ({ getRoomArchiveMarker: async () => null }))
vi.mock('$lib/server/messages/matrix-client', () => ({ getMatrixClient: vi.fn() }))
vi.mock('$lib/server/keycloak-admin', () => ({ getKeycloakAdminClientForCurrentTenant: () => ({ listUsers: async () => [] }) }))
vi.mock('$lib/server/messages/synapse-admin', () => ({ getSynapseAdmin: () => ({ isAccountActive: async () => true }) }))
vi.mock('$lib/server/erasure/erased-people', () => ({ erasedSubjects: async () => new Set() }))
vi.mock('$lib/server/db', () => ({ getDb: () => ({ begin: h.begin }) }))
vi.mock('$lib/server/audit-db', () => ({ writeAuditEntry: h.writeAuditEntry }))
vi.mock('$lib/server/governance/provisioning/ledger', () => ({ unitIdsHolding: h.unitIdsHolding }))
vi.mock('$lib/server/governance/org-units-db', () => ({ isMemberOf: h.isMemberOf, getOrgUnit: h.getOrgUnit }))
vi.mock('$lib/server/module-gate', () => ({ moduleStateForCurrentTenant: h.moduleState }))
vi.mock('$lib/server/messages/poll-actions/store', () => ({ insert: h.insert, stateOf: h.stateOf, wake: h.wake }))

const { POST: CREATE } = await import('./[roomId]/polls/+server')
const { GET: TARGETS } = await import('./[roomId]/polls/targets/+server')
const { GET: RESULT } = await import('./[roomId]/polls/[eventId]/+server')
const { PUT: VOTE } = await import('./[roomId]/polls/[eventId]/vote/+server')
const { POST: END } = await import('./[roomId]/polls/[eventId]/end/+server')

const ROOM = '!room1:matrix.test'
const EVENT = '$poll1:matrix.test'
const CHAT_ID = '@creator:matrix.test'
// the account id of the sign-in, which the rows and the membership use, is not the chat id
const CREATOR = { id: '7f1f0f7e-0000-4000-8000-000000000001', roles: ['member'], groups: [], email: 'c@example.org', name: 'c' }
const GUEST = { ...CREATOR, roles: ['guest'] }
const UNIT = '7f1f0f7e-0000-4000-8000-00000000000a'
const NOW = Date.parse('2027-01-05T12:00:00Z')
const ENDS_AT = Date.parse('2027-01-10T12:00:00Z')

const ACTION = {
  kind: 'meeting',
  title: 'Haushaltsrunde',
  place: 'Raum 1',
  minutes: 90,
  // as two different people's clocks would send them, and the later one first
  starts: ['2027-07-13T18:00:00+02:00', '2027-01-12T17:00:00Z'],
}
const TEXTS = ['Di., 12.01.2027, 18:00 bis 19:30 Uhr', 'Di., 13.07.2027, 18:00 bis 19:30 Uhr']

interface Answer {
  status: number
  body: { success?: boolean; error?: unknown; data?: Record<string, unknown> | null }
}

async function call(handler: unknown, { user = CREATOR as unknown, body = undefined as unknown, method = 'GET' } = {}): Promise<Answer> {
  const url = new URL('http://localhost/api/messages/rooms/r/polls')
  const res = await (handler as (event: never) => Promise<Response>)({
    locals: { user },
    params: { roomId: ROOM, eventId: EVENT },
    request: new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    url,
  } as never)
  return { status: res.status, body: await res.json() }
}

const create = (more: Record<string, unknown> = {}, user: unknown = CREATOR) =>
  call(CREATE, { user, method: 'POST', body: { question: 'Wann?', several: true, showVoters: true, endsAt: ENDS_AT, action: ACTION, ...more } })
const sent = () => h.sendPollEvent.mock.calls[0]![3] as Record<string, unknown>

const POLL: PollInfo = {
  question: 'Wann?',
  answers: [{ id: '1', text: TEXTS[0]! }, { id: '2', text: TEXTS[1]! }],
  maxSelections: 2,
  hidden: false,
  endsAt: ENDS_AT,
}
const pollData = (endedAt: number | null = null, poll: Partial<PollInfo> = {}): PollData => ({
  poll: { ...POLL, ...poll },
  sender: CHAT_ID,
  endedAt,
  votes: [],
})

const WAITING = { kind: 'meeting', title: 'Haushaltsrunde', outcome: null, decision: null, targetDay: null }

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.restoreAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const fn of Object.values(h)) fn.mockReset()
  h.getJoinedRooms.mockResolvedValue([ROOM])
  h.getPoll.mockResolvedValue(pollData())
  h.sendPollEvent.mockResolvedValue(EVENT)
  h.redactEvent.mockResolvedValue(undefined)
  h.getEvent.mockResolvedValue({ sender: CHAT_ID, type: 'org.matrix.msc3381.poll.start', deleted: false })
  h.unitIdsHolding.mockResolvedValue([UNIT])
  h.isMemberOf.mockResolvedValue(true)
  h.getOrgUnit.mockResolvedValue({ id: UNIT, name: 'Finanzausschuss' })
  h.moduleState.mockResolvedValue({ served: true })
  h.insert.mockResolvedValue('row-1')
  h.stateOf.mockResolvedValue(null)
  h.wake.mockResolvedValue(undefined)
  h.writeAuditEntry.mockResolvedValue(undefined)
  h.begin.mockImplementation(async (work: (tx: string) => Promise<unknown>) => work('tx'))
})

describe('POST a date poll with an action', () => {
  it('writes the answers itself, as German time and earliest first, and the row under the same ids', async () => {
    const res = await create()

    expect([res.status, res.body]).toStrictEqual([200, { success: true, data: { eventId: EVENT } }])
    expect(parsePollStart(sent(), NOW)).toStrictEqual({
      question: 'Wann?',
      answers: [{ id: '1', text: TEXTS[0] }, { id: '2', text: TEXTS[1] }],
      maxSelections: 2,
      hidden: false,
      showVoters: true,
      endsAt: ENDS_AT,
    })
    expect(h.insert.mock.calls).toStrictEqual([[
      {
        roomId: ROOM,
        eventId: EVENT,
        unitId: UNIT,
        createdBy: CREATOR.id,
        plan: {
          kind: 'meeting',
          title: 'Haushaltsrunde',
          place: 'Raum 1',
          minutes: 90,
          starts: { '1': '2027-01-12T17:00:00.000Z', '2': '2027-07-13T16:00:00.000Z' },
        },
        endsAt: new Date(ENDS_AT),
      },
      'tx',
    ]])
    expect(h.isMemberOf).toHaveBeenCalledWith(UNIT, CREATOR.id)
    expect(h.unitIdsHolding).toHaveBeenCalledWith('matrix', ROOM)
  })

  it('keeps ids, kind and outcome in the audit trail, in the transaction of the row', async () => {
    await create()

    expect(h.writeAuditEntry.mock.calls).toStrictEqual([[
      { userId: CREATOR.id, field: 'messages.poll.action', oldValue: null, newValue: `${UNIT}:${ROOM}:${EVENT}:meeting:planned` },
      'tx',
    ]])
  })

  it('writes the title as one line', async () => {
    await create({ action: { ...ACTION, title: '  Haushalts\n\n runde ' } })

    expect(h.insert.mock.calls[0]![0]).toMatchObject({ plan: { title: 'Haushalts runde' } })
  })

  it.each([
    ['a guest', () => {}, GUEST, 403, 'forbidden'],
    ['a room of no committee', () => h.unitIdsHolding.mockResolvedValue([]), CREATOR, 403, 'no_committee'],
    ['somebody who is not in the committee', () => h.isMemberOf.mockResolvedValue(false), CREATOR, 403, 'not_member'],
    ['a calendar that is switched off', () => h.moduleState.mockResolvedValue({ served: false, reason: 'level2-off' }), CREATOR, 403, 'module_off'],
    ['a calendar switch that cannot be read', () => h.moduleState.mockResolvedValue({ served: false, reason: 'unavailable' }), CREATOR, 503, 'unavailable'],
    ['a committee that cannot be read', () => h.unitIdsHolding.mockRejectedValue(new Error('down')), CREATOR, 503, 'unavailable'],
  ] as const)('sends nothing for %s', async (_what, arrange, user, status, error) => {
    arrange()

    const res = await create({}, user)

    expect([res.status, res.body.error]).toStrictEqual([status, error])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('tells somebody who is not in the room nothing about it', async () => {
    h.getJoinedRooms.mockResolvedValue([])
    h.unitIdsHolding.mockResolvedValue([])

    const res = await create()

    expect([res.status, res.body.error]).toStrictEqual([403, 'forbidden'])
    expect(h.getJoinedRooms).toHaveBeenCalledWith('token-of-the-caller')
    expect(h.unitIdsHolding).not.toHaveBeenCalled()
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it('asks nothing about the room when the rooms of the caller cannot be read', async () => {
    h.getJoinedRooms.mockRejectedValue(new Error('down'))

    const res = await create()

    expect([res.status, res.body.error]).toStrictEqual([503, 'chat_unavailable'])
    expect(h.unitIdsHolding).not.toHaveBeenCalled()
    expect(h.sendPollEvent).not.toHaveBeenCalled()
  })

  it.each([
    ['no end date', { endsAt: undefined }, 'invalid_end'],
    ['an end at the first date', { endsAt: Date.parse('2027-01-12T17:00:00Z') }, 'end_too_close'],
    ['an end after the first date', { endsAt: Date.parse('2027-02-01T12:00:00Z') }, 'end_too_close'],
    // the job looks 30 seconds after the end and once a minute: the date would be past by then
    ['an end one minute before the first date', { endsAt: Date.parse('2027-01-12T16:59:00Z') }, 'end_too_close'],
    ['an end a second short of two minutes before the first date', { endsAt: Date.parse('2027-01-12T16:58:01Z') }, 'end_too_close'],
    ['answers beside the action', { answers: ['Ja', 'Nein'] }, 'invalid_request'],
    ['neither answers nor an action', { action: undefined }, 'invalid_request'],
    ['one date', { action: { ...ACTION, starts: ['2027-01-12T17:00:00Z'] } }, 'invalid_request'],
    ['21 dates', { action: { ...ACTION, starts: Array.from({ length: 21 }, (_, i) => `2027-02-${String(i + 1).padStart(2, '0')}T17:00:00Z`) } }, 'invalid_request'],
    ['the same date twice', { action: { ...ACTION, starts: ['2027-01-12T17:00:00Z', '2027-01-12T18:00:00+01:00'] } }, 'invalid_request'],
    ['two dates that read the same', { action: { ...ACTION, starts: ['2027-01-12T17:00:00Z', '2027-01-12T17:00:30Z'] } }, 'invalid_request'],
    // the event form types a year with four digits, so such a date could not be changed by hand
    ['a start that is past the year 9999 in German time', { action: { ...ACTION, starts: ['9999-12-31T23:59:59-12:00', '2027-01-13T17:00:00Z'] } }, 'invalid_request'],
    ['a meeting that ends past the year 9999 in German time', { action: { ...ACTION, starts: ['9999-12-31T22:00:00Z', '2027-01-13T17:00:00Z'] } }, 'invalid_request'],
    ['a date without an offset', { action: { ...ACTION, starts: ['2027-01-12T17:00:00', '2027-01-13T17:00:00'] } }, 'invalid_request'],
    ['a title nobody can see', { action: { ...ACTION, title: ' \u200b ' } }, 'invalid_request'],
    ['a title of 201 characters', { action: { ...ACTION, title: 'x'.repeat(201) } }, 'invalid_request'],
    ['a length of 0', { action: { ...ACTION, minutes: 0 } }, 'invalid_request'],
    ['a length of over a day', { action: { ...ACTION, minutes: 1441 } }, 'invalid_request'],
    ['a task, which comes later', { action: { kind: 'task', title: 'Plakate', creates: ['1'] } }, 'invalid_request'],
  ])('refuses %s', async (_what, more, error) => {
    const res = await create(more)

    expect([res.status, res.body.error]).toStrictEqual([400, error])
    expect(h.sendPollEvent).not.toHaveBeenCalled()
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('takes a meeting that ends with the year 9999', async () => {
    const res = await create({ action: { ...ACTION, starts: ['9999-12-31T21:29:00Z', '2027-01-13T17:00:00Z'] } })

    expect(res.status).toBe(200)
  })

  it('takes an end that leaves two minutes before the first date', async () => {
    const res = await create({ endsAt: Date.parse('2027-01-12T16:58:00Z') })

    expect(res.status).toBe(200)
  })

  it('takes the poll back, with the creator\'s token, when the row cannot be written', async () => {
    h.insert.mockRejectedValue(new Error('no table'))

    const res = await create()

    expect([res.status, res.body.error]).toStrictEqual([503, 'poll_taken_back'])
    expect(h.redactEvent.mock.calls).toStrictEqual([['token-of-the-caller', ROOM, EVENT]])
  })

  it('takes the poll back when the audit entry cannot be written', async () => {
    h.writeAuditEntry.mockRejectedValue(new Error('no trail'))

    const res = await create()

    expect([res.status, res.body.error]).toStrictEqual([503, 'poll_taken_back'])
    expect(h.redactEvent).toHaveBeenCalledTimes(1)
  })

  it('says that the poll may stand when it cannot be taken back', async () => {
    h.insert.mockRejectedValue(new Error('no table'))
    h.redactEvent.mockRejectedValue(new Error('no chat'))

    const res = await create()

    expect([res.status, res.body.error]).toStrictEqual([503, 'action_failed'])
  })

  // a send that is repeated returns the event of the first one, which has its row already
  it('leaves a poll that already has its row', async () => {
    h.insert.mockRejectedValue(Object.assign(new Error('duplicate key'), { code: '23505', table_name: 'poll_action' }))

    const res = await create()

    expect([res.status, res.body]).toStrictEqual([200, { success: true, data: { eventId: EVENT } }])
    expect(h.redactEvent).not.toHaveBeenCalled()
  })

  // only the row of the poll may be there already: a duplicate anywhere else has undone the row
  it.each([
    ['another table', { code: '23505', table_name: 'audit_log' }],
    ['no table named', { code: '23505' }],
  ])('takes the poll back on a duplicate key of %s', async (_what, fields) => {
    h.writeAuditEntry.mockRejectedValue(Object.assign(new Error('duplicate key'), fields))

    const res = await create()

    expect([res.status, res.body.error]).toStrictEqual([503, 'poll_taken_back'])
    expect(h.redactEvent).toHaveBeenCalledTimes(1)
  })

  it('writes no row when the poll is not sent', async () => {
    h.sendPollEvent.mockRejectedValue(new Error('Matrix PUT /x → 403: no'))

    const res = await create()

    expect([res.status, res.body.error]).toStrictEqual([403, 'forbidden'])
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('leaves a poll without an action as it was: no committee, no membership, no database', async () => {
    const res = await create({ action: undefined, answers: ['Ja', 'Nein'] })

    expect(res.status).toBe(200)
    for (const fn of [h.getJoinedRooms, h.unitIdsHolding, h.isMemberOf, h.moduleState, h.begin, h.insert]) expect(fn).not.toHaveBeenCalled()
  })
})

// What a try and a repeat under the same send id come to, by what the earlier try left behind. The poll is sent
// first and its row is written afterwards, so a try can end between the two.
//
//   the earlier try left              the repeat finds        and answers
//   no poll, no row                   nothing                 sends the poll, writes the row
//   a poll, no row                    the poll                writes the row of that poll
//   a poll that cannot be read back   the poll                the try itself: 503 chat_unavailable, the poll
//                                                             stays; the repeat writes its row
//   a poll and its row                the poll                success, no second poll, row or entry,
//                                                             also when the repeat's own write fails; refused
//                                                             where a first try would be, both stay
//   a poll, the row not to be told    the poll                503 action_failed, the poll stays
//   a poll, no row and none written   the poll                taken back: 503 poll_taken_back, which promises
//                                                             no repeat; not to be taken back: action_failed
//   a poll taken back (row or not)    the deleted event, as   409 poll_deleted, writes nothing
//                                     the chat server keeps
//                                     the transaction
//   a poll taken back (row or not)    nothing: the chat       sends a new poll, writes its row
//                                     server has forgotten
describe('a poll with an action that is sent again', () => {
  const SEND_ID = '11111111-2222-4333-8444-555555555555'
  interface Sent { id: string; key: unknown; deleted: boolean }
  // The chat as the route meets it: the look-up finds a key only in an event that is not deleted, since a
  // redaction empties the content, and a transaction id that was used answers with its first event.
  let polls: Sent[]
  let transactions: Map<unknown, string>
  let rows: { eventId: string; title: string }[]
  let audits: number
  const standing = () => polls.filter((poll) => !poll.deleted).map((poll) => poll.id)

  beforeEach(() => {
    polls = []
    transactions = new Map()
    rows = []
    audits = 0
    h.sendPollEvent.mockImplementation(async (_token, _room, _type, _content, key, firstTry) => {
      const found = !firstTry && key !== undefined ? polls.find((poll) => !poll.deleted && poll.key === key) : undefined
      if (found) return found.id
      const before = key === undefined ? undefined : transactions.get(key)
      if (before) return before
      const id = `$poll${polls.length + 1}:matrix.test`
      polls.push({ id, key, deleted: false })
      if (key !== undefined) transactions.set(key, id)
      return id
    })
    h.getEvent.mockImplementation(async (_token, _room, id) => {
      const poll = polls.find((candidate) => candidate.id === id)
      return poll ? { sender: CHAT_ID, type: 'org.matrix.msc3381.poll.start', deleted: poll.deleted } : null
    })
    h.redactEvent.mockImplementation(async (_token, _room, id) => {
      polls.find((poll) => poll.id === id)!.deleted = true
    })
    h.insert.mockImplementation(async (row: { eventId: string; plan: { title: string } }) => {
      if (rows.some((kept) => kept.eventId === row.eventId)) {
        throw Object.assign(new Error('duplicate key'), { code: '23505', table_name: 'poll_action' })
      }
      rows.push({ eventId: row.eventId, title: row.plan.title })
      return 'row'
    })
    h.writeAuditEntry.mockImplementation(async () => { audits += 1 })
    h.stateOf.mockImplementation(async (_room, eventId) => (rows.some((kept) => kept.eventId === eventId) ? WAITING : null))
    // a transaction that fails leaves no row
    h.begin.mockImplementation(async (work: (tx: string) => Promise<unknown>) => {
      const kept = rows.length
      try {
        return await work('tx')
      } catch (err) {
        rows.length = kept
        throw err
      }
    })
  })

  const first = (more: Record<string, unknown> = {}) => create({ sendId: SEND_ID, firstTry: true, ...more })
  const again = (more: Record<string, unknown> = {}) => create({ sendId: SEND_ID, ...more })
  const POLL_1 = '$poll1:matrix.test'
  const success = (eventId: string) => ({ status: 200, body: { success: true, data: { eventId } } })
  const DELETED = { status: 409, body: { success: false, error: 'poll_deleted' } }

  it('leaves nothing when the poll is not sent, and the repeat makes it', async () => {
    h.sendPollEvent.mockRejectedValueOnce(new Error('down'))

    expect((await first()).body.error).toBe('chat_unavailable')
    expect([standing(), rows]).toStrictEqual([[], []])

    expect(await again()).toStrictEqual(success(POLL_1))
    expect([standing(), rows.length, audits]).toStrictEqual([[POLL_1], 1, 1])
  })

  it('writes the row on the repeat, when the answer to the send was lost', async () => {
    const send = h.sendPollEvent.getMockImplementation()!
    h.sendPollEvent.mockImplementationOnce(async (...args) => {
      await send(...args)
      throw new Error('the answer was lost')
    })

    expect((await first()).body.error).toBe('chat_unavailable')
    expect([standing(), rows]).toStrictEqual([[POLL_1], []])

    expect(await again()).toStrictEqual(success(POLL_1))
    expect([standing(), rows.length, audits]).toStrictEqual([[POLL_1], 1, 1])
  })

  it('answers success without a second poll, row or entry, when poll and row are there', async () => {
    await first()

    expect(await again()).toStrictEqual(success(POLL_1))
    expect([standing(), rows.length, audits]).toStrictEqual([[POLL_1], 1, 1])
    expect(h.redactEvent).not.toHaveBeenCalled()
  })

  it('answers no success for a poll that was taken back, and writes no row for it', async () => {
    h.begin.mockRejectedValueOnce(new Error('no database'))

    expect((await first()).body.error).toBe('poll_taken_back')

    expect(await again()).toStrictEqual(DELETED)
    expect([standing(), rows, audits]).toStrictEqual([[], [], 0])
    // taken back once, by the first try
    expect(h.redactEvent).toHaveBeenCalledTimes(1)
  })

  // the database kept the row and the app was told otherwise
  it('answers success, and takes nothing back, when the row was kept although the write reported a failure', async () => {
    const begin = h.begin.getMockImplementation()!
    h.begin.mockImplementationOnce(async (work) => {
      await begin(work)
      throw new Error('the connection was lost')
    })

    expect(await first()).toStrictEqual(success(POLL_1))
    expect([standing(), rows.length, audits]).toStrictEqual([[POLL_1], 1, 1])
    expect(h.redactEvent).not.toHaveBeenCalled()
  })

  it('takes nothing back when the write of a repeat fails after an earlier try wrote the row', async () => {
    await first()
    h.begin.mockRejectedValueOnce(new Error('no database'))

    expect(await again()).toStrictEqual(success(POLL_1))
    expect([standing(), rows.length, audits]).toStrictEqual([[POLL_1], 1, 1])
    expect(h.redactEvent).not.toHaveBeenCalled()
  })

  it('takes nothing back when the write of a slow first try fails after the repeat wrote the row', async () => {
    let repeated = () => {}
    const repeat = new Promise<void>((resolve) => { repeated = resolve })
    h.begin.mockImplementationOnce(async () => {
      await repeat
      throw new Error('no database')
    })
    const slow = first()
    await vi.waitFor(() => expect(h.begin).toHaveBeenCalledTimes(1))

    const quick = await again()
    repeated()

    expect([await slow, quick]).toStrictEqual([success(POLL_1), success(POLL_1)])
    expect([standing(), rows.length]).toStrictEqual([[POLL_1], 1])
    expect(h.redactEvent).not.toHaveBeenCalled()
  })

  // without the look nothing tells that the poll has no row: it stays, and a repeat finds it
  it('leaves the poll when neither the write nor the look for its row works, and the repeat writes the row', async () => {
    h.begin.mockRejectedValueOnce(new Error('no database'))
    h.stateOf.mockRejectedValueOnce(new Error('no database'))

    expect((await first()).body.error).toBe('action_failed')
    expect([standing(), rows]).toStrictEqual([[POLL_1], []])
    expect(h.redactEvent).not.toHaveBeenCalled()

    expect(await again()).toStrictEqual(success(POLL_1))
    expect([standing(), rows.length, audits]).toStrictEqual([[POLL_1], 1, 1])
  })

  it('leaves a poll and its row when a repeat can neither write nor look', async () => {
    await first()
    h.begin.mockRejectedValueOnce(new Error('no database'))
    h.stateOf.mockRejectedValueOnce(new Error('no database'))

    expect((await again()).body.error).toBe('action_failed')
    expect([standing(), rows.length]).toStrictEqual([[POLL_1], 1])
    expect(h.redactEvent).not.toHaveBeenCalled()

    expect(await again()).toStrictEqual(success(POLL_1))
    expect([standing(), rows.length, audits]).toStrictEqual([[POLL_1], 1, 1])
  })

  it('makes a new poll with its row, when the chat server has forgotten the one that was taken back', async () => {
    h.begin.mockRejectedValueOnce(new Error('no database'))
    await first()
    transactions.clear()

    expect(await again()).toStrictEqual(success('$poll2:matrix.test'))
    expect([standing(), rows]).toStrictEqual([['$poll2:matrix.test'], [{ eventId: '$poll2:matrix.test', title: 'Haushaltsrunde' }]])
  })

  it('writes the row on the repeat, when the poll could not be taken back', async () => {
    h.begin.mockRejectedValueOnce(new Error('no database'))
    h.redactEvent.mockRejectedValueOnce(new Error('no chat'))

    expect((await first()).body.error).toBe('action_failed')
    expect([standing(), rows]).toStrictEqual([[POLL_1], []])

    expect(await again()).toStrictEqual(success(POLL_1))
    expect([standing(), rows.length]).toStrictEqual([[POLL_1], 1])
  })

  it('takes the poll back on the repeat, when the row still cannot be written', async () => {
    h.begin.mockRejectedValueOnce(new Error('no database')).mockRejectedValueOnce(new Error('no database'))
    h.redactEvent.mockRejectedValueOnce(new Error('no chat'))
    await first()

    expect((await again()).body.error).toBe('poll_taken_back')
    expect([standing(), rows]).toStrictEqual([[], []])
  })

  // without the read nothing is known of the poll: it promises nothing, and a repeat looks again
  it.each([
    ['fails', () => h.getEvent.mockRejectedValueOnce(new Error('down'))],
    // the send has happened, so the answer may not read as if nothing had been sent
    ['is refused', () => h.getEvent.mockRejectedValueOnce(new Error('Matrix GET /x → 403: no'))],
    ['is told to wait', () => h.getEvent.mockRejectedValueOnce(new Error('Matrix GET /x → 429: slow down'))],
    ['finds nothing', () => h.getEvent.mockResolvedValueOnce(null)],
  ])('writes no row and takes nothing back when the read of the poll %s', async (_what, arrange) => {
    arrange()

    const res = await first()

    expect([res.status, res.body.error]).toStrictEqual([503, 'chat_unavailable'])
    expect([standing(), rows]).toStrictEqual([[POLL_1], []])
    expect(h.redactEvent).not.toHaveBeenCalled()
    expect(await again()).toStrictEqual(success(POLL_1))
    expect(rows).toHaveLength(1)
  })

  it('reads the poll with the token of the caller', async () => {
    await first()

    expect(h.getEvent.mock.calls).toStrictEqual([['token-of-the-caller', ROOM, POLL_1]])
  })

  it.each([
    ['title', { action: { ...ACTION, title: 'Haushaltsklausur' } }],
    ['place', { action: { ...ACTION, place: 'Raum 2' } }],
    ['length', { action: { ...ACTION, minutes: 60 } }],
    ['dates', { action: { ...ACTION, starts: ['2027-01-12T17:00:00Z', '2027-07-14T16:00:00Z'] } }],
    ['end', { endsAt: ENDS_AT - 1000 }],
  ])('makes a new poll of a proposal with another %s under the same send id', async (_what, change) => {
    await first()

    expect(await again(change)).toStrictEqual(success('$poll2:matrix.test'))
    expect(rows).toHaveLength(2)
  })

  it('keeps one key for the same proposal, however its dates are written and ordered', async () => {
    await first()

    const same = ['2027-01-12T18:00:00+01:00', '2027-07-13T16:00:00Z']

    expect(await again({ action: { ...ACTION, starts: same } })).toStrictEqual(success(POLL_1))
    expect(rows).toHaveLength(1)
  })

  it.each([
    ['its end has passed', () => vi.setSystemTime(ENDS_AT + 1000), 400, 'invalid_end'],
    ['the person has left the room', () => h.getJoinedRooms.mockResolvedValue([]), 403, 'forbidden'],
    ['the person has left the committee', () => h.isMemberOf.mockResolvedValue(false), 403, 'not_member'],
    ['the calendar is switched off', () => h.moduleState.mockResolvedValue({ served: false, reason: 'level2-off' }), 403, 'module_off'],
  ] as const)('checks a repeat like a first try: refused once %s, and poll and row stay', async (_what, change, status, error) => {
    await first()
    change()

    const res = await again()

    expect([res.status, res.body.error]).toStrictEqual([status, error])
    expect([standing(), rows.length, audits]).toStrictEqual([[POLL_1], 1, 1])
    expect(h.redactEvent).not.toHaveBeenCalled()
  })

  it('reads no poll without a send id', async () => {
    await create()

    expect(h.getEvent).not.toHaveBeenCalled()
  })
})

describe('GET what a room allows', () => {
  it('offers the date poll where it would be accepted', async () => {
    const res = await call(TARGETS)

    expect([res.status, res.body]).toStrictEqual([200, { success: true, data: { meeting: { possible: true, committee: 'Finanzausschuss' } } }])
    expect(h.getOrgUnit).toHaveBeenCalledWith(UNIT)
  })

  it('offers it without a name where the committee has no entry to read one from', async () => {
    h.getOrgUnit.mockResolvedValue(null)

    const res = await call(TARGETS)

    expect(res.body.data).toStrictEqual({ meeting: { possible: true } })
  })

  it.each([
    ['forbidden', () => {}, GUEST],
    ['no_committee', () => h.unitIdsHolding.mockResolvedValue([]), CREATOR],
    ['not_member', () => h.isMemberOf.mockResolvedValue(false), CREATOR],
    ['module_off', () => h.moduleState.mockResolvedValue({ served: false, reason: 'level2-off' }), CREATOR],
  ] as const)('says why not: %s', async (reason, arrange, user) => {
    arrange()

    const res = await call(TARGETS, { user })

    expect(res.body.data).toStrictEqual({ meeting: { possible: false, reason } })
  })

  it('counts a member of any committee that holds the room', async () => {
    h.unitIdsHolding.mockResolvedValue(['other', UNIT])
    h.isMemberOf.mockImplementation(async (unit: string) => unit === UNIT)

    const res = await create()

    expect(res.status).toBe(200)
    expect(h.insert.mock.calls[0]![0]).toMatchObject({ unitId: UNIT })
  })

  it('tells nothing to somebody who is not in the room', async () => {
    h.getJoinedRooms.mockResolvedValue([])

    const res = await call(TARGETS)

    expect([res.status, res.body.error]).toStrictEqual([403, 'forbidden'])
    expect(h.unitIdsHolding).not.toHaveBeenCalled()
  })

  it('answers unavailable where it cannot be found out', async () => {
    h.moduleState.mockResolvedValue({ served: false, reason: 'unavailable' })

    const res = await call(TARGETS)

    expect([res.status, res.body.error]).toStrictEqual([503, 'unavailable'])
  })
})

describe('the state on the card', () => {
  it('names what the poll will do while the row waits', async () => {
    h.stateOf.mockResolvedValue(WAITING)

    const res = await call(RESULT)

    expect(res.body.data!.action).toStrictEqual({ kind: 'meeting', title: 'Haushaltsrunde' })
    expect(h.stateOf).toHaveBeenCalledWith(ROOM, EVENT)
  })

  it('says what happened, with the winning answer and the day to link to', async () => {
    h.getPoll.mockResolvedValue(pollData(ENDS_AT))
    h.stateOf.mockResolvedValue({ kind: 'meeting', title: null, outcome: 'entered', decision: '1', targetDay: '2027-01-12' })

    const res = await call(RESULT)

    expect(res.body.data!.action).toStrictEqual({ kind: 'meeting', outcome: 'entered', answerId: '1', day: '2027-01-12' })
  })

  // why nothing was entered is about the person, and everybody in the room reads these answers
  it.each([
    ['the result', () => call(RESULT)],
    ['a vote', () => call(VOTE, { method: 'PUT', body: { answers: ['1'] } })],
    ['the end', () => call(END, { method: 'POST' })],
  ])('gives no reason about the creator in the answer to %s', async (_what, ask) => {
    h.stateOf.mockResolvedValue({ kind: 'meeting', title: null, outcome: 'creator_gone', decision: '1', targetDay: null })

    const res = await ask()

    expect(res.body.data!.action).toStrictEqual({ kind: 'meeting', outcome: 'not_entered', answerId: '1' })
  })

  it('is left out of an ordinary poll', async () => {
    const res = await call(RESULT)

    expect(res.body.data).not.toHaveProperty('action')
  })

  it('is left out, and the result still answered, when the row cannot be read', async () => {
    h.stateOf.mockRejectedValue(new Error('no table'))

    const res = await call(RESULT)

    expect(res.status).toBe(200)
    expect(res.body.data).not.toHaveProperty('action')
  })

  it('is not read for somebody who is not in the room', async () => {
    h.getJoinedRooms.mockResolvedValue([])

    await call(RESULT)

    expect(h.stateOf).not.toHaveBeenCalled()
  })

  // the card replaces its result with the answer to a vote
  it('comes with the answer to a vote too', async () => {
    h.stateOf.mockResolvedValue(WAITING)

    const res = await call(VOTE, { method: 'PUT', body: { answers: ['1'] } })

    expect(res.body.data!.action).toStrictEqual({ kind: 'meeting', title: 'Haushaltsrunde' })
  })

  it('wakes the job when another chat app has ended the poll early', async () => {
    h.getPoll.mockResolvedValue(pollData(ENDS_AT - 1000))
    h.stateOf.mockResolvedValue(WAITING)

    await call(RESULT)

    expect(h.wake.mock.calls).toStrictEqual([[ROOM, EVENT]])
  })

  it.each([
    ['open', pollData(), WAITING],
    ['over at its end date, where the votes of the last second are waited for', pollData(ENDS_AT), WAITING],
    ['ended early and already carried out', pollData(ENDS_AT - 1000), { ...WAITING, outcome: 'entered' }],
  ])('leaves the job alone for a poll that is %s', async (_what, data, state) => {
    h.getPoll.mockResolvedValue(data)
    h.stateOf.mockResolvedValue(state)

    await call(RESULT)

    expect(h.wake).not.toHaveBeenCalled()
  })
})

describe('POST the end of a poll', () => {
  const end = () => call(END, { method: 'POST' })

  it('wakes the job once the end is sent', async () => {
    await end()

    expect(h.wake.mock.calls).toStrictEqual([[ROOM, EVENT]])
    expect(h.sendPollEvent.mock.invocationCallOrder[0]!).toBeLessThan(h.wake.mock.invocationCallOrder[0]!)
  })

  it('answers the ended poll also when the job cannot be woken', async () => {
    h.wake.mockRejectedValue(new Error('no table'))

    const res = await end()

    expect(res.status).toBe(200)
  })

  it('leaves the job alone when the end is not sent', async () => {
    h.sendPollEvent.mockRejectedValue(new Error('down'))

    await end()

    expect(h.wake).not.toHaveBeenCalled()
  })
})
