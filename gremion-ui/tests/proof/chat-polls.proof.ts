// TEMPORARY, never merged: the chat polls against a real chat server.
//
// The chat client, buildPollResult, the route handlers, the sender names, the archive's power levels and
// the erasure hook are the app's own code. Replaced are only the web session (the route event), the tenant
// context (two tenants, one per chat server) and the identity lookup (keycloak-admin). No database: an
// archived room is made by writing the archive marker as the admin bot and calling the archive's own power
// level functions.
//
// Events that only set a case up are sent with a plain request of the client-server API, in the shape of
// MSC3381, so that a case needs no more of the feature than what it asserts. A route or method that is not
// built yet fails its case with the name of the missing part; nothing is skipped.
import { randomBytes, sign } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { isHttpError, type RequestEvent } from '@sveltejs/kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import { evictMatrixToken, getMatrixClient, type MatrixMessage } from '$lib/server/messages/matrix-client'
import { getSynapseAdmin } from '$lib/server/messages/synapse-admin'
import { applyReadOnlyPowerLevels, capturePrior, readPowerLevels, restorePowerLevels } from '$lib/server/messages/admin/archive-power-levels'
import { messagingErasureHook } from '$lib/server/messages/erasure'
import { __resetSenderNamesForTests } from '$lib/server/messages/sender-names'
import { POLL_END, POLL_RESPONSE, POLL_START } from '$lib/server/messages/polls/poll-events'

type ServerName = 'raised' | 'shipped'
interface Person {
  id: string
  username: string
  firstName: string
  lastName: string
}

const h = vi.hoisted(() => ({
  server: 'raised' as 'raised' | 'shipped',
  people: new Map<string, { id: string; username: string; firstName: string; lastName: string }>()
}))

/** The setting the job exports for one of the two chat servers. */
const settingName = (name: string) => `PROOF_${h.server.toUpperCase()}_${name}`

vi.mock('$lib/server/tenant/context', async (importOriginal) => {
  const context = () => {
    const prefix = `PROOF_${h.server.toUpperCase()}_`
    const serverName = process.env[`${prefix}SERVER_NAME`]
    return {
      id: `proof-${h.server}`,
      slug: `proof-${h.server}`,
      issuer: process.env.PROOF_ISSUER,
      services: {
        matrixUrl: process.env[`${prefix}MATRIX_URL`],
        synapseServerName: serverName,
        synapseAdminTokenRef: `env:${prefix}ADMIN_TOKEN`,
        synapseAdminBotUserId: `@gremion-admin-bot:${serverName}`
      }
    }
  }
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
      return person
    }
  })
}))

function setting(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: this spec runs from .github/workflows/proof-chat-polls.yml`)
  return value
}

/** A measurement: in the log and in the summary of the job. */
function note(text: string): void {
  console.log(`MEASURED ${text}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${text}\n`)
}

// Every request the app's code sends, so that a case can repeat one and look at the raw answer.
const requests: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  requests.push(input instanceof Request ? input.url : String(input))
  return realFetch(input, init)
}

/** The last request the app sent whose URL holds `part`. */
function lastRequest(part: string): URL {
  const url = requests.findLast((r) => r.includes(part))
  if (!url) throw new Error(`the app sent no request with ${part}`)
  return new URL(url)
}

// ── accounts ────────────────────────────────────────────────────────────────

const RUN = randomBytes(3).toString('hex')

interface Account extends Person {
  userId: string
  jwt: string
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** A new person with a web session: a token of the proof's identity provider, signed with the job's key. */
function account(tag: string, firstName: string, lastName: string): Account {
  const username = `p-${tag}-${RUN}`
  const id = `kc-${h.server}-${username}`
  const now = Math.floor(Date.now() / 1000)
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: setting('PROOF_ISSUER'), sub: id, preferred_username: username, name: `${firstName} ${lastName}`,
    aud: 'gremion-ui', iat: now, exp: now + 3600
  })}`
  const jwt = `${body}.${sign('RSA-SHA256', Buffer.from(body), readFileSync(setting('PROOF_JWT_KEY_FILE'))).toString('base64url')}`
  h.people.set(username, { id, username, firstName, lastName })
  return { id, username, firstName, lastName, userId: `@${username}:${setting(settingName('SERVER_NAME'))}`, jwt }
}

/** The chat token of an account, by the app's own sign-in. */
const token = (as: Account) => getMatrixClient().getMatrixToken(as.jwt)

/** A token of a new sign-in: a new device, so the server has no first sync of it cached. */
async function freshToken(as: Account): Promise<string> {
  evictMatrixToken(await token(as))
  return token(as)
}

// ── plain client-server requests, for setting a case up and for looking ──────

interface Answer {
  status: number
  body: Record<string, unknown>
}

interface RawEvent {
  event_id: string
  type: string
  sender: string
  content: Record<string, unknown>
}

