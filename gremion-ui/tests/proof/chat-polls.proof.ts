// TEMPORARY, never merged: the chat polls, and after them the files in the chat, against a real chat server.
//
// The chat client, buildPollResult, the route handlers, the sender names, the archive's power levels and
// the erasure hook are the app's own code. Replaced are only the web session (the route event), the tenant
// context (three tenants, one per chat server) and the identity lookup (keycloak-admin). No database: an
// archived room is made by writing the archive marker as the admin bot and calling the archive's own power
// level functions. For the end of a switched-off module, the two database calls of that step are stood in.
//
// Events that only set a case up are sent with a plain request of the client-server API, in the shape of
// MSC3381, so that a case needs no more of the feature than what it asserts. A route or method that is not
// built yet fails its case with the name of the missing part; nothing is skipped.
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID, sign } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { setTimeout as pause } from 'node:timers/promises'
import { crc32, deflateSync } from 'node:zlib'
import { isHttpError, type RequestEvent } from '@sveltejs/kit'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Role } from '$lib/auth/types'
import { evictMatrixToken, getMatrixClient, type MatrixMessage } from '$lib/server/messages/matrix-client'
import { getSynapseAdmin } from '$lib/server/messages/synapse-admin'
import { SEND_ID } from '$lib/server/messages/send-once'
import { applyReadOnlyPowerLevels, capturePrior, readPowerLevels, restorePowerLevels } from '$lib/server/messages/admin/archive-power-levels'
import { messagingErasureHook } from '$lib/server/messages/erasure'
import { __resetSenderNamesForTests } from '$lib/server/messages/sender-names'
import { POLL_END, POLL_RESPONSE, POLL_START } from '$lib/server/messages/polls/poll-events'
import { fileContent } from '$lib/server/messages/files/file-content'
import type { MessageFile } from '$lib/server/messages/files/file-events'
import { cleanFileName } from '$lib/server/messages/files/file-name'
import { readReceipt } from '$lib/server/messages/files/file-receipt'
import { messagingKarenz } from '$lib/server/messages/karenz'
import type { KarenzContext } from '$lib/server/module-karenz/participants'
import type { KarenzItemRow } from '$lib/server/module-karenz/store'

interface Person {
  id: string
  username: string
  firstName: string
  lastName: string
}

