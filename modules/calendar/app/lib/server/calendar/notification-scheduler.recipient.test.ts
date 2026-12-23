import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { inspect } from 'node:util'
import type { TenantContext } from '$lib/server/tenant/context'
import type { ScheduledNotification } from '../governance/governance-db'

// A reminder is addressed to a person: the address comes from the directory of the
// current customer, never from the stored account id. The tenant context is REAL;
// only the directory (the Keycloak admin client) and the database are faked. Every
// way to reach the client answers with the fake of that one customer.

const directory = vi.hoisted(() => {
  /** tenant id -> account id -> the user record, or the error the lookup throws. */
  const entries = new Map<string, Map<string, unknown>>()
  const clientFor = (tenantId: string) => ({
    async getUser(accountId: string) {
      const entry = entries.get(tenantId)?.get(accountId)
      // the client's own answer for an account that does not exist
      if (entry === undefined) throw new Error('User not found')
      if (entry instanceof Error) throw entry
      return entry
    },
  })
  return { entries, clientFor }
})

vi.mock('$lib/server/keycloak-admin', async (importOriginal) => {
  const original = await importOriginal<typeof import('$lib/server/keycloak-admin')>()
  const { getTenant } = await import('$lib/server/tenant/context')
  return {
    ...original,
    getKeycloakAdminClient: (tenant: { id: string }) => directory.clientFor(tenant.id),
    getKeycloakAdminClientForCurrentTenant: () => directory.clientFor(getTenant().id),
  }
})

vi.mock('../governance/governance-db', () => ({
  listDueNotifications: vi.fn(),
  markNotificationSent: vi.fn(),
  markNotificationFailed: vi.fn(),
}))

vi.mock('node-cron', () => ({
  default: { schedule: vi.fn() },
}))

import { KcAdminError, type KcUser } from '$lib/server/keycloak-admin'
import { currentTenantId, runWithTenant } from '$lib/server/tenant/context'
import {
  listDueNotifications,
  markNotificationSent,
  markNotificationFailed,
} from '../governance/governance-db'
import { processDueNotifications } from './notification-scheduler'

const customer = (id: string, slug: string, primaryHost: string) =>
  ({ id, slug, primaryHost, kcAdminClient: directory.clientFor(id) }) as unknown as TenantContext

const NORTH = customer('tid-north', 'north', 'north.example')
const SOUTH = customer('tid-south', 'south', 'south.example')

const ACCOUNT = '11111111-1111-4111-8111-111111111111'
const GONE = '22222222-2222-4222-8222-222222222222'
const UNREACHABLE = '33333333-3333-4333-8333-333333333333'
const ASSIGNMENT = '44444444-4444-4444-8444-444444444444'
const ADDRESS = 'quill.tester@mail.example'

const user = (overrides: Partial<KcUser> = {}): KcUser => ({
  id: ACCOUNT,
  username: 'qtester',
  email: ADDRESS,
  firstName: 'Quill',
  lastName: 'Testperson',
  enabled: true,
  emailVerified: true,
  ...overrides,
})

const reminder = (
  id: string,
  accountId: string,
  type: ScheduledNotification['type'] = 'term_reminder',
): ScheduledNotification => ({
  id,
  type,
  role_assignment_id: ASSIGNMENT,
  recipient_keycloak_id: accountId,
  scheduled_for: new Date('2030-03-04T07:00:00Z'),
  sent_at: null,
  failed_at: null,
  failure_reason: null,
})

const setDirectory = (tenant: TenantContext, accounts: Record<string, KcUser | Error>) =>
  directory.entries.set(tenant.id, new Map(Object.entries(accounts)))

const sender = () =>
  vi.fn<(to: string, subject: string, body: string) => Promise<void>>().mockResolvedValue(undefined)

const run = (tenant: TenantContext, sendEmail: ReturnType<typeof sender>) =>
  runWithTenant(tenant, () => processDueNotifications({ sendEmail }))

let logged: string[] = []

