// TEMPORARY, never merged: the chat bot's exemption from the chat server's rate limits, against a real chat server
// of the version the app ships (.github/workflows/proof-bot-limit.yml). The server keeps the limits of a deployment,
// and the bot is made by the image's own bootstrap script.
//
// The chat classes (MatrixClient, SynapseAdminClient), the tenant scope and the sign-in of a member are the app's own.
// Stood in is only the reader of the environment, so that a token made here can be named by a tenant. Two tenants:
// one whose account is the bot, one whose account is an ordinary member. Plain requests only set the accounts up
// and read the server back.
import { randomBytes, sign } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { getMatrixClient } from '$lib/server/messages/matrix-client'
import { getSynapseAdmin } from '$lib/server/messages/synapse-admin'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'

vi.mock('$env/dynamic/private', () => ({ env: process.env }))

const COUNT = 14
const RUN = randomBytes(3).toString('hex')

function setting(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: this spec runs from .github/workflows/proof-bot-limit.yml`)
  return value
}

const url = () => setting('PROOF_MATRIX_URL')
const server = () => setting('PROOF_SERVER_NAME')
const bot = () => `@gremion-admin-bot:${server()}`
const userId = (localpart: string) => `@${localpart}:${server()}`

function tenant(id: string, tokenName: string): TenantContext {
  return {
    id,
    slug: id,
    services: {
      matrixUrl: url(),
      synapseServerName: server(),
      synapseAdminTokenRef: `env:${tokenName}`,
      synapseAdminBotUserId: bot()
    }
  } as unknown as TenantContext
}

const asBot = <T>(fn: () => Promise<T>) => runWithTenant(tenant('proof-bot', 'PROOF_ADMIN_TOKEN'), fn)
const asMember = <T>(fn: () => Promise<T>) => runWithTenant(tenant('proof-member', 'PROOF_MEMBER_TOKEN'), fn)

/** A measurement: in the log and in the summary of the job. */
function note(text: string): void {
  console.log(`MEASURED ${text}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${text}\n`)
}

// The chat server's own refusals of a room, as the app's request got them.
interface Refusal {
  body: { errcode?: string; retry_after_ms?: number }
  retryAfter: string | null
}
const refusals: Refusal[] = []
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const res = await realFetch(input, init)
  const target = input instanceof Request ? input.url : String(input)
  if (res.status === 429 && target.endsWith('/_matrix/client/v3/createRoom')) {
    refusals.push({ body: await res.clone().json(), retryAfter: res.headers.get('retry-after') })
  }
  return res
}

// ── reading the server back ─────────────────────────────────────────────────

async function admin<T>(path: string): Promise<T> {
  const res = await realFetch(url() + path, { headers: { Authorization: `Bearer ${setting('PROOF_ADMIN_TOKEN')}` } })
  if (!res.ok) throw new Error(`GET ${path} answered ${res.status}: ${await res.text()}`)
  return (await res.json()) as T
}

async function everyAccount(): Promise<string[]> {
  const page = await admin<{ users: { name: string }[]; next_token?: string }>('/_synapse/admin/v2/users?from=0&limit=1000')
  if (page.next_token) throw new Error('more accounts than one page holds')
  return page.users.map((u) => u.name)
}

const overrideOf = (account: string) =>
  admin<Record<string, number>>(`/_synapse/admin/v1/users/${encodeURIComponent(account)}/override_ratelimit`)

/** The accounts the server holds an override for, each with what it holds. */
async function overridesHeld(accounts: string[]): Promise<Record<string, Record<string, number>>> {
  const held: Record<string, Record<string, number>> = {}
  for (const account of accounts) {
    const override = await overrideOf(account)
    if (Object.keys(override).length > 0) held[account] = override
  }
  return held
}

// ── steps ───────────────────────────────────────────────────────────────────

type AppError = Error & { status?: number; retryAfterMs?: number }

/** Runs one call of the app; a failure says which one it was. */
async function step<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (err) {
    const { message, status } = err as AppError
    throw new Error(`${what}: ${status ?? ''} ${message}`, { cause: err })
  }
}

/** Rooms of the ordinary account, by the app's client, until the server refuses one. */
async function roomsUntilRefused(): Promise<{ made: number; error: AppError }> {
  for (let made = 0; made < 30; made++) {
    try {
      await asMember(() => getMatrixClient().createRoom(`Member room ${made + 1}`, 'proof'))
    } catch (err) {
      return { made, error: err as AppError }
    }
  }
  throw new Error('thirty rooms in a row and none refused: the ordinary account is not limited')
}

// ── accounts ────────────────────────────────────────────────────────────────

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** An ordinary account, made by the sign-in of a member: a token of the proof's identity provider. */
async function signIn(username: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: setting('PROOF_ISSUER'), sub: `kc-${username}`, preferred_username: username, name: 'Proof Member',
    aud: 'gremion-ui', iat: now, exp: now + 3600
  })}`
  const jwt = `${body}.${sign('RSA-SHA256', Buffer.from(body), readFileSync(setting('PROOF_JWT_KEY_FILE'))).toString('base64url')}`
  return asBot(() => getMatrixClient().getMatrixToken(jwt))
}