const h = vi.hoisted(() => ({
  server: 'raised' as 'raised' | 'shipped' | 'small',
  people: new Map<string, { id: string; username: string; firstName: string; lastName: string }>(),
  // The sign-in ids the erasure reports know: there is no database, so a case writes the id here.
  erased: new Set<string>(),
  // Set by the one case of the end of a switched-off module, which has no database for these two calls.
  karenz: null as null | { audit: string[] }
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

// No database here: whatever still asks one is refused when it asks, not when it takes the client.
vi.mock('$lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDb: () => () => Promise.reject(new Error('no database in this proof'))
}))

vi.mock('$lib/server/erasure/erased-people', () => ({
  erasedSubjects: async (_db: unknown, _tenantId: string, ids: readonly string[]) => new Set(ids.filter((id) => h.erased.has(id)))
}))

vi.mock('$lib/server/governance/provisioning/ledger', async (importOriginal) => {
  const ledger = await importOriginal<typeof import('$lib/server/governance/provisioning/ledger')>()
  return {
    ...ledger,
    resourceHeldByAnotherUnit: async (...args: Parameters<typeof ledger.resourceHeldByAnotherUnit>) =>
      h.karenz ? false : ledger.resourceHeldByAnotherUnit(...args)
  }
})

vi.mock('$lib/server/audit-db', async (importOriginal) => {
  const audit = await importOriginal<typeof import('$lib/server/audit-db')>()
  return {
    ...audit,
    writeAuditEntry: async (...args: Parameters<typeof audit.writeAuditEntry>) => {
      if (!h.karenz) return audit.writeAuditEntry(...args)
      h.karenz.audit.push(String(args[0].newValue))
    }
  }
})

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
/** The ids of the messages of a room that carry this key, read from the chat server itself. */
async function keyed(as: Account, roomId: string, key: string): Promise<string[]> {
  const filter = encodeURIComponent(JSON.stringify({ types: ['m.room.message'] }))
  const answer = await ok(await token(as), 'GET', `${room_(roomId)}/messages?dir=b&limit=100&filter=${filter}`)
  return (answer.chunk as RawEvent[]).filter((e) => e.content[SEND_ID] === key).map((e) => e.event_id)
}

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
  end: '[roomId]/polls/[eventId]/end/+server.ts',
  media: '[roomId]/media/+server.ts',
  files: '[roomId]/files/+server.ts',
  file: '[roomId]/messages/[eventId]/files/[index]/+server.ts'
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
  expect(answer.status, `POST of a poll: ${answer.text}`).toBeOneOf([200, 201])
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

    /** Reads history pages from where a sync was cut off until an entry the reader had before comes. */
    async function readGap(reader: Account, roomId: string, from: string, known: string) {
      const found: string[] = []
      let at: string | undefined = from
      let pages = 0
      while (at && pages < 10) {
        const page: { messages: MatrixMessage[]; end?: string } = await historyPage(reader, roomId, at)
        pages++
        const ids = page.messages.map((m) => m.eventId)
        found.push(...ids)
        if (ids.includes(known)) break
        at = page.end
      }
      return { found: found.filter((id) => id !== known), pages }
    }

    it('away during 75 messages: a running sync says where it was cut off, and the history from there gives exactly the rest', async () => {
      const { bob } = cast()
      const roomId = await room('away running', alice(), bob)
      const known = await message(alice(), roomId, 'seen before')
      const chatToken = await freshToken(bob)
      const since = (await getMatrixClient().sync(chatToken)).nextBatch
      const missed: string[] = []
      for (let i = 0; i < 75; i++) missed.push(await message(alice(), roomId, `while away ${i}`))

      const synced = (await getMatrixClient().sync(chatToken, since)).rooms.find((r) => r.roomId === roomId)
      const inBatch = synced?.events.map((e) => e.eventId) ?? []
      expect(synced?.cutOffAt, 'the running sync names the place').toBeTruthy()
      const { found, pages } = await readGap(bob, roomId, String(synced?.cutOffAt), known)
      note(`away during 75 messages: ${inBatch.length} in the batch, ${found.length} from ${pages} page(s) of the history`)
      expect(inBatch.length).toBeLessThan(75)
      expect([...found, ...inBatch].toSorted(), 'every message once, none missing').toEqual(missed.toSorted())
    })

    it('opened again after 45 messages: the first sync says where it was cut off, and the history from there gives the rest', async () => {
      const { bob } = cast()
      const roomId = await room('away reload', alice(), bob)
      const known = await message(alice(), roomId, 'seen before')
      const missed: string[] = []
      for (let i = 0; i < 45; i++) missed.push(await message(alice(), roomId, `while away ${i}`))

      const synced = (await firstSync(bob)).sync.rooms.find((r) => r.roomId === roomId)
      const inBatch = synced?.events.map((e) => e.eventId) ?? []
      expect(synced?.cutOffAt, 'the first sync names the place').toBeTruthy()
      const { found, pages } = await readGap(bob, roomId, String(synced?.cutOffAt), known)
      note(`opened again after 45 messages: ${inBatch.length} in the batch, ${found.length} from ${pages} page(s) of the history`)
      expect([...found, ...inBatch].toSorted(), 'every message once, none missing').toEqual(missed.toSorted())
    })

    it('a running sync that holds everything names no place; what 60 votes do to it is measured', async () => {
      const { bob } = cast()
      const roomId = await room('away short', alice(), bob)
      const poll = await rawPoll(alice(), roomId)
      const chatToken = await freshToken(bob)
      const since = (await getMatrixClient().sync(chatToken)).nextBatch
      const missed: string[] = []
      for (let i = 0; i < 5; i++) missed.push(await message(alice(), roomId, `short ${i}`))
      const first = await getMatrixClient().sync(chatToken, since)
      const short = first.rooms.find((r) => r.roomId === roomId)
      expect(short?.events.map((e) => e.eventId)).toEqual(missed)
      expect(short?.cutOffAt, 'nothing was cut off').toBeUndefined()

      for (let i = 0; i < 60; i++) await rawVote(alice(), roomId, poll, [String((i % 2) + 1)])
      const votes = (await getMatrixClient().sync(chatToken, first.nextBatch)).rooms.find((r) => r.roomId === roomId)
      note(`60 votes while away: ${votes?.events.length ?? 0} entries, cut off ${votes?.cutOffAt ? 'yes' : 'no'}, poll updates ${votes?.pollUpdates.length ?? 0}`)
      expect(votes?.pollUpdates).toEqual([poll])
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

    it('delete: an ended poll leaves no question, no answer and no count in the chat server', async () => {
      const { bob } = cast()
      const roomId = await room('delete ended', alice(), bob)
      const words = ['Quokka question', 'Answer Aardvark', 'Answer Beluga']
      const eventId = await create(alice(), roomId, { question: words[0], answers: words.slice(1) })
      for (const [voter, choice] of [[alice(), '1'], [bob, '2']] as const) {
        const shown = await result(voter, roomId, eventId)
        const voted = await vote(voter, roomId, eventId, [shown.answers[Number(choice) - 1]!.id])
        expect(voted.status, voted.text).toBe(200)
      }
      const ended = await end(alice(), roomId, eventId)
      expect(ended.status, ended.text).toBe(200)

      const stored = async () => (await ok(adminToken(), 'GET', `${room_(roomId)}/messages?dir=b&limit=100`)).chunk as RawEvent[]
      const holding = (events: RawEvent[]) => events.filter((e) => words.some((word) => JSON.stringify(e).includes(word))).map((e) => e.type)
      const before = holding(await stored())
      expect(before, 'before the deletion the words stand in the start and in the end').toEqual(expect.arrayContaining([POLL_START, POLL_END]))

      const own = await call(route.message, 'DELETE', alice(), { roomId, eventId })
      expect(own.status, own.text).toBe(200)
      const after = await stored()
      expect(holding(after), `events that still hold a word of the poll: ${JSON.stringify(after.map((e) => [e.type, Object.keys(e.content)]))}`).toEqual([])
      const ends = after.filter((e) => e.type === POLL_END)
      expect(ends.map((e) => Object.keys(e.content)), 'the end is emptied').toEqual([[]])
      note(`deleted ended poll: ${after.filter((e) => e.type === POLL_RESPONSE).length} votes stay, with answer numbers only`)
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
        // A refusal (403) is as good as no poll; any other failure fails the case.
        .catch((err: unknown) => (String(err).includes('→ 403:') ? 'refused' : Promise.reject(err)))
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

    it('an erased account: its messages stay readable for a member who joins later, and nothing names it', async () => {
      const erased = account('gone', 'Gerda', 'Gladwell')
      const later = account('later', 'Lena', 'Lakeland')
      const roomId = await room('erasure and content', alice(), erased)
      const said = await message(erased, roomId, 'the text stays')
      const outcome = await messagingErasureHook.erase({ tenantId: `proof-${h.server}`, subjectId: erased.id, db: null })
      expect(outcome).toMatchObject({ status: 'erased' })

      // First by the switched-off chat account alone, then also by the report of the erasure.
      await token(later)
      await getSynapseAdmin().forceJoinRoom(roomId, later.userId)
      for (const reported of [false, true]) {
        if (reported) h.erased.add(erased.id)
        __resetSenderNamesForTests()
        for (const reader of [alice(), later]) {
          const answer = await call(route.history, 'GET', reader, { roomId })
          const shown = (answer.body.data as { messages: MatrixMessage[] }).messages.find((m) => m.eventId === said)
          expect(shown?.body, `the message as ${reader.firstName} reads it: ${answer.text}`).toBe('the text stays')
          for (const secret of namesAndIdsOf(erased)) expect(answer.text.includes(secret), `the answer for ${reader.firstName} holds ${secret}`).toBe(false)
        }
      }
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

    // The last case of this room: the ones above expect one message in it.
    it('a send with a key looks through this room for a person with few messages, and its repeat is found', async () => {
      const { roomId } = await heavy()
      const chatToken = await token(cast().dave)
      const key = randomUUID()
      const content = { msgtype: 'm.text', body: 'with a key' }
      const times: number[] = []
      const ids: string[] = []
      for (let run = 0; run < 2; run++) {
        const started = performance.now()
        ids.push(await getMatrixClient().sendMessage(chatToken, roomId, content, key))
        times.push(Math.round(performance.now() - started))
      }
      note(`send with a key in a room with ${TOTAL_VOTES} votes: first ${times[0]} ms, repeat ${times[1]} ms`)
      expect(ids[1], `the first send answered ${ids[0]}, the repeat ${ids[1]}`).toBe(ids[0])
      expect(await keyed(cast().dave, roomId, key)).toEqual([ids[0]])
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

// ── files in the chat ────────────────────────────────────────────────────────
//
// The upload, send, read, discard and delete routes, the room deletion of the admin client and the end of the
// Karenz are the app's own code. The chat server, its media store and its database are only looked at, to see
// what is really there.

// The key of the upload receipts, made for this run.
process.env.AUTH_SECRET ||= randomBytes(32).toString('hex')

// The ETag every file is answered with, and server names and media ids that hold nothing.
const ETAG = '"chat-file-1"'
const FOREIGN = 'mxc://elsewhere.proof.test/proofNoSuchMedia123456'
const madeUp = () => `mxc://${setting(settingName('SERVER_NAME'))}/proofNoSuchMedia123456`

/** A route with its real request and answer: bytes and headers, which call() does not keep. */
async function invoke(
  file: string, method: 'GET' | 'POST', as: Account, params: Record<string, string>,
  { headers = {}, body, query = '' }: { headers?: Record<string, string>; body?: Uint8Array<ArrayBuffer>; query?: string } = {}
): Promise<Response> {
  const load = routeFiles[ROUTES + file]
  if (!load) throw new Error(`NOT BUILT on this branch: route ${file}`)
  const handler = ((await load()) as Record<string, ((event: RequestEvent) => Promise<Response>) | undefined>)[method]
  if (!handler) throw new Error(`NOT BUILT on this branch: ${method} of route ${file}`)
  const path = file.replace('+server.ts', '').replace(/\[(\w+)\]/g, (_, key: string) => encodeURIComponent(params[key] ?? ''))
  const url = `http://localhost/api/messages/rooms/${path}${query}`
  const event = {
    locals: {
      user: { id: as.id, roles: [Role.Member], name: `${as.firstName} ${as.lastName}` },
      auth: async () => ({ accessToken: as.jwt })
    },
    params,
    url: new URL(url),
    request: new Request(url, { method, headers, ...(body ? { body } : {}) })
  } as unknown as RequestEvent
  try {
    return await handler(event)
  } catch (err) {
    if (!isHttpError(err)) throw err
    return Response.json(err.body, { status: err.status })
  }
}

/** The multipart body of an upload as a browser sends it, with its length. */
async function uploadBody(name: string, data: Uint8Array<ArrayBuffer>, fields: Record<string, string> = {}) {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  form.set('file', new Blob([data]), name)
  const encoded = new Response(form)
  const body = new Uint8Array(await encoded.arrayBuffer())
  return { body, headers: { 'Content-Type': encoded.headers.get('Content-Type') ?? '', 'Content-Length': String(body.byteLength) } }
}

async function sendUpload(as: Account, roomId: string, prepared: Awaited<ReturnType<typeof uploadBody>>) {
  const res = await invoke(route.media, 'POST', as, { roomId }, prepared)
  const answer = (await res.json()) as { error?: string; data?: { receipt: string; name: string; type: string; size: number } }
  return { status: res.status, error: answer.error, data: answer.data }
}

/** Uploads through the route and answers the receipt. */
async function uploaded(as: Account, roomId: string, name: string, data: Uint8Array<ArrayBuffer>, fields?: Record<string, string>): Promise<string> {
  const answer = await sendUpload(as, roomId, await uploadBody(name, data, fields))
  expect(answer.status, `upload of ${name} (${data.byteLength} bytes): ${String(answer.error)}`).toBe(200)
  return answer.data!.receipt
}

/** What a receipt of the upload route holds, the address of the file in the chat server among it. */
function fileOf(as: Account, roomId: string, receipt: string) {
  const read = readReceipt(receipt, roomId, as.userId)
  if (!read) throw new Error('the receipt of the upload route is not one of this person for this room')
  return read.file
}

const post = (as: Account, roomId: string, receipts: string[], { text = '', sendId = randomUUID() as string, asFile = false } = {}) =>
  call(route.files, 'POST', as, { roomId }, { receipts, text, sendId, asFile })

async function posted(as: Account, roomId: string, receipts: string[], options?: Parameters<typeof post>[3]): Promise<string> {
  const answer = await post(as, roomId, receipts, options)
  expect(answer.status, `POST of the files: ${answer.text}`).toBe(200)
  return (answer.body.data as { eventId: string }).eventId
}

/** A file of a message through the route. */
async function fetchFile(as: Account, roomId: string, eventId: string, index = 0, headers: Record<string, string> = {}) {
  const res = await invoke(route.file, 'GET', as, { roomId, eventId, index: String(index) }, { headers })
  const bytes = Buffer.from(await res.arrayBuffer())
  const code = res.status >= 400 && bytes.length > 0 ? String((JSON.parse(bytes.toString('utf8')) as { error?: unknown }).error) : ''
  return { status: res.status, headers: res.headers, bytes, code }
}

async function historyPage(as: Account, roomId: string, from?: string) {
  const res = await invoke(route.history, 'GET', as, { roomId }, from ? { query: `?from=${encodeURIComponent(from)}` } : {})
  expect(res.status, 'GET of a page of the history').toBe(200)
  return ((await res.json()) as { data: { messages: MatrixMessage[]; end?: string } }).data
}

// ── looking at the chat server ───────────────────────────────────────────────

const adminToken = () => setting(settingName('ADMIN_TOKEN'))
const mediaPath = (mxc: string) => mxc.slice('mxc://'.length)

/** A download from the chat server itself, by default as the service account: what is really there. */
async function direct(mxc: string, headers: Record<string, string> = {}) {
  const started = performance.now()
  const ms = () => Math.round(performance.now() - started)
  try {
    const res = await realFetch(`${setting(settingName('MATRIX_URL'))}/_matrix/client/v1/media/download/${mediaPath(mxc)}`, {
      headers: { Authorization: `Bearer ${adminToken()}`, 'Accept-Encoding': 'identity', ...headers },
      signal: AbortSignal.timeout(60_000)
    })
    const bytes = Buffer.from(await res.arrayBuffer())
    let errcode = ''
    if (!res.ok) errcode = /"errcode":\s*"([A-Z_]+)"/.exec(bytes.toString('utf8'))?.[1] ?? 'no errcode'
    return { status: res.status, errcode, headers: res.headers, bytes, ms: ms() }
  } catch (err) {
    return { status: 0, errcode: `no answer (${(err as Error).name})`, headers: new Headers(), bytes: Buffer.alloc(0), ms: ms() }
  }
}

/** The admin API on one file of the chat server. */
const adminMedia = (method: 'GET' | 'DELETE', mxc: string) => cs(adminToken(), method, `/_synapse/admin/v1/media/${mediaPath(mxc)}`)

/** A command inside a container of the chat server under test. */
function inContainer(which: 'MATRIX' | 'DB', ...command: string[]): string {
  return execFileSync('docker', ['exec', setting(settingName(`${which}_CONTAINER`)), ...command], { encoding: 'utf8', timeout: 60_000 }).trim()
}

/** What the media store holds under one media id: the file and its smaller versions. */
function onDisk(mxc: string): string[] {
  const id = mxc.slice(mxc.lastIndexOf('/') + 1)
  const path = `*/${id.slice(0, 2)}/${id.slice(2, 4)}/${id.slice(4)}*`
  return inContainer('MATRIX', 'find', '/data/media_store', '-type', 'f', '-path', path).split('\n').filter(Boolean)
}

/** "there" or "gone", by the download and by the disk; anything in between says what was seen. */
async function stateOf(mxc: string): Promise<string> {
  const { status } = await direct(mxc)
  const files = onDisk(mxc).length
  if (status === 200 && files > 0) return 'there'
  if (status === 404 && files === 0) return 'gone'
  return `download ${status}, ${files} file(s) on disk`
}

async function statesOf(files: Record<string, string>): Promise<Record<string, string>> {
  const states: Record<string, string> = {}
  for (const [label, mxc] of Object.entries(files)) states[label] = await stateOf(mxc)
  return states
}

const all = (files: Record<string, string>, state: string) => Object.fromEntries(Object.keys(files).map((label) => [label, state]))

/** For the first line of a failure, which the summary of the job keeps: what is not as expected. */
const wrong = (seen: Record<string, string>, expected: Record<string, string>) =>
  Object.entries(seen).filter(([label, state]) => state !== expected[label]).map(([label, state]) => `${label}: ${state}`).join(', ')

// ── bytes that are what they say ─────────────────────────────────────────────

function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const check = Buffer.alloc(4)
  check.writeUInt32BE(crc32(typed))
  return Buffer.concat([head, typed, check])
}

/** A real picture of 64 by 64 points of noise, so that no two are alike. */
function png(): Buffer<ArrayBuffer> {
  const header = Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 2, 0, 0, 0])
  const rows = Buffer.concat(Array.from({ length: 64 }, () => Buffer.concat([Buffer.from([0]), randomBytes(64 * 3)])))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))
  ])
}

function pdf(size: number): Buffer<ArrayBuffer> {
  const start = Buffer.from('%PDF-1.7\n')
  return Buffer.concat([start, randomBytes(size - start.length)])
}

/** A ZIP of stored entries with its directory, enough for a Word document. */
function docx(): Buffer<ArrayBuffer> {
  const entries = [['[Content_Types].xml', '<Types/>'], ['word/document.xml', `<document>${RUN}</document>`]] as const
  const local: Buffer[] = []
  const directory: Buffer[] = []
  let at = 0
  for (const [name, text] of entries) {
    const [file, data] = [Buffer.from(name), Buffer.from(text)]
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt32LE(crc32(data), 14)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(file.length, 26)
    const listed = Buffer.alloc(46)
    listed.writeUInt32LE(0x02014b50, 0)
    listed.writeUInt16LE(20, 4)
    listed.writeUInt16LE(20, 6)
    listed.writeUInt32LE(crc32(data), 16)
    listed.writeUInt32LE(data.length, 20)
    listed.writeUInt32LE(data.length, 24)
    listed.writeUInt16LE(file.length, 28)
    listed.writeUInt32LE(at, 42)
    local.push(head, file, data)
    directory.push(listed, file)
    at += head.length + file.length + data.length
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...local, list, end])
}

const filesOf = (messages: MatrixMessage[] | undefined, eventId: string): MessageFile[] | undefined =>
  messages?.find((m) => m.eventId === eventId)?.files
const syncedEvents = async (as: Account, roomId: string) => (await firstSync(as)).sync.rooms.find((r) => r.roomId === roomId)?.events
const mb = (bytes: number) => Math.round(bytes / 1_000_000)

describe('files in the chat on a real chat server, limits raised', () => {
  let people: Record<'alice' | 'bob' | 'mallory', Account> | undefined
  function cast() {
    people ??= {
      alice: account('f-alice', 'Ada', 'Ashcombe'),
      bob: account('f-bob', 'Bela', 'Birchfield'),
      mallory: account('f-mallory', 'Mika', 'Marlstone')
    }
    return people
  }

  beforeEach(() => {
    h.server = 'raised'
  })

  describe('sending (units chat-files-read, chat-files-send)', () => {
    it('one photo is accepted and read back through the history, the sync and the route', async () => {
      const { alice, bob } = cast()
      const roomId = await room('one photo', alice, bob)
      const data = png()
      const eventId = await posted(alice, roomId, [await uploaded(alice, roomId, 'holiday.png', data, { width: '64', height: '64' })])

      const expected = [{ name: 'holiday.png', type: 'image/png', view: 'image', size: data.length, width: 64, height: 64 }]
      const listed = filesOf(await history(bob, roomId), eventId)
      expect(listed, `the history gives ${JSON.stringify(listed)}`).toEqual(expected)
      const synced = filesOf(await syncedEvents(bob, roomId), eventId)
      expect(synced, `the first sync gives ${JSON.stringify(synced)}`).toEqual(expected)
      const shown = await fetchFile(bob, roomId, eventId)
      expect([shown.status, shown.code, shown.bytes.equals(data)], `GET of the photo: ${shown.status} ${shown.code}, ${shown.bytes.length} bytes`).toEqual([200, '', true])
    })

    it('twenty files with long names are one message, read back in order and unchanged', async () => {
      const { alice, bob } = cast()
      const roomId = await room('twenty files', alice, bob)
      const raw = Array.from({ length: 20 }, (_, i) => `${String(i).padStart(2, '0')}-${'a long name '.repeat(14)}.png`)
      const data = raw.map(() => png())
      const receipts: string[] = []
      for (const [i, name] of raw.entries()) receipts.push(await uploaded(alice, roomId, name, data[i]!))
      const eventId = await posted(alice, roomId, receipts, { text: 'all twenty' })

      const names = raw.map((name) => cleanFileName(name, 'image/png'))
      expect(names.map((name) => [name.length, name.slice(0, 2)]).at(-1)).toEqual([120, '19'])
      const listed = await history(bob, roomId)
      expect(listed.find((m) => m.eventId === eventId)?.body).toBe('all twenty')
      const inOrder = (files: MessageFile[] | undefined) => `${files?.length ?? 'no'} files: ${files?.map((f) => f.name.slice(0, 2)).join(' ')}`
      const historyFiles = filesOf(listed, eventId)
      expect(historyFiles?.map((f) => f.name), `the history gives ${inOrder(historyFiles)}`).toEqual(names)
      const historyUrl = lastRequest('/messages?dir=b')
      const syncFiles = filesOf(await syncedEvents(bob, roomId), eventId)
      expect(syncFiles?.map((f) => f.name), `the first sync gives ${inOrder(syncFiles)}`).toEqual(names)

      const chatToken = await token(bob)
      const stored = (await ok(chatToken, 'GET', `${room_(roomId)}/event/${encodeURIComponent(eventId)}`)).content as Record<string, unknown>
      const inHistory = ((await ok(chatToken, 'GET', historyUrl.pathname + historyUrl.search)).chunk as RawEvent[]).find((e) => e.event_id === eventId)
      const inSync = (await firstSync(bob)).timeline(roomId)?.events?.find((e) => e.event_id === eventId)
      expect((stored['org.gremion.message.files'] as { items: unknown[] }).items).toHaveLength(20)
      expect(inHistory?.content, `the history gets ${inHistory ? 'another content' : 'no such event'} than the stored one`).toEqual(stored)
      expect(inSync?.content, `the sync gets ${inSync ? 'another content' : 'no such event'} than the stored one`).toEqual(stored)

      for (const index of [0, 19]) {
        const shown = await fetchFile(bob, roomId, eventId, index)
        expect([index, shown.status, shown.bytes.equals(data[index]!)], `file ${index}: ${shown.status} ${shown.code}, ${shown.bytes.length} bytes`).toEqual([index, 200, true])
      }
    })

    it('a group of photos is one unread entry', async () => {
      const { alice, bob } = cast()
      const roomId = await room('unread files', alice, bob)
      const receipts: string[] = []
      for (const name of ['a.png', 'b.png', 'c.png']) receipts.push(await uploaded(alice, roomId, name, png()))
      await posted(alice, roomId, receipts)

      const byClient = (await getMatrixClient().unreadMessageCountsByRoom(await freshToken(bob))).get(roomId)
      const bySync = (await getMatrixClient().sync(await freshToken(bob))).rooms.find((r) => r.roomId === roomId)?.unreadCount
      expect([byClient, bySync], `unread by the room list ${byClient}, by the sync ${bySync}`).toEqual([1, 1])
    })

    it('a repeated send id gives one message, also after the chat token was renewed', async () => {
      const { alice, bob } = cast()
      const roomId = await room('send id', alice, bob)
      const receipts = [await uploaded(alice, roomId, 'once.png', png())]
      const sendId = randomUUID()
      const first = await posted(alice, roomId, receipts, { sendId })
      const repeated = await posted(alice, roomId, receipts, { sendId })
      const before = await token(alice)
      const after = await freshToken(alice)
      expect(after === before, 'the chat token is the same').toBe(false)
      const renewed = await posted(alice, roomId, receipts, { sendId })

      const messages = (await history(bob, roomId)).filter((m) => m.files).length
      expect(
        { sameToken: repeated === first, renewedToken: renewed === first, messages },
        `the send answered ${first}, the repeat ${repeated}, the repeat after a new token ${renewed}; the room holds ${messages} message(s)`
      ).toEqual({ sameToken: true, renewedToken: true, messages: 1 })
    })

    // The sign-in of the namespaced identity mode: tokens the admin API makes, which belong to no device.
    it('a repeat under another token without a device gives one message', async () => {
      const { alice, bob } = cast()
      const roomId = await room('tokens without a device', alice, bob)
      const validUntilMs = Date.now() + 3_600_000
      const tokens = [
        await getSynapseAdmin().getUserLoginToken(alice.username, { validUntilMs }),
        await getSynapseAdmin().getUserLoginToken(alice.username, { validUntilMs })
      ]
      const who = await Promise.all(tokens.map((t) => ok(t, 'GET', '/_matrix/client/v3/account/whoami')))
      expect(tokens[0] === tokens[1], 'both sign-ins gave the same token').toBe(false)
      expect(who.map((w) => [w.user_id, w.device_id ?? null])).toEqual([[alice.userId, null], [alice.userId, null]])

      const key = randomUUID()
      const content = { msgtype: 'm.text', body: 'sent once' }
      const ids: string[] = []
      for (const chatToken of tokens) ids.push(await getMatrixClient().sendMessage(chatToken, roomId, content, key))
      expect(ids[1], `the first token answered ${ids[0]}, the second ${ids[1]}`).toBe(ids[0])
      expect(await keyed(bob, roomId, key)).toEqual([ids[0]])
    })

    it('another text under an old send id is a message of its own', async () => {
      const { alice, bob } = cast()
      const roomId = await room('another text', alice, bob)
      const receipts = [await uploaded(alice, roomId, 'text.png', png())]
      const sendId = randomUUID()
      const ids = [
        await posted(alice, roomId, receipts, { sendId, text: 'first text' }),
        await posted(alice, roomId, receipts, { sendId, text: 'second text' })
      ]
      await freshToken(alice)
      ids.push(await posted(alice, roomId, receipts, { sendId, text: 'third text' }))
      const said = (await history(bob, roomId)).filter((m) => m.files).map((m) => m.body)
      expect(new Set(ids).size, `the three sends answered ${ids.join(', ')}`).toBe(3)
      expect(said.sort()).toEqual(['first text', 'second text', 'third text'])
    })

    it('a Word file and a PDF come back byte for byte, with the type and disposition of the route', async () => {
      const { alice, bob } = cast()
      const roomId = await room('documents', alice, bob)
      const files = [
        { name: 'Protokoll März (v2).docx', data: docx(), saved: 'Protokoll%20M%C3%A4rz%20%28v2%29.docx', type: 'application/octet-stream' },
        { name: 'Haushalt 2027.pdf', data: pdf(150_000), saved: 'Haushalt%202027.pdf', type: 'application/pdf' }
      ]
      for (const file of files) {
        const receipt = await uploaded(alice, roomId, file.name, file.data)
        const eventId = await posted(alice, roomId, [receipt], { asFile: true })
        expect(filesOf(await history(bob, roomId), eventId)?.map((f) => [f.name, f.view])).toEqual([[file.name, 'download']])

        const raw = await direct(fileOf(alice, roomId, receipt).mxc)
        note(`download of ${file.name} from the chat server: ${raw.status}, type ${raw.headers.get('Content-Type')}, length ${raw.headers.get('Content-Length')}, disposition ${raw.headers.get('Content-Disposition')}`)
        const shown = await fetchFile(bob, roomId, eventId)
        expect([shown.status, shown.code, shown.bytes.equals(file.data)], `GET of ${file.name}: ${shown.status} ${shown.code}, ${shown.bytes.length} bytes`).toEqual([200, '', true])
        const headers = ['Content-Type', 'Content-Disposition', 'X-Content-Type-Options', 'Content-Security-Policy', 'Content-Length'].map((k) => shown.headers.get(k))
        expect(headers, `headers of ${file.name}: ${headers.join(' | ')}`).toEqual(
          [file.type, `attachment; filename*=UTF-8''${file.saved}`, 'nosniff', "sandbox; default-src 'none'", String(file.data.length)]
        )
      }
    })

    it('an archived room refuses a message with a file', async () => {
      const { alice, bob } = cast()
      const roomId = await room('archived files', alice, bob)
      const receipt = await uploaded(alice, roomId, 'late.png', png())
      await archive(roomId)
      const answer = await post(alice, roomId, [receipt])
      expect([answer.status, answer.body.error], answer.text).toEqual([403, 'forbidden'])
    })
  })

  describe('reading (unit chat-files-read)', () => {
    it('a byte range answers the first bytes, the last bytes and what lies beyond the end', async () => {
      const { alice, bob } = cast()
      const roomId = await room('ranges', alice, bob)
      const data = pdf(300_000)
      const receipt = await uploaded(alice, roomId, 'ranges.pdf', data)
      const eventId = await posted(alice, roomId, [receipt], { asFile: true })

      const raw = await direct(fileOf(alice, roomId, receipt).mxc, { Range: 'bytes=0-99' })
      note(`a range request to the chat server itself: ${raw.status}, ${raw.bytes.length} bytes, length ${raw.headers.get('Content-Length')}, encoding ${raw.headers.get('Content-Encoding')}, accept-ranges ${raw.headers.get('Accept-Ranges')}`)

      const asked = ['bytes=0-99', 'bytes=-100', 'bytes=299990-300500', 'bytes=100000-', 'bytes=300000-']
      const expected = [
        [206, 'bytes 0-99/300000', data.subarray(0, 100)],
        [206, 'bytes 299900-299999/300000', data.subarray(299_900)],
        [206, 'bytes 299990-299999/300000', data.subarray(299_990)],
        [206, 'bytes 100000-299999/300000', data.subarray(100_000)],
        [416, 'bytes */300000', data.subarray(0, 0)]
      ] as const
      const seen: string[] = []
      for (const [i, range] of asked.entries()) {
        const answer = await fetchFile(bob, roomId, eventId, 0, { Range: range })
        const bytes = answer.bytes.equals(expected[i]![2]) ? 'the right bytes' : `${answer.bytes.length} other bytes`
        seen.push(`${range}: ${answer.status} ${answer.headers.get('Content-Range')}, ${bytes}`)
      }
      const wanted = asked.map((range, i) => `${range}: ${expected[i]![0]} ${expected[i]![1]}, the right bytes`)
      expect(seen, `seen ${seen.filter((line, i) => line !== wanted[i]).join('; ')}`).toEqual(wanted)
    })

    /** A message of another client that names this address, and what the chat server and the route make of it. */
    async function named(mxc: string, title: string) {
      const { alice, bob } = cast()
      const roomId = await room(title, alice, bob)
      const eventId = await send(alice, roomId, 'm.room.message', { msgtype: 'm.file', body: 'named.pdf', url: mxc, info: { mimetype: 'application/pdf', size: 10 } })
      const raw = await direct(mxc)
      const admin = await adminMedia('GET', mxc)
      const seen = `the chat server answers a download ${raw.status} ${raw.errcode} after ${raw.ms} ms and the admin read ${admin.status} ${String(admin.body.errcode)}`
      note(`${title}: ${seen}`)
      const started = performance.now()
      const answer = await Promise.race([
        fetchFile(bob, roomId, eventId),
        pause(120_000, undefined, { ref: false }).then(() => Promise.reject(new Error(`the route gave no answer within 120 s; ${seen}`)))
      ])
      note(`${title}: the route answers ${answer.status} ${answer.code} after ${Math.round(performance.now() - started)} ms`)
      return { answer: [answer.status, answer.code], sentence: `the route answered ${answer.status} ${answer.code}; ${seen}` }
    }

    it('a media id that does not exist answers 404 file_gone', async () => {
      const { answer, sentence } = await named(madeUp(), 'unknown media id')
      expect(answer, sentence).toEqual([404, 'file_gone'])
    })

    it('an address of a foreign server name answers 404 file_gone', async () => {
      requests.length = 0
      const { answer, sentence } = await named(FOREIGN, 'foreign server name')
      expect(answer, sentence).toEqual([404, 'file_gone'])
      expect(requests.filter((r) => r.includes('/media/download/elsewhere.proof.test'))).toEqual([])
    })

    it('who is not in the room, and who is in another one, gets no file', async () => {
      const { alice, bob, mallory } = cast()
      const roomId = await room('files inside', alice, bob)
      const elsewhere = await room('files outside', mallory)
      const data = pdf(2_000)
      const eventId = await posted(alice, roomId, [await uploaded(alice, roomId, 'inside.pdf', data)], { asFile: true })
      expect((await fetchFile(bob, roomId, eventId)).status, 'a member reads it').toBe(200)

      const outsider = await fetchFile(mallory, roomId, eventId)
      expect([outsider.status, outsider.code], `an outsider is answered ${outsider.status} ${outsider.code}`).toEqual([403, 'forbidden'])
      const held = await fetchFile(mallory, roomId, eventId, 0, { 'If-None-Match': ETAG })
      expect([held.status, held.code], `an outsider that says it holds the file is answered ${held.status} ${held.code}`).toEqual([403, 'forbidden'])
      const viaOwnRoom = await fetchFile(mallory, elsewhere, eventId)
      expect([403, 404], `through the own room: ${viaOwnRoom.status} ${viaOwnRoom.code}`).toContain(viaOwnRoom.status)
      for (const answer of [outsider, held, viaOwnRoom]) expect(answer.bytes.includes(data.subarray(0, 8)), `answer ${answer.status} holds bytes of the file`).toBe(false)
    })
  })

  describe('removing (unit chat-files-storage)', () => {
    it('deleting a message removes its files and leaves the file of another sender it names', async () => {
      const { alice, bob } = cast()
      const roomId = await room('delete files', alice, bob)
      const own = [await uploaded(alice, roomId, 'first.png', png()), await uploaded(alice, roomId, 'second.png', png())]
      const theirs = await uploaded(bob, roomId, 'theirs.pdf', pdf(3_000))
      await posted(bob, roomId, [theirs], { asFile: true })
      // A message as another client can write it: two own files and the file of somebody else.
      const listed = [...own.map((receipt) => fileOf(alice, roomId, receipt)), fileOf(bob, roomId, theirs)]
      const eventId = await send(alice, roomId, 'm.room.message', fileContent(listed, 'three files', false))
      const files = { first: listed[0]!.mxc, second: listed[1]!.mxc, theirs: listed[2]!.mxc }
      const before = await statesOf(files)
      expect(before, `before the deletion ${wrong(before, all(files, 'there'))}`).toEqual(all(files, 'there'))

      const answer = await call(route.message, 'DELETE', alice, { roomId, eventId })
      expect(answer.status, answer.text).toBe(200)
      const after = await statesOf(files)
      const expected = { first: 'gone', second: 'gone', theirs: 'there' }
      expect(after, `after the deletion ${wrong(after, expected)}`).toEqual(expected)
    })

    it('the admin API says who uploaded a file and answers a removal with total 1', async () => {
      const { alice } = cast()
      const roomId = await room('removal answer', alice)
      const { mxc } = fileOf(alice, roomId, await uploaded(alice, roomId, 'removed.png', png()))

      const info = await adminMedia('GET', mxc)
      const removed = await adminMedia('DELETE', mxc)
      const again = await adminMedia('DELETE', mxc)
      note(`admin removal of one file: ${removed.status} ${JSON.stringify(removed.body).replaceAll(mxc.slice(mxc.lastIndexOf('/') + 1), '<id>')}; a second one: ${again.status} ${String(again.body.errcode)}`)
      const uploader = (info.body.media_info as { user_id?: unknown } | undefined)?.user_id
      expect([info.status, uploader], `the admin read answers ${info.status}, uploader ${String(uploader)}`).toEqual([200, alice.userId])
      expect([removed.status, removed.body.total], `the removal answered ${removed.status} ${JSON.stringify(removed.body)}`).toEqual([200, 1])
      expect(again.status, `a second removal answered ${again.status}`).toBe(404)
    })

    it('deleting a room removes every file of its messages, over more than one page', async () => {
      const { alice, bob } = cast()
      const roomId = await room('delete room', alice, bob)
      const elsewhere = await room('delete room, the other one', bob)
      const single = await uploaded(alice, roomId, 'single.png', png())
      const group: string[] = []
      for (const name of ['one.png', 'two.png', 'three.png']) group.push(await uploaded(alice, roomId, name, png()))
      const theirs = await uploaded(bob, roomId, 'theirs.pdf', pdf(3_000))
      const kept = await uploaded(bob, elsewhere, 'kept.pdf', pdf(3_000))
      await posted(alice, roomId, [single])
      await posted(alice, roomId, group)
      await posted(bob, roomId, [theirs], { asFile: true })
      // What can never be removed: an address nobody has, one of another server, the file of somebody else.
      const stray = { msgtype: 'm.file', body: 'stray.pdf', info: { mimetype: 'application/pdf' } }
      for (const url of [FOREIGN, fileOf(bob, elsewhere, kept).mxc]) await send(alice, roomId, 'm.room.message', { ...stray, url })
      // More messages than one page of the list of the room, so that the files above stand on the second one.
      for (let i = 0; i < 105; i++) await send(alice, roomId, 'm.room.message', { ...stray, url: madeUp() })

      const [first, second, third] = group.map((receipt) => fileOf(alice, roomId, receipt).mxc)
      const files = {
        single: fileOf(alice, roomId, single).mxc,
        'first of the group': first!,
        'second of the group': second!,
        'third of the group': third!,
        'of the other sender': fileOf(bob, roomId, theirs).mxc
      }
      const elsewhereFile = { 'named here, of another room': fileOf(bob, elsewhere, kept).mxc }
      const everything = { ...files, ...elsewhereFile }
      const before = await statesOf(everything)
      expect(before, `before the deletion ${wrong(before, all(everything, 'there'))}`).toEqual(all(everything, 'there'))

      requests.length = 0
      const failure = await getSynapseAdmin().deleteRoom(roomId).then(() => 'none', (err: unknown) => String(err))
      const pages = requests.filter((r) => r.includes('/messages?')).length
      const unknown = await adminMedia('GET', madeUp())
      note(`room deletion: ${pages} page(s) of its messages read, failure: ${failure}; the admin read of an unknown media id answers ${unknown.status} ${String(unknown.body.errcode)}`)
      const after = { failure, ...(await statesOf(everything)) }
      const expected = { failure: 'none', ...all(files, 'gone'), ...all(elsewhereFile, 'there') }
      expect(after, `after the deletion ${wrong(after, expected)}`).toEqual(expected)
      expect(pages, `the messages of the room were read in ${pages} page(s)`).toBeGreaterThanOrEqual(2)
      expect(await getSynapseAdmin().getRoomDetails(roomId), 'the room itself is still there').toBeNull()
    })

    it('an upload that was not sent is removed by its receipt', async () => {
      const { alice } = cast()
      const roomId = await room('discard', alice)
      const receipts = [await uploaded(alice, roomId, 'a.png', png()), await uploaded(alice, roomId, 'b.pdf', pdf(3_000))]
      const other = await uploaded(alice, roomId, 'c.png', png())
      const [a, b, c] = [...receipts, other].map((receipt) => fileOf(alice, roomId, receipt).mxc)
      const files = { a: a!, b: b!, c: c! }
      const before = await statesOf(files)
      expect(before, `before the removal ${wrong(before, all(files, 'there'))}`).toEqual(all(files, 'there'))

      const answer = await call(route.media, 'DELETE', alice, { roomId }, { receipts })
      expect([answer.status, answer.body.data], answer.text).toEqual([200, { failed: 0 }])
      const after = await statesOf(files)
      const expected = { a: 'gone', b: 'gone', c: 'there' }
      expect(after, `after the removal ${wrong(after, expected)}`).toEqual(expected)
    })

    it('the end of a switched-off chat module removes its rooms with their files', async () => {
      const { alice, bob } = cast()
      const roomId = await room('karenz', alice, bob)
      const single = await uploaded(alice, roomId, 'last.pdf', pdf(3_000))
      const group = [await uploaded(bob, roomId, 'x.png', png()), await uploaded(bob, roomId, 'y.png', png())]
      await posted(alice, roomId, [single], { asFile: true })
      await posted(bob, roomId, group)
      // As the switch-off leaves a room: archived for its unit. Then its item as the participant records it.
      await archive(roomId)
      const item: KarenzItemRow = {
        itemId: 'proof-item', karenzId: 'proof', kind: 'room', externalId: roomId, state: 'locked',
        payload: { unitId: 'proof-unit' }, detail: null, updatedAt: new Date()
      }
      const log: string[] = []
      const context = {
        log: (line: string) => log.push(line),
        items: {
          list: async () => [item],
          setState: async (_id: string, state: KarenzItemRow['state']) => { item.state = state }
        }
      } as unknown as KarenzContext
      const files = { single: fileOf(alice, roomId, single).mxc, x: fileOf(bob, roomId, group[0]!).mxc, y: fileOf(bob, roomId, group[1]!).mxc }
      const before = await statesOf(files)
      expect(before, `before the last day ${wrong(before, all(files, 'there'))}`).toEqual(all(files, 'there'))

      const audit: string[] = []
      h.karenz = { audit }
      const outcome = await messagingKarenz.finalize(context, { dryRun: false })
        .catch((err: unknown) => `${String(err)}: ${log.join('; ')}`)
        .finally(() => { h.karenz = null })
      expect(outcome, log.join('; ')).toEqual({ deleted: { rooms: 1 } })
      expect([item.state, audit], `the item is ${item.state}, audit entries ${audit.length}`).toEqual(['deleted', [`proof-unit:${roomId}:ok`]])
      const after = await statesOf(files)
      expect(after, `after the last day ${wrong(after, all(files, 'gone'))}`).toEqual(all(files, 'gone'))
      expect(await getSynapseAdmin().getRoomDetails(roomId), 'the room itself is still there').toBeNull()
    })
  })

  describe('limits and search', () => {
    it('the largest message with twenty files stays below the size limit of the chat server', async () => {
      const { alice, bob } = cast()
      const roomId = await room('largest event', alice, bob)
      // Names and a text of characters that take the most bytes the limits of characters allow.
      const raw = Array.from({ length: 20 }, (_, i) => `${String(i).padStart(2, '0')}-${'\u{1F600}'.repeat(150)}.png`)
      const receipts: string[] = []
      for (const name of raw) receipts.push(await uploaded(alice, roomId, name, png(), { width: '20000', height: '20000' }))
      const eventId = await posted(alice, roomId, receipts, { text: '中'.repeat(2000) })

      const event = await ok(await token(bob), 'GET', `${room_(roomId)}/event/${encodeURIComponent(eventId)}`)
      const tooLarge = await attempt(alice, roomId, 'm.room.message', { msgtype: 'm.text', body: 'x'.repeat(70_000) })
      note(`largest message with twenty files: content ${Buffer.byteLength(JSON.stringify(event.content))} bytes, event as a member reads it ${Buffer.byteLength(JSON.stringify(event))} bytes; a text of 70000 bytes answers ${tooLarge.status} ${String(tooLarge.body.errcode)}`)
      expect([tooLarge.status, tooLarge.body.errcode], 'the server has a size limit').toEqual([413, 'M_TOO_LARGE'])
      const listed = filesOf(await history(bob, roomId), eventId)
      expect(listed?.map((f) => f.name), `the history gives ${listed?.length ?? 'no'} files of the largest message`).toEqual(raw.map((name) => cleanFileName(name, 'image/png')))
    })

    it('search is refused, and new messages leave no row in the search table', async () => {
      const { alice, bob } = cast()
      const roomId = await room('search', alice, bob)
      for (const word of ['one', 'two', 'three']) await message(alice, roomId, `findable ${word} ${RUN}`)
      const answer = await cs(await token(bob), 'POST', '/_matrix/client/v3/search', { search_categories: { room_events: { search_term: 'findable' } } })
      const query = (sql: string) => inContainer('DB', 'psql', '-U', 'messaging', '-d', 'synapse', '-tAc', sql)
      const messages = query(`select count(*) from events where room_id = '${roomId}' and type = 'm.room.message'`)
      const indexed = query('select count(*) from event_search')
      note(`search: ${answer.status} ${String(answer.body.errcode)} "${String(answer.body.error)}"; rows in event_search: ${indexed}`)
      expect(answer.status, `search answered ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`).toBeOneOf([400, 403, 404, 501])
      expect([messages, indexed], `the database holds ${messages} message(s) of the room and ${indexed} row(s) in event_search`).toEqual(['3', '0'])
    })
  })

  describe('numbers', () => {
    it('one upload of 20 MB through the route', async () => {
      const { alice } = cast()
      const roomId = await room('large upload', alice)
      const prepared = await uploadBody('large.pdf', pdf(20_000_000))
      const started = performance.now()
      const answer = await sendUpload(alice, roomId, prepared)
      note(`one upload of 20 MB through the route: ${answer.status} after ${Math.round(performance.now() - started)} ms`)
      expect([answer.status, answer.error, answer.data?.size], `the route answered ${answer.status} ${answer.error ?? ''}`).toEqual([200, undefined, 20_000_000])
    })

    it('three uploads of 20 MB at once, with the memory of the process', async () => {
      const { alice } = cast()
      const roomId = await room('three uploads', alice)
      // Built before the first measurement: what the test holds is not counted as the route's.
      const prepared = [await uploadBody('1.pdf', pdf(20_000_000)), await uploadBody('2.pdf', pdf(20_000_000)), await uploadBody('3.pdf', pdf(20_000_000))]
      const before = process.memoryUsage().rss
      let peak = before
      const sample = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 10)
      const started = performance.now()
      const answers = await Promise.all(prepared.map((body) => sendUpload(alice, roomId, body))).finally(() => clearInterval(sample))
      note(`three uploads of 20 MB at once: ${Math.round(performance.now() - started)} ms; memory of the node process (test runner included) ${mb(before)} MB before, ${mb(peak)} MB at most while they ran, ${mb(process.resourceUsage().maxRSS * 1024)} MB at most since it started`)
      expect(answers.map((a) => [a.status, a.error]), `the route answered ${answers.map((a) => `${a.status} ${a.error ?? ''}`).join(', ')}`).toEqual([[200, undefined], [200, undefined], [200, undefined]])
    })

    it('the history of a room with 60 messages of 5 files each', async () => {
      const { alice, bob } = cast()
      const roomId = await room('sixty by five', alice, bob)
      const files = []
      for (const name of ['1.png', '2.png', '3.png', '4.png', '5.png']) files.push(fileOf(alice, roomId, await uploaded(alice, roomId, name, png())))
      const content = fileContent(files, 'five files', false)
      for (let i = 0; i < 60; i++) await send(alice, roomId, 'm.room.message', content)

      const messages: MatrixMessage[] = []
      const times: number[] = []
      let from: string | undefined
      while (messages.length < 60 && times.length < 5) {
        const started = performance.now()
        const page = await historyPage(bob, roomId, from)
        times.push(Math.round(performance.now() - started))
        messages.push(...page.messages)
        if (!page.end) break
        from = page.end
      }
      note(`history of 60 messages with 5 files each: ${times.length} page(s) in ${times.join(' + ')} ms`)
      const complete = messages.filter((m) => m.files?.length === 5).length
      expect([messages.length, complete], `${messages.length} messages loaded, ${complete} of them with 5 files`).toEqual([60, 60])
    })
  })
})