beforeEach(() => {
  vi.resetAllMocks()
  directory.entries.clear()
  logged = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 5 }))).join(' '))
    })
  }
  vi.mocked(listDueNotifications).mockResolvedValue([])
  vi.mocked(markNotificationSent).mockResolvedValue(undefined)
  vi.mocked(markNotificationFailed).mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const expectNoPersonalData = (text: string) => {
  expect(text).not.toContain('@')
  expect(text).not.toContain('Quill')
  expect(text).not.toContain('Testperson')
  expect(text).not.toContain('qtester')
}

describe('reminder recipient — address found', () => {
  it.each(['term_reminder', 'grace_start', 'grace_expiry'] as const)(
    '%s goes to the address from the directory, never to the account id',
    async (type) => {
      setDirectory(NORTH, { [ACCOUNT]: user() })
      vi.mocked(listDueNotifications).mockResolvedValue([reminder('n-found', ACCOUNT, type)])
      const sendEmail = sender()

      await run(NORTH, sendEmail)

      expect(sendEmail).toHaveBeenCalledOnce()
      const [to, subject, body] = sendEmail.mock.calls[0]!
      expect(to).toBe(ADDRESS)
      for (const part of [to, subject, body]) expect(part).not.toContain(ACCOUNT)
      expect(markNotificationSent).toHaveBeenCalledWith('n-found')
      expect(markNotificationFailed).not.toHaveBeenCalled()
      expectNoPersonalData(logged.join('\n'))
    },
  )

  it.each(['term_reminder', 'grace_start', 'grace_expiry'] as const)(
    "%s links to the members page of the customer's host and shows no internal type or id",
    async (type) => {
      setDirectory(NORTH, { [ACCOUNT]: user() })
      vi.mocked(listDueNotifications).mockResolvedValue([reminder('n-text', ACCOUNT, type)])
      const sendEmail = sender()

      await run(NORTH, sendEmail)

      expect(sendEmail).toHaveBeenCalledOnce()
      const [, subject, body] = sendEmail.mock.calls[0]!
      expect(body).toContain('https://north.example/members')
      for (const part of [subject, body]) {
        expect(part).not.toContain(type)
        expect(part).not.toContain(ASSIGNMENT)
        expect(part).not.toContain('n-text')
      }
    },
  )
})

describe('reminder recipient — account gone, disabled or without an address', () => {
  it.each([
    ['gone', undefined],
    ['disabled', user({ enabled: false })],
    ['without an address', user({ email: '' })],
    ['without an address field', user({ email: undefined as unknown as string })],
  ])('an account that is %s is marked failed with a reason that names nobody', async (_case, entry) => {
    setDirectory(NORTH, entry ? { [ACCOUNT]: entry } : {})
    vi.mocked(listDueNotifications).mockResolvedValue([reminder('n-gone', ACCOUNT)])
    const sendEmail = sender()

    await run(NORTH, sendEmail)

    expect(sendEmail).not.toHaveBeenCalled()
    expect(markNotificationSent).not.toHaveBeenCalled()
    expect(markNotificationFailed).toHaveBeenCalledOnce()
    const [id, reason] = vi.mocked(markNotificationFailed).mock.calls[0]!
    expect(id).toBe('n-gone')
    expect(reason.trim()).not.toBe('')
    expectNoPersonalData(reason)
    expectNoPersonalData(logged.join('\n'))
  })
})