const member = () => userId(`member-${RUN}`)
const people = Array.from({ length: COUNT }, (_, i) => `person-${i + 1}-${RUN}`)

/** The room whose members are removed. Made before the cases, so that case 2 does not depend on case 1. */
let room = ''
let heldBefore: Record<string, Record<string, number>>

beforeAll(async () => {
  const dockerfile = readFileSync(join(process.cwd(), '..', 'modules/messaging/synapse/Dockerfile'), 'utf8')
  const pinned = /^FROM matrixdotorg\/synapse:v([\d.]+)@/m.exec(dockerfile)?.[1]
  const { server_version: running } = await admin<{ server_version: string }>('/_synapse/admin/v1/server_version')
  note(`chat server ${running}, pinned by the app: ${pinned}`)
  expect(running.split(' ')[0]).toBe(pinned)

  // before the app has made anything
  heldBefore = await overridesHeld(await everyAccount())

  process.env.PROOF_MEMBER_TOKEN = await step('set-up: sign-in of the member', () => signIn(`member-${RUN}`))
  for (const [i, person] of people.entries()) {
    await step(`set-up: account ${i + 1}`, () => asBot(() => getSynapseAdmin().createUser(person, `Person ${i + 1}`)))
  }
  room = await step('set-up: the room of case 2', () => asBot(() => getMatrixClient().createRoom('Room of case 2', 'proof')))
  for (const [i, person] of people.entries()) {
    await step(`set-up: member ${i + 1} joins`, () => asBot(() => getSynapseAdmin().forceJoinRoom(room, userId(person))))
  }
})

// Case 3 is last in the file: it reads the server after everything the app did, the ordinary account's rooms too.
describe('the chat bot and the rate limits of a real chat server', () => {
  it('1. fourteen rooms are made in a row and none is refused', async () => {
    const rooms = new Set<string>()
    for (let n = 1; n <= COUNT; n++) {
      rooms.add(await step(`room ${n} of ${COUNT} was refused`, () => asBot(() => getMatrixClient().createRoom(`Room ${n}`, 'proof'))))
    }
    expect(rooms.size).toBe(COUNT)
    note(`case 1: ${rooms.size} rooms made in a row by the bot`)
  })

  it('2. fourteen people are removed from a room in a row and none is refused', async () => {
    const members = () => asBot(() => getSynapseAdmin().getRoomMembers(room))
    expect((await members()).sort()).toEqual([bot(), ...people.map(userId)].sort())
    // The rooms made before count against the bot's limit of messages too. It gives 0.2 a second back, ten in
    // 50 seconds, so that a limited bot is measured by its removals and not by what came before them.
    await pause(60_000)
    for (const [i, person] of people.entries()) {
      await step(`removal ${i + 1} of ${COUNT} was refused`, () => asBot(() => getSynapseAdmin().kickFromRoom(room, userId(person))))
    }
    expect(await members()).toEqual([bot()])
    note(`case 2: ${COUNT} people removed in a row by the bot`)
  })

  it('4. an ordinary account is still limited: a room of it is refused with 429', async () => {
    const { made, error } = await roomsUntilRefused()
    note(`case 4: ${made} rooms of the ordinary account, then: ${error.message}`)
    expect(error.message).toContain('→ 429:')
    expect(made).toBeGreaterThan(0)
    expect(await overrideOf(member())).toEqual({})
  })

  it('5. the 429 of the chat server names the wait where the app reads it, and the error of the app carries it', async () => {
    const { error } = await roomsUntilRefused()
    const refusal = refusals.at(-1)
    note(`case 5: body of the 429: ${JSON.stringify(refusal?.body)}`)
    note(`case 5: Retry-After header of the 429: ${refusal?.retryAfter}`)
    note(`case 5: the app's error: ${error.message} (retryAfterMs ${error.retryAfterMs})`)
    expect(refusal?.body.errcode).toBe('M_LIMIT_EXCEEDED')
    const ms = refusal!.body.retry_after_ms
    expect(ms).toBeGreaterThan(0)
    expect(refusal!.retryAfter).toMatch(/^\d+$/)
    expect(Math.abs(Number(refusal!.retryAfter) - ms! / 1000)).toBeLessThanOrEqual(1)
    expect(error.retryAfterMs).toBe(ms)
  })

  it("3. the server holds the override for the bot's account and for no other account", async () => {
    const accounts = await everyAccount()
    const held = await overridesHeld(accounts)
    note(`case 3: ${accounts.length} accounts read back; held before the run: ${JSON.stringify(heldBefore)}; held now: ${JSON.stringify(held)}`)
    expect(accounts).toEqual(expect.arrayContaining([bot(), member(), ...people.map(userId)]))
    expect(heldBefore).toEqual({})
    expect(held).toEqual({ [bot()]: { messages_per_second: 0, burst_count: 0 } })
  })
})
