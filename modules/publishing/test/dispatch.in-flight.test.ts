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
  lockNewsletterStatus: async () => world.status,
  hasOpenClaimSince: async (_sql: unknown, _id: number, secondsAgo: number) =>
    [...world.deliveries.values()].some(
      (row) => row.status === 'claimed' && row.claimedAt >= Date.now() - secondsAgo * 1000,
    ),
  deliveredAddresses: async () =>
    new Set([...world.deliveries].filter(([, row]) => row.status === 'sent').map(([email]) => email)),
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

function send(transport: MailTransport, render: () => Promise<string> = async () => '<body></body>'): Promise<void> {
  const kernel = {
    linkBase: async () => 'https://newsletter.example',
    render,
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

/** A transport that holds the mail to one address until it is told how that send ends. */
function transportHolding(address: string): { transport: MailTransport; deliver(): void; refuse(): void } {
  let deliver!: () => void
  let refuse!: () => void
  const held = new Promise<void>((resolve, reject) => {
    deliver = () => resolve()
    refuse = () => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }))
  })
  held.catch(() => undefined)
  return {
    transport: {
      async sendMail({ to }) {
        if (to === address) await held
        mailed.push(to)
        return { messageId: '<held@test>' }
      },
    },
    deliver,
    refuse,
  }
}

/** A first pass that is stuck on its first mail for so long that the scheduler gave the newsletter up. */
async function stuckPass(holding: MailTransport): Promise<{ done: Promise<void> }> {
  const first = send(holding)
  first.catch(() => undefined)
  await vi.waitFor(() => expect(world.deliveries.has('a@x.test')).toBe(true))
  world.status = 'failed'
  // Wrapped: a bare promise returned here would be waited for by the caller's await.
  return { done: first }
}

describe('dispatch: a pass that ends after another one has finished', () => {
  it('a late failure does not turn a sent newsletter into a failed one, and publishes nothing', async () => {
    const held = transportHolding('a@x.test')
    const { done: first } = await stuckPass(held.transport)
    makeClaimsStale()
    await send(transportFailingFor([]))
    expect(world.status).toBe('sent')

    held.refuse()
    await expect(first).rejects.toThrow('1 recipient(s) failed to send')

    expect(world.status).toBe('sent')
    expect(world.error).toBeNull()
    expect(world.outbox).toEqual(['send.succeeded'])
  })

  it('a late success publishes no second outcome', async () => {
    const held = transportHolding('a@x.test')
    const { done: first } = await stuckPass(held.transport)
    makeClaimsStale()
    await send(transportFailingFor([]))

    held.deliver()
    await first

    expect(world.status).toBe('sent')
    expect(world.outbox).toEqual(['send.succeeded'])
  })
})

describe('dispatch: a finishing pass looks at the claims still open', () => {
  it('a later pass could not reach someone added since: the early one does not call it sent', async () => {
    world.emails = ['a@x.test', 'b@x.test']
    const held = transportHolding('a@x.test')
    const { done: first } = await stuckPass(held.transport)
    world.emails = ['a@x.test', 'b@x.test', 'd@x.test']
    await expect(send(transportFailingFor(['d@x.test']))).rejects.toThrow('1 recipient(s) failed to send')

    held.deliver()
    await expect(first).rejects.toThrow(RECIPIENTS_PENDING)

    expect(world.status).toBe('failed')
    expect(world.error).toBe(RECIPIENTS_PENDING)
    expect(world.outbox).toEqual(['send.failed', 'send.failed'])

    makeClaimsStale()
    await send(transportFailingFor([]))
    expect(mailed.filter((to) => to === 'd@x.test')).toEqual(['d@x.test'])
    expect(world.status).toBe('sent')
  })

  it('an address taken off the list after it failed does not keep the newsletter from being sent', async () => {
    await expect(send(transportFailingFor(['b@x.test']))).rejects.toThrow('1 recipient(s) failed to send')
    // The next attempt is a moment later, not in the same millisecond.
    for (const row of world.deliveries.values()) row.claimedAt -= 1000
    world.emails = ['a@x.test', 'c@x.test']

    await send(transportFailingFor([]))

    expect(world.status).toBe('sent')
    expect(world.error).toBeNull()
  })

  it('a pass that died after half of the recipients: the next one reaches the rest, each once', async () => {
    // What is left after the process died and the scheduler gave the newsletter up 30 minutes later.
    world.status = 'failed'
    world.deliveries.set('a@x.test', { status: 'sent', claimedAt: Date.now() - 2 * STALE_MS })
    world.deliveries.set('b@x.test', { status: 'claimed', claimedAt: Date.now() - 2 * STALE_MS })

    await send(transportFailingFor([]))

    expect(mailed).toEqual(['b@x.test', 'c@x.test'])
    expect(world.status).toBe('sent')
    expect(world.outbox).toEqual(['send.succeeded'])
  })
})

