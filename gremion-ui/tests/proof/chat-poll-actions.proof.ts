// TEMPORARY, never merged: a date poll in a committee's chat, from the send to the meeting in the calendar,
// against a real chat server (.github/workflows/proof-chat-polls.yml).
//
// Real: the chat server; the app's poll routes, message route, chat client and job (runPollActions); and a
// Postgres with the kernel's migrations, 0074 among them, holding the waiting rows, the committees, their
// members and rooms and the audit log, all through the app's own reads and writes.
// Replaced: the web session (the route event), the tenant context, the identity lookup (keycloak-admin), and
// the calendar, which keeps what was asked of it behind the module's own port.
// The clocks: the job takes none that could be handed in. The end of a poll is reached by moving the app's
// Date, and the due time of the waiting row, which the database's clock decides, is moved by SQL. No case
// waits for an end.
// Not shown here: the timer that runs the job every minute (register.server.ts), and a real calendar.
import { randomBytes, randomUUID, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isHttpError, type RequestEvent } from '@sveltejs/kit'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import { m } from '$lib/i18n/paraglide/messages.js'
import type { CreateEventInput } from '$lib/server/calendar/backend/port'
import { getDb } from '$lib/server/db'
import { addOrgUnitMember, createOrgUnit } from '$lib/server/governance/org-units-db'
import { ensureResourceRow, markResourceOk } from '$lib/server/governance/provisioning/ledger'
import { evictMatrixToken, getMatrixClient } from '$lib/server/messages/matrix-client'
import { runPollActions } from '$lib/server/messages/poll-actions/worker'
import { POLL_START } from '$lib/server/messages/polls/poll-events'
import { getSynapseAdmin } from '$lib/server/messages/synapse-admin'
import { DELETE as DELETE_MESSAGE } from '../../src/routes/api/messages/rooms/[roomId]/messages/[eventId]/+server'
import { POST as CREATE } from '../../src/routes/api/messages/rooms/[roomId]/polls/+server'
import { GET as RESULT } from '../../src/routes/api/messages/rooms/[roomId]/polls/[eventId]/+server'
import { PUT as VOTE } from '../../src/routes/api/messages/rooms/[roomId]/polls/[eventId]/vote/+server'
import { GET as TARGETS } from '../../src/routes/api/messages/rooms/[roomId]/polls/targets/+server'

const h = vi.hoisted(() => ({
  configPath: '',
  people: new Map<string, { id: string; username: string; firstName: string; lastName: string }>(),
  // Every event the calendar was asked to make.
  meetings: [] as { id: string; input: CreateEventInput }[],
  // Runs once, after the calendar has made an event and before it answers.
  afterCreate: null as null | (() => Promise<void>)
}))

vi.mock('$lib/server/tenant/context', async (importOriginal) => {
  const context = () => ({
    id: '01920000-0000-7000-8000-0000000000ac',
    slug: 'proof-actions',
    configPath: h.configPath,
    dbUrl: process.env.DATABASE_URL,
    dbMax: 5,
    dbPrepare: true,
    issuer: process.env.PROOF_ISSUER,
    services: {
      matrixUrl: process.env.PROOF_RAISED_MATRIX_URL,
      synapseServerName: process.env.PROOF_RAISED_SERVER_NAME,
      synapseAdminTokenRef: 'env:PROOF_RAISED_ADMIN_TOKEN',
      synapseAdminBotUserId: `@gremion-admin-bot:${process.env.PROOF_RAISED_SERVER_NAME}`
    }
  })
  return {
    ...(await importOriginal<object>()),
    getTenant: context,
    requireTenant: context,
    getTenantOrNull: context,
    currentTenantId: () => context().id
  }
})

vi.mock('$lib/server/keycloak-admin', () => ({
  getKeycloakAdminClientForCurrentTenant: () => ({
    listUsers: async ({ username }: { username: string }) => {
      const person = h.people.get(username)
      return person ? [person] : []
    },
    getUser: async (id: string) => {
      const person = [...h.people.values()].find((p) => p.id === id)
      if (!person) throw new Error('User not found')
      return { ...person, enabled: true }
    }
  })
}))