// ── the daily amount, on a server with a small one ───────────────────────────

describe('files in the chat on a real chat server, a small daily amount', () => {
  beforeEach(() => {
    h.server = 'small'
  })

  it('the daily amount of one account is enforced and the route answers upload_limit', async () => {
    const eager = account('d1', 'Dana', 'Dayfield')
    const other = account('d2', 'Dirk', 'Dewhurst')
    const roomId = await room('daily amount', eager, other)
    const configured = inContainer('MATRIX', 'grep', '-A3', '^media_upload_limits', '/data/homeserver.yaml').replaceAll('\n', ' ')

    const answers: string[] = []
    while (answers.length < 6) {
      const answer = await sendUpload(eager, roomId, await uploadBody(`part-${answers.length + 1}.pdf`, pdf(1_200_000)))
      answers.push(`${answer.status} ${answer.error ?? ''}`.trim())
      if (answer.status !== 200) break
    }
    const raw = await realFetch(`${setting(settingName('MATRIX_URL'))}/_matrix/media/v3/upload`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await token(eager)}`, 'Content-Type': 'application/pdf' },
      body: pdf(1_200_000)
    })
    const refusal = (await raw.json()) as { errcode?: string; error?: string }
    note(`daily amount (${configured}): the route answered ${answers.join(', ')} to uploads of 1200000 bytes; the chat server itself answers ${raw.status} ${String(refusal.errcode)} "${String(refusal.error)}"`)
    expect(
      { route: answers, errcode: refusal.errcode },
      `the route answered ${answers.join(', ')}; the chat server answered ${raw.status} ${String(refusal.errcode)}: ${String(refusal.error)}`
    ).toEqual({ route: ['200', '200', '429 upload_limit'], errcode: 'M_USER_LIMIT_EXCEEDED' })

    const text = await attempt(eager, roomId, 'm.room.message', { msgtype: 'm.text', body: 'text still goes' })
    expect(text.status, `a text message after the refusal answered ${text.status} ${String(text.body.errcode)}`).toBe(200)
    const others = await sendUpload(other, roomId, await uploadBody('own.pdf', pdf(1_200_000)))
    expect(others.status, `the upload of another account answered ${others.status} ${others.error ?? ''}`).toBe(200)
  })
})