/**
 * The first pass says 'sent' after a second one has taken the newsletter over and before that one has
 * reached the address added in between: the second one is still rendering.
 */
async function sentUnderneathTheSecondPass(
  secondTransport: MailTransport,
  render: () => Promise<string> = async () => '<body></body>',
): Promise<{ second: Promise<void> }> {
  world.emails = ['a@x.test']
  const held = transportHolding('a@x.test')
  const { done: first } = await stuckPass(held.transport)
  world.emails = ['a@x.test', 'd@x.test']
  let go!: () => void
  const gate = new Promise<void>((resolve) => (go = resolve))
  const second = send(secondTransport, async () => {
    await gate
    return render()
  })
  second.catch(() => undefined)
  await vi.waitFor(() => expect(world.status).toBe('sending'))
  held.deliver()
  await first
  expect(world.status).toBe('sent')
  go()
  return { second }
}

describe('dispatch: a later pass that fails after an earlier one said sent', () => {
  it('its send to the added address fails: the newsletter is not sent', async () => {
    const { second } = await sentUnderneathTheSecondPass(transportFailingFor(['d@x.test']))
    await expect(second).rejects.toThrow('1 recipient(s) failed to send')

    expect(world.status).toBe('failed')
    expect(world.error).toContain('1 recipient(s) failed to send')
    expect(world.outbox).toEqual(['send.succeeded', 'send.failed'])
  })

  it('its mail login is refused, which gives the claim back: the newsletter is not sent', async () => {
    const refusing: MailTransport = {
      async sendMail() {
        throw Object.assign(new Error('535'), { code: 'EAUTH' })
      },
    }
    const { second } = await sentUnderneathTheSecondPass(refusing)
    await expect(second).rejects.toThrow('SMTP login refused')

    expect(world.status).toBe('failed')
    expect(world.outbox).toEqual(['send.succeeded', 'send.failed'])
  })

  it('a failure before the first mail: the newsletter is not sent', async () => {
    const { second } = await sentUnderneathTheSecondPass(transportFailingFor([]), async () => {
      throw new Error('render failed')
    })
    await expect(second).rejects.toThrow('render failed')

    expect(world.status).toBe('failed')
    expect(world.outbox).toEqual(['send.succeeded', 'send.failed'])
  })
})

describe('dispatch: an earlier pass that fails after a later one has reached everyone', () => {
  it('leaves the newsletter sent, also when it fails before the first mail', async () => {
    let fail!: (err: Error) => void
    const first = send(transportFailingFor([]), () => new Promise<string>((_resolve, reject) => (fail = reject)))
    first.catch(() => undefined)
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'))
    world.status = 'failed'
    await send(transportFailingFor([]))

    fail(new Error('render failed'))
    await expect(first).rejects.toThrow('render failed')

    expect(world.status).toBe('sent')
    expect(world.outbox).toEqual(['send.succeeded'])
  })
})