vi.mock('$lib/server/calendar/backend', () => ({
  getCalendarBackend: () => ({
    findEventByExternalId: async (source: string, externalId: string) =>
      h.meetings.find((e) => e.input.source === source && e.input.externalId === externalId) ?? null,
    listEventTypes: async () => [{ id: 'type-treffen', name: 'Treffen' }],
    createEvent: async (input: CreateEventInput) => {
      const made = { id: randomUUID(), input }
      h.meetings.push(made)
      const after = h.afterCreate
      h.afterCreate = null
      if (after) await after()
      return made
    }
  })
}))

const realFetch = globalThis.fetch
const RUN = randomBytes(3).toString('hex')
const TEXT = 'org.matrix.msc1767.text'
const DAY_MS = 24 * 60 * 60_000
const TITLE = 'Haushaltsrunde'
const PLACE = 'Raum 1'
const MINUTES = 90
const POLL_SERVICE = 'poll-service'

function setting(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: this spec runs from .github/workflows/proof-chat-polls.yml`)
  return value
}

// ── people and their chat ────────────────────────────────────────────────────

interface Account {
  id: string
  username: string
  firstName: string
  lastName: string
  userId: string
  jwt: string
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** A new person with a web session: a token of the proof's identity provider, signed with the job's key. */
function account(tag: string, firstName: string, lastName: string): Account {
  const username = `a-${tag}-${RUN}`
  const id = randomUUID()
  const now = Math.floor(Date.now() / 1000)
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: setting('PROOF_ISSUER'), sub: id, preferred_username: username, name: `${firstName} ${lastName}`,
    aud: 'gremion-ui', iat: now, exp: now + 3600
  })}`
  const jwt = `${body}.${sign('RSA-SHA256', Buffer.from(body), readFileSync(setting('PROOF_JWT_KEY_FILE'))).toString('base64url')}`
  h.people.set(username, { id, username, firstName, lastName })
  return { id, username, firstName, lastName, userId: `@${username}:${setting('PROOF_RAISED_SERVER_NAME')}`, jwt }
}

/** The chat token of an account, by the app's own sign-in. */
const token = (as: Account) => getMatrixClient().getMatrixToken(as.jwt)

interface RawEvent {
  event_id: string
  type: string
  sender: string
  content: Record<string, unknown>
}