describe('reminder recipient — directory not reachable', () => {
  const MARKER = 'quill.tester@mail.example'

  it.each([
    ['the network fails', new TypeError(`fetch failed for ${MARKER}`), 'TypeError'],
    ['the request times out', new Error(`Keycloak GET timed out, ${MARKER}`), 'Error'],
    ['the directory answers 503', new KcAdminError(503, `unavailable ${MARKER}`), 'KcAdminError'],
  ])(
    'when %s the notification stays due, only the error class is logged, and the next run sends it',
    async (_case, failure, errorClass) => {
      setDirectory(NORTH, { [ACCOUNT]: failure })
      vi.mocked(listDueNotifications).mockResolvedValue([reminder('n-later', ACCOUNT)])
      const sendEmail = sender()

      await run(NORTH, sendEmail)

      expect(sendEmail).not.toHaveBeenCalled()
      expect(markNotificationSent).not.toHaveBeenCalled()
      expect(markNotificationFailed).not.toHaveBeenCalled()
      const lines = logged.join('\n')
      expect(lines).toContain(errorClass)
      expectNoPersonalData(lines)

      setDirectory(NORTH, { [ACCOUNT]: user() })
      await run(NORTH, sendEmail)

      expect(sendEmail).toHaveBeenCalledOnce()
      expect(sendEmail.mock.calls[0]![0]).toBe(ADDRESS)
      expect(markNotificationSent).toHaveBeenCalledWith('n-later')
    },
  )
})

describe('reminder recipient — one person never stops the others', () => {
  it('sends to the third person although the first is gone and the second cannot be read', async () => {
    setDirectory(NORTH, {
      [UNREACHABLE]: new TypeError('fetch failed'),
      [ACCOUNT]: user(),
    })
    vi.mocked(listDueNotifications).mockResolvedValue([
      reminder('n-a', GONE),
      reminder('n-b', UNREACHABLE),
      reminder('n-c', ACCOUNT),
    ])
    // recording the failure of the first one fails as well
    vi.mocked(markNotificationFailed).mockRejectedValue(new Error('database write failed'))
    const sendEmail = sender()

    await expect(run(NORTH, sendEmail)).resolves.toBeUndefined()

    expect(sendEmail).toHaveBeenCalledOnce()
    expect(sendEmail.mock.calls[0]![0]).toBe(ADDRESS)
    expect(markNotificationSent).toHaveBeenCalledOnce()
    expect(markNotificationSent).toHaveBeenCalledWith('n-c')
    expect(markNotificationFailed).toHaveBeenCalledOnce()
    expect(markNotificationFailed).toHaveBeenCalledWith('n-a', expect.any(String))
    expectNoPersonalData(logged.join('\n'))
  })
})

describe('reminder recipient — delivery fails', () => {
  it('keeps the address out of the log when the delivery error repeats it', async () => {
    setDirectory(NORTH, { [ACCOUNT]: user() })
    vi.mocked(listDueNotifications).mockResolvedValue([reminder('n-bounce', ACCOUNT)])
    const sendEmail = sender().mockRejectedValue(new Error(`550 recipient <${ADDRESS}> rejected`))

    await run(NORTH, sendEmail)

    expectNoPersonalData(logged.join('\n'))
    expect(markNotificationFailed).toHaveBeenCalledOnce()
    expect(markNotificationFailed).toHaveBeenCalledWith('n-bounce', expect.any(String))
  })
})

describe('reminder recipient — two customers', () => {
  it('reads each address and each link from the customer whose notification it is', async () => {
    setDirectory(NORTH, { [ACCOUNT]: user({ email: 'quill@north-mail.example' }) })
    setDirectory(SOUTH, { [ACCOUNT]: user({ email: 'quill@south-mail.example' }) })
    vi.mocked(listDueNotifications).mockImplementation(async () => [
      reminder(`n-${currentTenantId()}`, ACCOUNT),
    ])
    const north = sender()
    const south = sender()

    await Promise.all([run(NORTH, north), run(SOUTH, south)])

    expect(north).toHaveBeenCalledOnce()
    expect(south).toHaveBeenCalledOnce()
    const [northTo, , northBody] = north.mock.calls[0]!
    const [southTo, , southBody] = south.mock.calls[0]!
    expect(northTo).toBe('quill@north-mail.example')
    expect(southTo).toBe('quill@south-mail.example')
    expect(northBody).toContain('https://north.example/members')
    expect(northBody).not.toContain('south.example')
    expect(southBody).toContain('https://south.example/members')
    expect(southBody).not.toContain('north.example')
    expectNoPersonalData(logged.join('\n'))
  })
})
