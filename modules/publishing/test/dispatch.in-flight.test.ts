/**
 * A newsletter is 'sent' only when every recipient has been delivered.
 *
 * A send that fails for a recipient keeps that recipient's claim for 15 minutes. A pass inside that
 * window skips the recipient, so it has not delivered to everyone and must leave the newsletter
 * sendable.
 *
 * PG-free: the store is an in-memory stand-in with the claim rules of src/store/deliveries.ts and
 * src/store/newsletters.ts (their SQL is covered by the integration tests).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const world = vi.hoisted(() => ({
  status: 'draft',
  error: null as string | null,
  emails: [] as string[],
  deliveries: new Map<string, { status: 'claimed' | 'sent'; claimedAt: number }>(),
  outbox: [] as string[],
}))

const STALE_MS = 15 * 60_000

vi.mock('../src/store/index.ts', () => ({
  claimNewsletterForSending: async () => {
    if (world.status === 'sending' || world.status === 'sent') return false
    world.status = 'sending'
    return true
  },
  getNewsletter: async () => ({ id: 5, odt_path: '/n.odt', subject: 'S' }),
  getNewsletterRecipients: async () => [{ mailing_list_id: 1, keycloak_group_id: null }],
  listMembers: async () => world.emails.map((email) => ({ email, name: null })),
  isUnsubscribed: async () => false,
  addSendToken: async (_sql: unknown, token: string) => token,
  claimRecipient: async (_sql: unknown, _id: number, email: string) => {
    const row = world.deliveries.get(email)
    if (row?.status === 'sent') return 'already-sent'
    if (row && Date.now() - row.claimedAt < STALE_MS) return 'in-flight'
    world.deliveries.set(email, { status: 'claimed', claimedAt: Date.now() })
    return 'fresh'
  },
  markSent: async (_sql: unknown, _id: number, email: string) => {
    world.deliveries.set(email, { status: 'sent', claimedAt: Date.now() })
  },
  releaseClaim: async (_sql: unknown, _id: number, email: string) => {
    world.deliveries.delete(email)
  },
  updateNewsletter: async (_sql: unknown, _id: number, data: { status: string; error?: string | null }) => {
    world.status = data.status
    if (data.error !== undefined) world.error = data.error
  },
}))
vi.mock('../src/outbox.ts', () => ({
  enqueueOutbox: async (_sql: unknown, event: string) => {
    world.outbox.push(event)
  },
}))

import { dispatch, RECIPIENTS_PENDING, type DispatchDeps, type MailTransport } from '../src/dispatch.ts'

const TENANT = { id: 'a1000000-0000-4000-8000-0000000000a1', slug: 'join-a' }
const sql = { begin: async (work: (tx: unknown) => unknown) => work(sql) }

/** The recipients each mail went to, in order. */
let mailed: string[]

function transportFailingFor(failing: string[]): MailTransport {
  return {
    async sendMail({ to }) {
      if (failing.includes(to)) throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
      mailed.push(to)
      return { messageId: `<${mailed.length}@test>` }
    },
  }
}

function send(transport: MailTransport): Promise<void> {
  const kernel = {
    linkBase: async () => 'https://newsletter.example',
    render: async () => '<body></body>',
    resolveGroup: async () => [],
  }
  return dispatch(TENANT, 5, 'actor', { sql, kernel, transport } as unknown as DispatchDeps)
}

function makeClaimsStale(): void {
  for (const row of world.deliveries.values()) row.claimedAt -= STALE_MS + 1
}

beforeEach(() => {
  world.status = 'draft'
  world.error = null
  world.emails = ['a@x.test', 'b@x.test', 'c@x.test']
  world.deliveries.clear()
  world.outbox = []
  mailed = []
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})

describe('dispatch: recipients still claimed by an earlier attempt', () => {
  it('every send fails, a second pass at once: not sent, still sendable, and it says why', async () => {
    await expect(send(transportFailingFor(world.emails))).rejects.toThrow('3 recipient(s) failed to send')

    await expect(send(transportFailingFor([]))).rejects.toThrow(RECIPIENTS_PENDING)

    expect(mailed).toEqual([])
    expect(world.status).toBe('failed')
    expect(world.error).toBe(RECIPIENTS_PENDING)
    expect(world.outbox).toEqual(['send.failed', 'send.failed'])
  })

  it('some sends fail: the pass after the claims age out reaches the rest, each once, and clears the reason', async () => {
    await expect(send(transportFailingFor(['b@x.test']))).rejects.toThrow('1 recipient(s) failed to send')

    await expect(send(transportFailingFor([]))).rejects.toThrow(RECIPIENTS_PENDING)
    expect(mailed).toEqual(['a@x.test', 'c@x.test'])
    expect(world.status).toBe('failed')

    makeClaimsStale()
    await send(transportFailingFor([]))

    expect(mailed).toEqual(['a@x.test', 'c@x.test', 'b@x.test'])
    expect(world.status).toBe('sent')
    expect(world.error).toBeNull()
    expect(world.outbox.at(-1)).toBe('send.succeeded')
  })

  it('a second pass while the first is still sending does not call it sent, and nobody gets it twice', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const slow: MailTransport = {
      async sendMail({ to }) {
        if (to === 'a@x.test') await held
        mailed.push(to)
        return { messageId: '<slow@test>' }
      },
    }
    const first = send(slow)
    await vi.waitFor(() => expect(world.deliveries.has('a@x.test')).toBe(true))
    // What the scheduler does with a send that has run for 30 minutes.
    world.status = 'failed'

    await expect(send(transportFailingFor([]))).rejects.toThrow(RECIPIENTS_PENDING)
    expect(world.status).toBe('failed')

    release()
    await first

    expect([...mailed].sort()).toEqual(['a@x.test', 'b@x.test', 'c@x.test'])
    expect(world.status).toBe('sent')
  })
})