async function cs(chatToken: string, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await realFetch(`${setting(settingName('MATRIX_URL'))}${path}`, {
    method,
    headers: { Authorization: `Bearer ${chatToken}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> }
}

async function ok(chatToken: string, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const answer = await cs(chatToken, method, path, body)
  if (answer.status !== 200) {
    throw new Error(`${method} ${path.split('?')[0]} answered ${answer.status} ${String(answer.body.errcode)}: ${String(answer.body.error)}`)
  }
  return answer.body
}

const room_ = (roomId: string) => `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`

async function attempt(as: Account, roomId: string, type: string, content: unknown): Promise<Answer> {
  return cs(await token(as), 'PUT', `${room_(roomId)}/send/${type}/${randomBytes(12).toString('hex')}`, content)
}

async function send(as: Account, roomId: string, type: string, content: unknown): Promise<string> {
  const answer = await attempt(as, roomId, type, content)
  if (answer.status !== 200) throw new Error(`sending ${type} answered ${answer.status}: ${String(answer.body.error)}`)
  return String(answer.body.event_id)
}

const TEXT = 'org.matrix.msc1767.text'
const CHOICE = 'org.gremion.poll.show_voters'
const reference = (pollId: string) => ({ rel_type: 'm.reference', event_id: pollId })

interface PollShape {
  question?: string
  answers?: string[]
  several?: boolean
  hidden?: boolean
  showVoters?: boolean
}

function startContent({ question = 'Which day?', answers = ['Monday', 'Tuesday'], several, hidden, showVoters }: PollShape) {
  return {
    [POLL_START]: {
      kind: hidden ? 'org.matrix.msc3381.poll.undisclosed' : 'org.matrix.msc3381.poll.disclosed',
      max_selections: several ? answers.length : 1,
      question: { [TEXT]: question },
      answers: answers.map((text, i) => ({ id: String(i + 1), [TEXT]: text }))
    },
    [TEXT]: [question, ...answers.map((text, i) => `${i + 1}. ${text}`)].join('\n'),
    ...(showVoters ? { [CHOICE]: true } : {})
  }
}

const rawPoll = (as: Account, roomId: string, shape: PollShape = {}) => send(as, roomId, POLL_START, startContent(shape))
const message = (as: Account, roomId: string, body: string) => send(as, roomId, 'm.room.message', { msgtype: 'm.text', body })

/** A vote, a few milliseconds after whatever came before it: the newest vote counts by the server's time. */
async function rawVote(as: Account, roomId: string, pollId: string, answers: string[]): Promise<string> {
  await pause(5)
  return send(as, roomId, POLL_RESPONSE, { 'm.relates_to': reference(pollId), [POLL_RESPONSE]: { answers } })
}

async function rawEnd(as: Account, roomId: string, pollId: string): Promise<string> {
  await pause(5)
  return send(as, roomId, POLL_END, { 'm.relates_to': reference(pollId), [POLL_END]: {}, [TEXT]: 'ended' })
}

/** Every event that refers to a poll. */
async function related(as: Account, roomId: string, pollId: string): Promise<RawEvent[]> {
  const path = `/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/relations/${encodeURIComponent(pollId)}/m.reference?limit=100`
  return (await ok(await token(as), 'GET', path)).chunk as RawEvent[]
}

/** A new room of the admin bot with these members, made by the app's own clients. */
async function room(title: string, ...members: Account[]): Promise<string> {
  // An account exists from its first sign-in on.
  for (const member of members) await token(member)
  const roomId = await getMatrixClient().createRoom(`${title} ${RUN}`, 'proof')
  for (const member of members) await getSynapseAdmin().forceJoinRoom(roomId, member.userId)
  return roomId
}

/** The archive as room-admin writes it on the chat server: the marker first, then the room read-only. */
async function archive(roomId: string): Promise<() => Promise<void>> {
  const mc = getMatrixClient()
  const before = capturePrior(await readPowerLevels(roomId))
  await mc.setRoomState(roomId, 'org.gremion.room.archived', '', {
    org_unit_id: 'proof-unit', tenant_id: `proof-${h.server}`, archived_at: new Date().toISOString(), prior: before
  })
  await applyReadOnlyPowerLevels(roomId)
  return async () => {
    await restorePowerLevels(roomId, before)
    await mc.setRoomState(roomId, 'org.gremion.room.archived', '', { unarchived_at: new Date().toISOString() })
  }
}

// ── the app's routes and the parts that are not built yet ────────────────────

interface PollData {
  poll: { question: string }
  sender: string
  endedAt: number | null
  votes: { eventId: string; sender: string; ts: number; answers: string[] | null }[]
}

interface PollResult {
  answers: { id: string; votes: number | null; names?: string[]; unnamed?: number }[]
  voters: number
  mine: string[]
  ended: boolean
  hidden: boolean
  canEnd: boolean
}

interface PollClient {
  getPoll?: (chatToken: string, roomId: string, eventId: string) => Promise<PollData | null>
  sendPollEvent?: (chatToken: string, roomId: string, type: string, content: unknown) => Promise<string>
}

const routeFiles = import.meta.glob('../../src/routes/api/messages/rooms/**/+server.ts')
const pollFiles = import.meta.glob('../../src/lib/server/messages/polls/*.ts')
const ROUTES = '../../src/routes/api/messages/rooms/'
const RESULT_MODULE = '../../src/lib/server/messages/polls/poll-result.ts'

const route = {
  rooms: '+server.ts',
  history: '[roomId]/messages/+server.ts',
  message: '[roomId]/messages/[eventId]/+server.ts',
  polls: '[roomId]/polls/+server.ts',
  result: '[roomId]/polls/[eventId]/+server.ts',
  vote: '[roomId]/polls/[eventId]/vote/+server.ts',
  end: '[roomId]/polls/[eventId]/end/+server.ts'
}

type Unit = 'poll-backend' | 'poll-result' | 'poll-write'

const missingParts: Record<Unit, () => string[]> = {
  'poll-backend': () => {
    const mc = getMatrixClient() as unknown as PollClient
    return (['getPoll', 'sendPollEvent'] as const).filter((m) => typeof mc[m] !== 'function').map((m) => `method MatrixClient.${m}`)
  },
  'poll-result': () => [
    ...(routeFiles[ROUTES + route.result] ? [] : [`route ${route.result}`]),
    ...(pollFiles[RESULT_MODULE] ? [] : ['module lib/server/messages/polls/poll-result.ts'])
  ],
  'poll-write': () => [route.polls, route.vote, route.end].filter((r) => !routeFiles[ROUTES + r]).map((r) => `route ${r}`)
}

/** Fails the case, naming every part of these units that this branch does not have. */
function needs(...units: Unit[]): void {
  const missing = units.flatMap((unit) => missingParts[unit]().map((part) => `${part} (unit ${unit})`))
  if (missing.length > 0) throw new Error(`NOT BUILT on this branch: ${missing.join('; ')}`)
}

interface RouteAnswer {
  status: number
  body: { success?: boolean; data?: unknown; error?: string } & Record<string, unknown>
  text: string
  cache: string | null
}

async function call(
  file: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', as: Account,
  params: Record<string, string> = {}, body?: unknown
): Promise<RouteAnswer> {
  const load = routeFiles[ROUTES + file]
  if (!load) throw new Error(`NOT BUILT on this branch: route ${file}`)
  const handler = ((await load()) as Record<string, ((event: RequestEvent) => Promise<Response>) | undefined>)[method]
  if (!handler) throw new Error(`NOT BUILT on this branch: ${method} of route ${file}`)
  const path = file.replace('+server.ts', '').replace(/\[(\w+)\]/g, (_, key: string) => encodeURIComponent(params[key] ?? ''))
  const url = `http://localhost/api/messages/rooms/${path}`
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
    const res = await handler(event)
    const text = await res.text()
    return { status: res.status, body: JSON.parse(text || '{}') as RouteAnswer['body'], text, cache: res.headers.get('Cache-Control') }
  } catch (err) {
    if (!isHttpError(err)) throw err
    return { status: err.status, body: err.body as unknown as RouteAnswer['body'], text: JSON.stringify(err.body), cache: null }
  }
}

async function result(as: Account, roomId: string, eventId: string): Promise<PollResult> {
  const answer = await call(route.result, 'GET', as, { roomId, eventId })
  expect(answer.status, `GET of the result: ${answer.text}`).toBe(200)
  return answer.body.data as PollResult
}

async function history(as: Account, roomId: string): Promise<MatrixMessage[]> {
  const answer = await call(route.history, 'GET', as, { roomId })
  expect(answer.status, `GET of the history: ${answer.text}`).toBe(200)
  return (answer.body.data as { messages: MatrixMessage[] }).messages
}

const vote = (as: Account, roomId: string, eventId: string, answers: string[]) =>
  call(route.vote, 'PUT', as, { roomId, eventId }, { answers })
const end = (as: Account, roomId: string, eventId: string) => call(route.end, 'POST', as, { roomId, eventId })

async function create(as: Account, roomId: string, poll: Record<string, unknown> = {}): Promise<string> {
  const answer = await call(route.polls, 'POST', as, { roomId }, { question: 'Which day?', answers: ['Monday', 'Tuesday'], ...poll })
  expect(answer.status, `POST of a poll: ${answer.text}`).toBe(200)
  const data = (answer.body.data ?? answer.body) as { eventId?: string }
  expect(data.eventId, `POST of a poll answers an event id: ${answer.text}`).toBeTruthy()
  return String(data.eventId)
}

const counts = (r: PollResult) => r.answers.map((a) => a.votes)
const namesAndIdsOf = (...people: Account[]) => people.flatMap((p) => [p.username, p.userId, p.firstName, p.lastName])

/** The first sync of a new sign-in, and its raw answer to the same request. */
async function firstSync(as: Account) {
  const chatToken = await freshToken(as)
  const sync = await getMatrixClient().sync(chatToken)
  const url = lastRequest('/_matrix/client/v3/sync?')
  const raw = (await ok(chatToken, 'GET', url.pathname + url.search)) as {
    rooms?: { join?: Record<string, { timeline?: { events?: RawEvent[]; limited?: boolean } }> }
  }
  return { chatToken, sync, url, timeline: (roomId: string) => raw.rooms?.join?.[roomId]?.timeline }
}

// ── the cases, limits raised ─────────────────────────────────────────────────

describe('chat polls on a real chat server, limits raised', () => {
  const alice = () => cast().alice
  let people: Record<'alice' | 'bob' | 'carol' | 'dave' | 'mallory', Account> | undefined

  /** The accounts most cases use, made once. */
  function cast() {
    people ??= {
      alice: account('alice', 'Alva', 'Ampersand'),
      bob: account('bob', 'Bodo', 'Brackwater'),
      carol: account('carol', 'Cleo', 'Cinderfield'),
      dave: account('dave', 'Dario', 'Dunmore'),
      mallory: account('mallory', 'Malin', 'Mossgrove')
    }
    return people
  }

  beforeEach(() => {
    h.server = 'raised'
  })

  describe('the conversation (unit poll-timeline)', () => {
    it('first sync: the inline filter is accepted, votes stay out, the message and the poll are there', async () => {
      const { bob } = cast()
      const roomId = await room('first sync', alice(), bob)
      const said = await message(alice(), roomId, 'hello')
      const poll = await rawPoll(alice(), roomId)
      await rawVote(bob, roomId, poll, ['1'])

      const signedIn = await call(route.history, 'GET', bob, { roomId })
      expect(signedIn.status, signedIn.text).toBe(200)
      expect((await getMatrixClient().getJoinedRooms(await token(bob))).includes(roomId)).toBe(true)

      const { sync, url, timeline } = await firstSync(bob)
      const filter = JSON.parse(url.searchParams.get('filter') ?? 'null') as { room: { timeline: { types: string[] } } }
      expect(filter.room.timeline.types).toEqual(['m.room.message', POLL_START, 'm.room.redaction'])
      const events = timeline(roomId)?.events ?? []
      expect(events.map((e) => e.type)).toEqual(['m.room.message', POLL_START])
      const synced = sync.rooms.find((r) => r.roomId === roomId)
      expect(synced?.events.map((e) => e.eventId)).toEqual([said, poll])
      expect(synced?.events[1]).toMatchObject({ body: 'Which day?', poll: { question: 'Which day?', hidden: false, maxSelections: 1 } })
      expect(synced?.pollUpdates).toEqual([])
    })

    it('history route: its filter is accepted and gives messages and polls only', async () => {
      const { bob } = cast()
      const roomId = await room('history', alice(), bob)
      const said = await message(alice(), roomId, 'hello')
      const poll = await rawPoll(alice(), roomId)
      await rawVote(bob, roomId, poll, ['1'])
      await rawEnd(alice(), roomId, poll)

      const messages = await history(bob, roomId)
      expect(messages.map((m) => m.eventId).sort()).toEqual([said, poll].sort())
      const url = lastRequest('/messages?dir=b')
      expect(JSON.parse(url.searchParams.get('filter') ?? 'null')).toEqual({ types: ['m.room.message', POLL_START] })
      const chunk = (await ok(await token(bob), 'GET', url.pathname + url.search)).chunk as RawEvent[]
      expect(chunk.map((e) => e.type).sort()).toEqual(['m.room.message', POLL_START])
    })

    it('running sync: a vote and an end arrive as poll updates, not as messages', async () => {
      const { bob } = cast()
      const roomId = await room('running sync', alice(), bob)
      const poll = await rawPoll(alice(), roomId)
      const chatToken = await freshToken(bob)
      const since = (await getMatrixClient().sync(chatToken)).nextBatch
      await rawVote(bob, roomId, poll, ['1'])
      await rawEnd(alice(), roomId, poll)

      const synced = (await getMatrixClient().sync(chatToken, since)).rooms.find((r) => r.roomId === roomId)
      expect(synced?.pollUpdates).toEqual([poll])
      expect(synced?.events).toEqual([])
    })

    it('delete: only the creator deletes an own poll, and it stays as a deleted entry', async () => {
      const { bob } = cast()
      const roomId = await room('delete', alice(), bob)
      const eventId = await rawPoll(alice(), roomId)

      const stranger = await call(route.message, 'DELETE', bob, { roomId, eventId })
      expect(stranger.status, stranger.text).toBe(403)
      const own = await call(route.message, 'DELETE', alice(), { roomId, eventId })
      expect(own.status, own.text).toBe(200)

      const entry = (await history(bob, roomId)).find((m) => m.eventId === eventId)
      expect(entry).toMatchObject({ deleted: true, body: '' })
      expect(entry?.poll).toBeUndefined()
      const synced = (await firstSync(bob)).sync.rooms.find((r) => r.roomId === roomId)
      expect(synced?.redactions).toContain(eventId)
    })

    it('delete: a deleted poll has no result (units poll-backend, poll-result)', async () => {
      needs('poll-backend', 'poll-result')
      const { bob } = cast()
      const roomId = await room('delete result', alice(), bob)
      const eventId = await rawPoll(alice(), roomId)
      await rawVote(bob, roomId, eventId, ['1'])
      const own = await call(route.message, 'DELETE', alice(), { roomId, eventId })
      expect(own.status, own.text).toBe(200)

      const data = await (getMatrixClient() as unknown as Required<PollClient>).getPoll(await token(bob), roomId, eventId)
      expect(data).toBeNull()
      const answer = await call(route.result, 'GET', bob, { roomId, eventId })
      expect([answer.status, answer.body.error]).toEqual([404, 'not_found'])
    })
  })

  describe('unread (unit poll-unread)', () => {
    /** The unread count of a room as the client, the sync and the room list give it. */
    async function unread(as: Account, roomId: string) {
      const chatToken = await freshToken(as)
      const byClient = (await getMatrixClient().unreadMessageCountsByRoom(chatToken)).get(roomId) ?? 0
      const bySync = (await getMatrixClient().sync(chatToken)).rooms.find((r) => r.roomId === roomId)?.unreadCount
      const list = await call(route.rooms, 'GET', as)
      expect(list.status, list.text).toBe(200)
      const byList = (list.body.data as unknown as { roomId: string; unreadCount: number }[]).find((r) => r.roomId === roomId)?.unreadCount
      return [byClient, bySync, byList]
    }

    it('a new poll counts 1 for the second account and 0 for its creator', async () => {
      const reader = account('reader', 'Rosa', 'Ravenscar')
      const roomId = await room('unread poll', alice(), reader)
      const said = await message(alice(), roomId, 'read me')
      expect(await unread(reader, roomId), 'a message counts').toEqual([1, 1, 1])
      await getMatrixClient().setReadMarker(await token(reader), roomId, said)
      expect(await unread(reader, roomId), 'reading clears').toEqual([0, 0, 0])

      await rawPoll(alice(), roomId)
      expect(await unread(reader, roomId), 'a new poll must count 1 (unit poll-unread)').toEqual([1, 1, 1])
      const own = await getMatrixClient().unreadMessageCountsByRoom(await token(alice()))
      expect(own.get(roomId) ?? 0).toBe(0)
    })

    it('a vote, a changed vote and the end of a poll count 0', async () => {
      const reader = account('quiet', 'Quinn', 'Quillfeather')
      const { carol } = cast()
      const roomId = await room('unread votes', alice(), reader, carol)
      const poll = await rawPoll(alice(), roomId)
      expect(await unread(reader, roomId), 'a new poll must count 1 first (unit poll-unread)').toEqual([1, 1, 1])
      await getMatrixClient().setReadMarker(await token(reader), roomId, poll)
      expect(await unread(reader, roomId)).toEqual([0, 0, 0])

      await rawVote(carol, roomId, poll, ['1'])
      await rawVote(carol, roomId, poll, ['2'])
      await rawVote(alice(), roomId, poll, ['1'])
      await rawEnd(alice(), roomId, poll)
      expect(await unread(reader, roomId)).toEqual([0, 0, 0])
      const listed = (await ok(await token(reader), 'GET', '/_matrix/client/v3/notifications?limit=100')).notifications as {
        room_id: string; read: boolean; event: { type: string }
      }[]
      note(`unread notifications the server lists after vote, change and end: ${JSON.stringify(listed.filter((n) => n.room_id === roomId && !n.read).map((n) => n.event.type))}`)
    })
  })

  describe('voting through the routes (units poll-backend, poll-result, poll-write)', () => {
    it('create, two voters, change, withdraw, end', async () => {
      needs('poll-backend', 'poll-result', 'poll-write')
      const { bob } = cast()
      const roomId = await room('lifecycle', alice(), bob)
      const eventId = await create(alice(), roomId)

      const first = await vote(alice(), roomId, eventId, ['1'])
      expect(first.status, first.text).toBe(200)
      expect((first.body.data as PollResult).voters).toBe(1)
      await vote(bob, roomId, eventId, ['2'])
      expect(await result(bob, roomId, eventId)).toMatchObject({ voters: 2, mine: ['2'], ended: false, hidden: false, canEnd: false })
      expect(counts(await result(bob, roomId, eventId))).toEqual([1, 1])

      await pause(5)
      await vote(bob, roomId, eventId, ['1'])
      expect(counts(await result(bob, roomId, eventId))).toEqual([2, 0])

      await pause(5)
      await vote(bob, roomId, eventId, [])
      const withdrawn = await result(bob, roomId, eventId)
      expect([counts(withdrawn), withdrawn.voters, withdrawn.mine]).toEqual([[1, 0], 1, []])

      const read = await call(route.result, 'GET', alice(), { roomId, eventId })
      expect(read.cache).toBe('no-store')
      expect((read.body.data as PollResult).canEnd).toBe(true)

      await pause(5)
      const ended = await end(alice(), roomId, eventId)
      expect(ended.status, ended.text).toBe(200)
      expect(await result(alice(), roomId, eventId)).toMatchObject({ ended: true, canEnd: false, voters: 1 })
      const again = await end(alice(), roomId, eventId)
      expect(again.status, again.text).toBe(200)

      const ends = (await related(alice(), roomId, eventId)).filter((e) => e.type === POLL_END)
      expect(ends).toHaveLength(1)
      const text = String(ends[0]?.content[TEXT])
      expect(text).toContain('Monday: 1')
      expect(text).toContain('Tuesday: 0')
    })

    it('a vote after the end is refused by the route and not counted from another client', async () => {
      needs('poll-backend', 'poll-result', 'poll-write')
      const { bob } = cast()
      const roomId = await room('after end', alice(), bob)
      const eventId = await create(alice(), roomId)
      await vote(alice(), roomId, eventId, ['1'])
      await pause(5)
      expect((await end(alice(), roomId, eventId)).status).toBe(200)

      const late = await vote(bob, roomId, eventId, ['2'])
      expect([late.status, late.body.error]).toEqual([409, 'poll_ended'])
      await rawVote(bob, roomId, eventId, ['2'])
      const after = await result(bob, roomId, eventId)
      expect([counts(after), after.voters, after.mine]).toEqual([[1, 0], 1, []])
    })

    it('a member who did not create the poll cannot end it', async () => {
      needs('poll-backend', 'poll-result', 'poll-write')
      const { bob } = cast()
      const roomId = await room('stranger end', alice(), bob)
      const eventId = await create(alice(), roomId)

      const refused = await end(bob, roomId, eventId)
      expect([refused.status, refused.body.error]).toEqual([403, 'forbidden'])
      expect((await related(alice(), roomId, eventId)).filter((e) => e.type === POLL_END)).toEqual([])

      // Another client can send the event; it does not end the poll.
      await rawEnd(bob, roomId, eventId)
      expect(await result(alice(), roomId, eventId)).toMatchObject({ ended: false, canEnd: true })
    })

    it('a member of another room reads no result', async () => {
      needs('poll-backend', 'poll-result')
      const { bob, mallory } = cast()
      const roomId = await room('inside', alice(), bob)
      const elsewhere = await room('outside', mallory)
      const eventId = await rawPoll(alice(), roomId)
      await rawVote(bob, roomId, eventId, ['1'])

      const outsider = await call(route.result, 'GET', mallory, { roomId, eventId })
      expect([outsider.status, outsider.body.error]).toEqual([403, 'forbidden'])
      const viaOwnRoom = await call(route.result, 'GET', mallory, { roomId: elsewhere, eventId })
      expect([viaOwnRoom.status, viaOwnRoom.body.error]).toEqual([404, 'not_found'])
      const read = await (getMatrixClient() as unknown as Required<PollClient>)
        .getPoll(await token(mallory), roomId, eventId)
        .catch((err: unknown) => (err instanceof Error ? 'refused' : err))
      expect([null, 'refused']).toContain(read)
    })

    it('a member of another room can neither vote nor end', async () => {
      needs('poll-backend', 'poll-result', 'poll-write')
      const { mallory } = cast()
      const roomId = await room('write inside', alice())
      const elsewhere = await room('write outside', mallory)
      const eventId = await create(alice(), roomId)

      for (const where of [roomId, elsewhere]) {
        expect([403, 404]).toContain((await vote(mallory, where, eventId, ['1'])).status)
        expect([403, 404]).toContain((await end(mallory, where, eventId)).status)
      }
      expect(await related(alice(), roomId, eventId)).toEqual([])
    })

    it('an archived room refuses vote and end with 403', async () => {
      needs('poll-backend', 'poll-result', 'poll-write')
      const { bob } = cast()
      const roomId = await room('archived writes', alice(), bob)
      const eventId = await create(alice(), roomId)
      await archive(roomId)

      const voted = await vote(bob, roomId, eventId, ['1'])
      expect([voted.status, voted.body.error]).toEqual([403, 'forbidden'])
      const ended = await end(alice(), roomId, eventId)
      expect([ended.status, ended.body.error]).toEqual([403, 'forbidden'])
    })
  })

  describe('hidden results and names (units poll-backend, poll-result)', () => {
    it('a hidden poll holds no counts before the end and all of them after it', async () => {
      needs('poll-backend', 'poll-result')
      const { bob } = cast()
      const roomId = await room('hidden', alice(), bob)
      const eventId = await rawPoll(alice(), roomId, { hidden: true })
      await rawVote(alice(), roomId, eventId, ['1'])
      await rawVote(bob, roomId, eventId, ['2'])

      const before = await result(bob, roomId, eventId)
      expect([before.hidden, before.ended, counts(before), before.voters, before.mine]).toEqual([true, false, [null, null], 2, ['2']])
      await rawEnd(alice(), roomId, eventId)
      const after = await result(bob, roomId, eventId)
      expect([after.hidden, after.ended, counts(after)]).toEqual([false, true, [1, 1]])
    })

    it('a hidden poll without an end shows its counts while its room is archived, and hides them after a restore', async () => {
      needs('poll-backend', 'poll-result')
      const { bob } = cast()
      const roomId = await room('hidden archived', alice(), bob)
      const eventId = await rawPoll(alice(), roomId, { hidden: true })
      await rawVote(alice(), roomId, eventId, ['1'])
      await rawVote(bob, roomId, eventId, ['2'])

      const restore = await archive(roomId)
      const archived = await result(bob, roomId, eventId)
      expect([archived.hidden, archived.ended, counts(archived)]).toEqual([false, false, [1, 1]])
      const refused = await attempt(bob, roomId, POLL_RESPONSE, { 'm.relates_to': reference(eventId), [POLL_RESPONSE]: { answers: ['1'] } })
      expect(refused.status, 'the archived room takes no vote').toBe(403)

      await restore()
      const restored = await result(bob, roomId, eventId)
      expect([restored.hidden, restored.ended, counts(restored), restored.mine]).toEqual([true, false, [null, null], ['2']])
      await rawVote(bob, roomId, eventId, ['1'])
    })

    it('a poll without names answers with no id, no name and no names key', async () => {
      needs('poll-backend', 'poll-result')
      const { bob } = cast()
      const roomId = await room('no names', alice(), bob)
      const eventId = await rawPoll(alice(), roomId)
      await rawVote(alice(), roomId, eventId, ['1'])
      await rawVote(bob, roomId, eventId, ['2'])

      for (const ended of [false, true]) {
        if (ended) await rawEnd(alice(), roomId, eventId)
        const answer = await call(route.result, 'GET', bob, { roomId, eventId })
        expect(counts(answer.body.data as PollResult)).toEqual([1, 1])
        for (const secret of [...namesAndIdsOf(alice(), bob), '"names"', '"unnamed"', '$', '@']) {
          expect(answer.text.includes(secret), `the answer holds ${secret}`).toBe(false)
        }
      }
    })

    it('a poll with names lists the voters by name, and none while the result is hidden', async () => {
      needs('poll-backend', 'poll-result')
      const { bob, carol } = cast()
      const roomId = await room('names', alice(), bob, carol)
      const eventId = await rawPoll(alice(), roomId, { hidden: true, showVoters: true })
      await rawVote(carol, roomId, eventId, ['1'])
      await rawVote(alice(), roomId, eventId, ['1'])
      await rawVote(bob, roomId, eventId, ['2'])

      const hidden = await call(route.result, 'GET', bob, { roomId, eventId })
      expect(counts(hidden.body.data as PollResult)).toEqual([null, null])
      for (const secret of [...namesAndIdsOf(alice(), bob, carol), '"names"', '"unnamed"']) {
        expect(hidden.text.includes(secret), `the hidden answer holds ${secret}`).toBe(false)
      }

      await rawEnd(alice(), roomId, eventId)
      const shown = await call(route.result, 'GET', bob, { roomId, eventId })
      const data = shown.body.data as PollResult
      expect(data.answers.map((a) => [a.votes, a.names, a.unnamed])).toEqual([
        [2, ['Alva Ampersand', 'Cleo Cinderfield'], 0],
        [1, ['Bodo Brackwater'], 0]
      ])
      expect(shown.text.includes('@')).toBe(false)
    })

    it('the create route stores the choice to show names, and only when it was made (unit poll-write too)', async () => {
      needs('poll-backend', 'poll-result', 'poll-write')
      const { bob } = cast()
      const roomId = await room('stored choice', alice(), bob)
      for (const showVoters of [true, false]) {
        const eventId = await create(alice(), roomId, { showVoters })
        const path = `${room_(roomId)}/event/${encodeURIComponent(eventId)}`
        const stored = (await ok(await token(bob), 'GET', path)).content as Record<string, unknown>
        expect(stored[CHOICE]).toBe(showVoters ? true : undefined)
        const answer = await vote(bob, roomId, eventId, ['1'])
        expect(answer.status, answer.text).toBe(200)
        const first = (answer.body.data as PollResult).answers[0]
        expect(first?.names).toEqual(showVoters ? ['Bodo Brackwater'] : undefined)
      }
    })

    it('an erased account: the vote stays counted, without its name', async () => {
      needs('poll-backend', 'poll-result')
      const erased = account('erased', 'Erika', 'Eastbrook')
      const roomId = await room('erasure', alice(), erased)
      const eventId = await rawPoll(alice(), roomId, { showVoters: true })
      await rawVote(alice(), roomId, eventId, ['1'])
      await rawVote(erased, roomId, eventId, ['1'])
      expect((await result(alice(), roomId, eventId)).answers[0]?.names).toEqual(['Alva Ampersand', 'Erika Eastbrook'])

      const outcome = await messagingErasureHook.erase({ tenantId: `proof-${h.server}`, subjectId: erased.id, db: null })
      expect(outcome).toMatchObject({ status: 'erased', counts: { matrix_accounts: 1 } })
      // The identity account stays until an operator removes it; the names read before are forgotten here
      // (the app keeps them for up to 5 minutes).
      expect(h.people.get(erased.username)?.lastName).toBe('Eastbrook')
      __resetSenderNamesForTests()

      const answer = await call(route.result, 'GET', alice(), { roomId, eventId })
      const data = answer.body.data as PollResult
      expect([data.voters, data.answers[0]?.votes, data.answers[0]?.names, data.answers[0]?.unnamed]).toEqual([2, 2, ['Alva Ampersand'], 1])
      for (const secret of namesAndIdsOf(erased)) expect(answer.text.includes(secret), `the answer holds ${secret}`).toBe(false)
    })
  })

  // One room with a message, a poll and more votes than one page of relations and than the first sync looks
  // at. Built by the first case that asks for it.
  const VOTES_EACH = 130
  const TOTAL_VOTES = 4 * VOTES_EACH + 4
  let heavyRoom: Promise<{ roomId: string; said: string; pollId: string }> | undefined

  function heavy() {
    heavyRoom ??= (async () => {
      const { bob, carol, dave } = cast()
      const voters = [alice(), bob, carol, dave]
      const roomId = await room('many votes', ...voters)
      const said = await message(alice(), roomId, 'before the votes')
      const pollId = await rawPoll(alice(), roomId)
      const started = performance.now()
      await Promise.all(voters.map(async (voter) => {
        for (let i = 0; i < VOTES_EACH; i++) {
          await send(voter, roomId, POLL_RESPONSE, { 'm.relates_to': reference(pollId), [POLL_RESPONSE]: { answers: [String((i % 2) + 1)] } })
        }
      }))
      // The newest vote of each: three for Monday, one for Tuesday.
      for (const [i, voter] of voters.entries()) await rawVote(voter, roomId, pollId, [i === 3 ? '2' : '1'])
      note(`${TOTAL_VOTES} votes sent in ${Math.round((performance.now() - started) / 1000)} s`)
      return { roomId, said, pollId }
    })()
    return heavyRoom
  }

  describe('more than 300 and more than 500 votes', () => {
    it('after more than 300 votes: the first sync is accepted and holds no vote; what else it holds is measured', async () => {
      const { roomId, said, pollId } = await heavy()
      const { sync, timeline } = await firstSync(cast().bob)
      const synced = sync.rooms.find((r) => r.roomId === roomId)
      const raw = timeline(roomId)
      const ids = synced?.events.map((e) => e.eventId) ?? []
      note(`first sync after ${TOTAL_VOTES} votes: ${raw?.events?.length ?? 0} raw events, limited ${String(raw?.limited)}, ${ids.length} entries, message ${ids.includes(said) ? 'present' : 'ABSENT'}, poll ${ids.includes(pollId) ? 'present' : 'ABSENT'}`)
      expect(sync.countsDegraded).toBeUndefined()
      expect((raw?.events ?? []).filter((e) => e.type === POLL_RESPONSE)).toEqual([])
    })

    it('after more than 300 votes: the history route returns the message and the poll', async () => {
      const { roomId, said, pollId } = await heavy()
      const ids = (await history(cast().bob, roomId)).map((m) => m.eventId)
      expect(ids.sort()).toEqual([said, pollId].sort())
    })

    it('getPoll reads more than 500 votes, over more than one page (unit poll-backend)', async () => {
      needs('poll-backend')
      const { roomId, pollId } = await heavy()
      const chatToken = await token(cast().bob)
      requests.length = 0
      const data = await (getMatrixClient() as unknown as Required<PollClient>).getPoll(chatToken, roomId, pollId)
      const pages = requests.filter((r) => r.includes('/relations/'))
      expect(data?.votes).toHaveLength(TOTAL_VOTES)
      expect(pages.length).toBeGreaterThanOrEqual(2)
      expect(new URL(pages[1] ?? 'http://localhost').searchParams.get('from')).toBeTruthy()
    })

    it('a result over more than 500 votes counts each voter once, by the newest vote (unit poll-result)', async () => {
      needs('poll-backend', 'poll-result')
      const { roomId, pollId } = await heavy()
      const started = performance.now()
      const shown = await result(cast().bob, roomId, pollId)
      note(`result route over ${TOTAL_VOTES} votes: ${Math.round(performance.now() - started)} ms`)
      expect([counts(shown), shown.voters, shown.mine]).toEqual([[3, 1], 4, ['1']])

      const data = await (getMatrixClient() as unknown as Required<PollClient>).getPoll(await token(cast().bob), roomId, pollId)
      const { buildPollResult } = (await pollFiles[RESULT_MODULE]!()) as {
        buildPollResult: (data: PollData, viewerId: string, roomId: string) => Promise<PollResult>
      }
      expect(await buildPollResult(data!, cast().bob.userId, roomId)).toEqual(shown)
    })

    it('the filtered first sync answers within the 4 second cap of the unread badge', async () => {
      await heavy()
      const times: number[] = []
      let rooms = 0
      for (let run = 0; run < 3; run++) {
        const chatToken = await freshToken(cast().bob)
        const started = performance.now()
        const sync = await getMatrixClient().sync(chatToken)
        times.push(Math.round(performance.now() - started))
        rooms = sync.rooms.length
        expect(sync.countsDegraded).toBeUndefined()
      }
      note(`filtered first sync with unread counts, ${rooms} rooms: ${times.join(', ')} ms (cap 4000)`)
      expect(Math.max(...times)).toBeLessThan(4000)
    })
  })
})

// ── a few calls with the shipped limits ──────────────────────────────────────

describe('chat polls on a real chat server, shipped limits', () => {
  beforeEach(() => {
    h.server = 'shipped'
  })

  it('shipped: sign-in, the first sync and the history work', async () => {
    const one = account('s1', 'Sana', 'Silverlake')
    const two = account('s2', 'Sten', 'Stormway')
    const roomId = await room('shipped read', one, two)
    const said = await message(one, roomId, 'hello')
    const poll = await rawPoll(one, roomId)
    const synced = (await firstSync(two)).sync.rooms.find((r) => r.roomId === roomId)
    expect(synced?.events.map((e) => e.eventId)).toEqual([said, poll])
    expect((await history(two, roomId)).map((m) => m.eventId).sort()).toEqual([said, poll].sort())
  })

  it('shipped: the send limit of one account is in force', async () => {
    const eager = account('s3', 'Saga', 'Sandgate')
    const roomId = await room('shipped limit', eager)
    let sent = 0
    let answer: Answer
    do {
      answer = await attempt(eager, roomId, 'm.room.message', { msgtype: 'm.text', body: `message ${sent}` })
      sent++
    } while (answer.status === 200 && sent < 30)
    note(`shipped limits: request ${sent} of one account answered ${answer.status}`)
    expect([answer.status, answer.body.errcode]).toEqual([429, 'M_LIMIT_EXCEEDED'])
    expect(sent).toBeGreaterThan(2)
  })

  it('shipped: create, vote and read a result through the routes (units poll-result, poll-write)', async () => {
    needs('poll-backend', 'poll-result', 'poll-write')
    const one = account('s4', 'Sofie', 'Seaholm')
    const two = account('s5', 'Silas', 'Summerby')
    const roomId = await room('shipped vote', one, two)
    const eventId = await create(one, roomId)
    const voted = await vote(two, roomId, eventId, ['2'])
    expect(voted.status, voted.text).toBe(200)
    expect(counts(await result(one, roomId, eventId))).toEqual([0, 1])
  })

  it('shipped: a vote past the send limit answers 429 rate_limited (unit poll-write)', async () => {
    needs('poll-backend', 'poll-result', 'poll-write')
    const eager = account('s6', 'Svea', 'Stonebridge')
    const roomId = await room('shipped vote limit', eager)
    const eventId = await create(eager, roomId)
    let votes = 0
    let answer: RouteAnswer
    do {
      answer = await vote(eager, roomId, eventId, [String((votes % 2) + 1)])
      votes++
    } while (answer.status === 200 && votes < 30)
    note(`shipped limits: vote ${votes} of one account answered ${answer.status}`)
    expect([answer.status, answer.body.error]).toEqual([429, 'rate_limited'])
  })
})