/** A plain request of the client-server API, for looking and for acting as another chat client would. */
async function cs(as: Account, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await realFetch(`${setting('PROOF_RAISED_MATRIX_URL')}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await token(as)}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
  const answer = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(`${method} ${path.split('?')[0]} answered ${res.status} ${String(answer.errcode)}: ${String(answer.error)}`)
  return answer
}

const roomPath = (roomId: string) => `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`

/** The events of one type in a room, the oldest first, as the chat server holds them. A redacted one is still one. */
async function events(as: Account, roomId: string, type: string): Promise<RawEvent[]> {
  const filter = encodeURIComponent(JSON.stringify({ types: [type] }))
  const answer = await cs(as, 'GET', `${roomPath(roomId)}/messages?dir=b&limit=100&filter=${filter}`)
  return (answer.chunk as RawEvent[]).toReversed()
}

const pollsIn = (as: Account, roomId: string) => events(as, roomId, POLL_START)
const messagesIn = (as: Account, roomId: string) => events(as, roomId, 'm.room.message')

/** The text of one answer, as the poll in the room shows it. */
async function answerText(as: Account, roomId: string, eventId: string, answerId: string): Promise<string> {
  const poll = (await pollsIn(as, roomId)).find((e) => e.event_id === eventId)
  const start = poll?.content[POLL_START] as { answers: ({ id: string } & Record<string, string>)[] } | undefined
  const text = start?.answers.find((a) => a.id === answerId)?.[TEXT]
  if (!text) throw new Error(`the poll has no answer ${answerId}`)
  return text
}

// ── committees ───────────────────────────────────────────────────────────────

let committees = 0

/** A new room of the admin bot with these people, made by the app's own clients. */
async function room(people: Account[]): Promise<string> {
  // An account exists from its first sign-in on.
  for (const person of people) await token(person)
  const roomId = await getMatrixClient().createRoom(`Proof room ${++committees} ${RUN}`, 'proof')
  for (const person of people) await getSynapseAdmin().forceJoinRoom(roomId, person.userId)
  return roomId
}

/** A committee with its members and its room, written by the app's own writers. Guests are in the room only. */
async function committee(members: Account[], guests: Account[] = []): Promise<{ unitId: string; roomId: string }> {
  const roomId = await room([...members, ...guests])
  const unit = await createOrgUnit({
    name: `Proof committee ${committees} ${RUN}`, description: null, parentId: null, kind: 'committee',
    visibility: 'all_members', wantsMatrixRoom: true, wantsNextcloudFolder: false
  })
  for (const member of members) {
    await addOrgUnitMember({ orgUnitId: unit.id, userKeycloakId: member.id, membershipType: 'unelected', termStart: null, termEnd: null })
  }
  await ensureResourceRow(unit.id, 'matrix')
  await markResourceOk(unit.id, 'matrix', roomId)
  return { unitId: unit.id, roomId }
}

// ── the routes ───────────────────────────────────────────────────────────────

interface Answer {
  status: number
  body: { success?: boolean; data?: unknown; error?: string }
  text: string
}

async function call(
  handler: (event: never) => unknown, method: 'GET' | 'POST' | 'PUT' | 'DELETE', as: Account,
  params: Record<string, string>, body?: unknown
): Promise<Answer> {
  const url = 'http://localhost/api/messages/rooms'
  const event = {
    locals: {
      user: { id: as.id, roles: [Role.Member], name: `${as.firstName} ${as.lastName}` },
      auth: async () => ({ accessToken: as.jwt })
    },
    params,
    url: new URL(url),
    request: new Request(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  } as unknown as RequestEvent
  try {
    const res = (await handler(event as never)) as Response
    const text = await res.text()
    return { status: res.status, body: JSON.parse(text || '{}') as Answer['body'], text }
  } catch (err) {
    if (!isHttpError(err)) throw err
    return { status: err.status, body: err.body as unknown as Answer['body'], text: JSON.stringify(err.body) }
  }
}

interface NewPoll {
  sendId: string
  endsAt: number
  /** The earlier date first. */
  starts: string[]
}

/** A poll over two dates, two and more weeks ahead, that ends in ten minutes. */
function newPoll(): NewPoll {
  const now = Date.now()
  return {
    sendId: randomUUID(),
    endsAt: now + 10 * 60_000,
    starts: [new Date(now + 14 * DAY_MS).toISOString(), new Date(now + 15 * DAY_MS).toISOString()]
  }
}

/** The send the create dialog makes. A first try says so; a repeat after a lost answer does not. */
function send(as: Account, roomId: string, poll: NewPoll, firstTry?: boolean): Promise<Answer> {
  return call(CREATE, 'POST', as, { roomId }, {
    question: 'Wann treffen wir uns?',
    endsAt: poll.endsAt,
    sendId: poll.sendId,
    ...(firstTry === undefined ? {} : { firstTry }),
    action: { kind: 'meeting', title: TITLE, place: PLACE, minutes: MINUTES, starts: poll.starts }
  })
}

function sentId(answer: Answer): string {
  expect(answer.status, `POST of a poll: ${answer.text}`).toBe(200)
  return (answer.body.data as { eventId: string }).eventId
}

const create = async (as: Account, roomId: string, poll: NewPoll) => sentId(await send(as, roomId, poll, true))

async function vote(as: Account, roomId: string, eventId: string, answerId: string): Promise<void> {
  const answer = await call(VOTE, 'PUT', as, { roomId, eventId }, { answers: [answerId] })
  expect(answer.status, `PUT of a vote: ${answer.text}`).toBe(200)
}

/** What the card of the poll is told about its action. */
async function card(as: Account, roomId: string, eventId: string): Promise<unknown> {
  const answer = await call(RESULT, 'GET', as, { roomId, eventId })
  expect(answer.status, `GET of the result: ${answer.text}`).toBe(200)
  return (answer.body.data as { action?: unknown }).action
}

// ── the job, its rows and its clocks ─────────────────────────────────────────

const job = () => runPollActions()

interface Row {
  id: string
  event_id: string
  created_by: string | null
  plan: unknown
  run_at: Date | null
  claim: string | null
  decision: string | null
  outcome: string | null
  target_id: string | null
  target_day: string | null
}

const rows = (roomId: string) => getDb()<Row[]>`
  SELECT id, event_id, created_by, plan, run_at, claim, decision, outcome, target_id, target_day::text AS target_day
  FROM poll_action WHERE room_id = ${roomId}`

async function trail(roomId: string): Promise<{ user_id: string; new_value: string }[]> {
  const found = await getDb()<{ user_id: string; new_value: string }[]>`
    SELECT user_id, new_value FROM audit_log
    WHERE field = 'messages.poll.action' AND new_value LIKE ${`%${roomId}%`} ORDER BY id`
  return [...found]
}

/** What time does to a row nobody touches: its next look comes, and a claim nobody renews runs out. */
const due = (eventId: string) => getDb()`
  UPDATE poll_action SET run_at = now() - interval '1 second' WHERE event_id = ${eventId} AND run_at IS NOT NULL`

/** The end of the poll has passed, for the app's clock and for the waiting row. */
async function endPasses(poll: NewPoll, eventId: string): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(poll.endsAt + 31_000)
  await due(eventId)
}

/** A stop at one place: `reached` settles when a run gets there, and the run stands until `release`. */
function stop() {
  let arrive!: () => void
  let release!: () => void
  const reached = new Promise<void>((resolve) => (arrive = resolve))
  const held = new Promise<void>((resolve) => (release = resolve))
  releases.push(release)
  return {
    reached,
    release,
    here: () => {
      arrive()
      return held
    }
  }
}
const releases: (() => void)[] = []

/** Waits until the run stands at the stop. A run that ends before it fails the case here. */
const standsAt = (run: Promise<void>, at: ReturnType<typeof stop>) =>
  Promise.race([at.reached, run.then(() => Promise.reject(new Error('the run ended before the stop')))])

const germanDay = (at: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(at))
const note = () => m['messaging.pollAction.note']({}, { locale: 'de' })
const enteredMessage = (date: string) => `${m['messaging.pollAction.entered']({ title: TITLE, when: date }, { locale: 'de' })} ${note()}`
const tooFewMessage = () => `${m['messaging.pollAction.tooFew']({}, { locale: 'de' })} ${note()}`

/** A poll of a new committee that two of its members have voted on, one vote each. */
async function votedPoll(first: string, second: string) {
  const { unitId, roomId } = await committee([chair, member])
  const poll = newPoll()
  const eventId = await create(chair, roomId, poll)
  await vote(chair, roomId, eventId, first)
  await vote(member, roomId, eventId, second)
  return { unitId, roomId, poll, eventId }
}

/** The state a finished date leaves: one meeting, one message in the room, the row closed. */
async function expectEnteredOnce(roomId: string, eventId: string, answerId: string): Promise<void> {
  expect(h.meetings).toHaveLength(1)
  const messages = await messagesIn(member, roomId)
  expect(messages.map((e) => e.content.body)).toEqual([enteredMessage(await answerText(member, roomId, eventId, answerId))])
  expect(await rows(roomId)).toMatchObject([
    { outcome: 'entered', decision: answerId, target_id: h.meetings[0]!.id, run_at: null, claim: null, created_by: null, plan: null }
  ])
}

let chair: Account
let member: Account
let outsider: Account
let stranger: Account

beforeAll(() => {
  const committed = JSON.parse(readFileSync('tests/integration/fixtures/tenant-data/fixture/config.json', 'utf8')) as object
  h.configPath = join(mkdtempSync(join(tmpdir(), 'proof-actions-')), 'config.json')
  writeFileSync(h.configPath, JSON.stringify({ ...committed, modules: { calendar: true, messages: true } }))
  chair = account('chair', 'Vera', 'Vorberg')
  member = account('member', 'Mats', 'Mittelhof')
  outsider = account('outsider', 'Olga', 'Ostwald')
  stranger = account('stranger', 'Stian', 'Sandbrink')
})

beforeEach(async () => {
  h.meetings = []
  h.afterCreate = null
  // The job takes every due row: a row an earlier case left open must not be carried out in this one.
  await getDb()`TRUNCATE poll_action`
})

afterEach(() => {
  for (const release of releases.splice(0)) release()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a date poll of a committee', () => {
  it('two members vote and the end passes: one meeting, one message, and the card says so', async () => {
    const { unitId, roomId } = await committee([chair, member])
    const poll = newPoll()
    const eventId = await create(chair, roomId, poll)
    const [planned] = await rows(roomId)
    expect(planned).toMatchObject({ event_id: eventId, created_by: chair.id, outcome: null })
    expect(await card(member, roomId, eventId)).toEqual({ kind: 'meeting', title: TITLE })
    await vote(chair, roomId, eventId, '2')
    await vote(member, roomId, eventId, '2')

    // while the poll is open nothing happens, also when the job is made to look at it
    await job()
    await due(eventId)
    await job()
    expect(h.meetings).toEqual([])
    expect(await messagesIn(member, roomId)).toEqual([])

    await endPasses(poll, eventId)
    await job()
    await job()

    await expectEnteredOnce(roomId, eventId, '2')
    expect(h.meetings[0]!.input).toMatchObject({
      title: TITLE,
      location: PLACE,
      startAt: new Date(poll.starts[1]!),
      endAt: new Date(Date.parse(poll.starts[1]!) + MINUTES * 60_000),
      allDay: false,
      isPublic: false,
      eventTypeId: 'type-treffen',
      createdBy: chair.id,
      committeeIds: [unitId],
      source: 'manual',
      externalId: `poll:${planned!.id}`
    })
    const [message] = await messagesIn(member, roomId)
    expect(message).toMatchObject({ sender: `@gremion-admin-bot:${setting('PROOF_RAISED_SERVER_NAME')}`, content: { msgtype: 'm.text' } })
    // empty: a title that reads @room mentions nobody
    expect(message!.content['m.mentions']).toEqual({})
    expect(await card(member, roomId, eventId)).toEqual({ kind: 'meeting', outcome: 'entered', answerId: '2', day: germanDay(poll.starts[1]!) })
    expect(await trail(roomId)).toEqual([
      { user_id: chair.id, new_value: `${unitId}:${roomId}:${eventId}:meeting:planned` },
      { user_id: POLL_SERVICE, new_value: `${unitId}:${roomId}:${eventId}:meeting:entered:${h.meetings[0]!.id}` }
    ])
  })

  it('a send repeated after the page lost the answer, also after a new sign-in, leaves one poll and one row', async () => {
    const { roomId } = await committee([chair, member])
    const poll = newPoll()
    const first = sentId(await send(chair, roomId, poll, true))
    // the same chat token and no look-up: the transaction the chat server remembers answers
    expect(sentId(await send(chair, roomId, poll, true))).toBe(first)
    // a new sign-in is a new device, with no transaction of the old one: only the look-up of a repeat answers
    const before = await token(chair)
    evictMatrixToken(before)
    expect(await token(chair)).not.toBe(before)
    expect(sentId(await send(chair, roomId, poll))).toBe(first)

    expect((await pollsIn(member, roomId)).map((e) => e.event_id)).toEqual([first])
    expect(await rows(roomId)).toMatchObject([{ event_id: first }])
    expect(await trail(roomId)).toHaveLength(1)
  })

  it('an answer lost between the chat server and the app: the repeat finds the poll and gives it its row', async () => {
    const { roomId } = await committee([chair, member])
    const poll = newPoll()
    let lost = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const res = await realFetch(input, init)
      const url = input instanceof Request ? input.url : String(input)
      if (lost === 0 && url.includes(`/send/${POLL_START}/`)) {
        lost++
        throw new TypeError('fetch failed')
      }
      return res
    })

    const first = await send(chair, roomId, poll, true)
    expect(first.status, first.text).toBe(503)
    expect(lost).toBe(1)
    const [standing] = await pollsIn(member, roomId)
    expect(standing).toBeDefined()
    expect(await rows(roomId)).toHaveLength(0)

    // the repeat comes after a new sign-in, so the poll in the room is found by the look-up alone
    const before = await token(chair)
    evictMatrixToken(before)
    expect(await token(chair)).not.toBe(before)
    expect(sentId(await send(chair, roomId, poll))).toBe(standing!.event_id)

    expect(await pollsIn(member, roomId)).toHaveLength(1)
    expect(await rows(roomId)).toMatchObject([{ event_id: standing!.event_id }])
    expect(await trail(roomId)).toHaveLength(1)
  })

  it('a tie: the earlier of the tied dates is entered', async () => {
    // the later date is voted for first
    const { roomId, poll, eventId } = await votedPoll('2', '1')

    await endPasses(poll, eventId)
    await job()

    await expectEnteredOnce(roomId, eventId, '1')
    expect(h.meetings[0]!.input.startAt).toEqual(new Date(poll.starts[0]!))
  })

  it('one person voting is too few: no meeting, the room is told once, and the card says so', async () => {
    const { roomId } = await committee([chair, member])
    const poll = newPoll()
    const eventId = await create(chair, roomId, poll)
    await vote(member, roomId, eventId, '1')

    await endPasses(poll, eventId)
    await job()
    await job()

    expect(h.meetings).toEqual([])
    expect((await messagesIn(member, roomId)).map((e) => e.content.body)).toEqual([tooFewMessage()])
    expect(await rows(roomId)).toMatchObject([{ outcome: 'too_few', decision: null, target_id: null, run_at: null }])
    expect(await card(member, roomId, eventId)).toEqual({ kind: 'meeting', outcome: 'too_few' })
  })

  it('a poll deleted before its end through the app takes its row along: nothing is entered', async () => {
    const { roomId, poll, eventId } = await votedPoll('1', '1')

    const deleted = await call(DELETE_MESSAGE, 'DELETE', chair, { roomId, eventId })
    expect(deleted.status, deleted.text).toBe(200)
    expect(await rows(roomId)).toHaveLength(0)

    await endPasses(poll, eventId)
    await job()

    expect(h.meetings).toEqual([])
    expect(await messagesIn(member, roomId)).toEqual([])
  })

  it('a poll deleted with another chat client: the job finds it gone and closes the row without a word', async () => {
    const { unitId, roomId, poll, eventId } = await votedPoll('1', '1')

    await cs(chair, 'PUT', `${roomPath(roomId)}/redact/${encodeURIComponent(eventId)}/${randomUUID()}`, {})
    expect(await rows(roomId)).toMatchObject([{ outcome: null }])

    await endPasses(poll, eventId)
    await job()

    expect(h.meetings).toEqual([])
    expect(await messagesIn(member, roomId)).toEqual([])
    expect(await rows(roomId)).toMatchObject([{ outcome: 'poll_gone', run_at: null, plan: null }])
    expect((await trail(roomId)).at(-1)).toEqual({ user_id: POLL_SERVICE, new_value: `${unitId}:${roomId}:${eventId}:meeting:poll_gone` })
  })

  it('the job stopped after the calendar call and started again: one meeting, one message', async () => {
    const { roomId, poll, eventId } = await votedPoll('1', '1')
    await endPasses(poll, eventId)

    const at = stop()
    h.afterCreate = at.here
    const stopped = job()
    await standsAt(stopped, at)
    // what a process that died here leaves behind
    expect(h.meetings).toHaveLength(1)
    expect(await rows(roomId)).toMatchObject([{ decision: '1', outcome: null, claim: expect.any(String) }])
    expect(await messagesIn(member, roomId)).toEqual([])

    await due(eventId)
    await job()

    await expectEnteredOnce(roomId, eventId, '1')

    // should the first run wake after all, its claim is no longer the row's and it writes nothing
    at.release()
    await stopped
    await expectEnteredOnce(roomId, eventId, '1')
    expect((await trail(roomId)).filter((e) => e.user_id === POLL_SERVICE)).toHaveLength(1)
  })

  it('the job stopped after the message and started again: the chat server keeps one message', async () => {
    const { roomId, poll, eventId } = await votedPoll('1', '1')
    await endPasses(poll, eventId)

    const at = stop()
    const mc = getMatrixClient()
    const sendAsAdmin = mc.sendMessageAsAdmin.bind(mc)
    const sends = vi.spyOn(mc, 'sendMessageAsAdmin').mockImplementationOnce(async (...args) => {
      const sent = await sendAsAdmin(...args)
      await at.here()
      return sent
    })
    const stopped = job()
    await standsAt(stopped, at)
    expect(await messagesIn(member, roomId)).toHaveLength(1)
    expect(await rows(roomId)).toMatchObject([{ outcome: 'entered', claim: expect.any(String) }])

    await due(eventId)
    await job()

    // sent twice, both times under the id of the row, and in the room once
    expect(sends).toHaveBeenCalledTimes(2)
    expect(sends.mock.calls[1]![2]).toBe(sends.mock.calls[0]![2])
    await expectEnteredOnce(roomId, eventId, '1')
    at.release()
    await stopped
    await expectEnteredOnce(roomId, eventId, '1')
  })
})

/** What a refused person is told when they ask what a poll in this room may do. */
async function targets(as: Account, roomId: string): Promise<{ status: number; reason: unknown }> {
  const answer = await call(TARGETS, 'GET', as, { roomId })
  const meeting = (answer.body.data as { meeting?: { reason?: unknown } } | undefined)?.meeting
  return { status: answer.status, reason: meeting?.reason ?? answer.body.error }
}

async function expectRefused(as: Account, roomId: string, code: string, reader: Account): Promise<void> {
  const answer = await send(as, roomId, newPoll(), true)
  expect(answer.status, answer.text).toBe(403)
  expect(answer.body.error).toBe(code)
  expect(await pollsIn(reader, roomId)).toEqual([])
  expect(await rows(roomId)).toHaveLength(0)
  expect(await trail(roomId)).toEqual([])
}

describe('who may set a poll to enter its date', () => {
  it('a person in the room who is not in the committee is refused, and no poll is sent', async () => {
    const { roomId } = await committee([chair, member], [outsider])

    await expectRefused(outsider, roomId, 'not_member', member)
    expect(await targets(outsider, roomId)).toEqual({ status: 200, reason: 'not_member' })

    // the same person may ask a plain question there, and the count above would have seen it
    const plain = await call(CREATE, 'POST', outsider, { roomId }, { question: 'Tee?', answers: ['ja', 'nein'] })
    expect(plain.status, plain.text).toBe(200)
    expect(await pollsIn(member, roomId)).toHaveLength(1)
  })

  it('a person who is not in the room is refused, and no poll is sent', async () => {
    const { roomId } = await committee([chair, member])
    await token(stranger)

    await expectRefused(stranger, roomId, 'forbidden', member)
    expect(await targets(stranger, roomId)).toEqual({ status: 403, reason: 'forbidden' })
  })

  it('a room that is no committee’s is refused, and no poll is sent', async () => {
    const roomId = await room([chair, member])

    await expectRefused(chair, roomId, 'no_committee', member)
    expect(await targets(chair, roomId)).toEqual({ status: 200, reason: 'no_committee' })
  })
})
