import { describe, it, expect, vi, beforeEach } from 'vitest'

// The customer's directory: every account resolves to an address unless a test
// says otherwise. The tenant context itself is real.
const directory = vi.hoisted(() => ({ getUser: vi.fn() }))

vi.mock('$lib/server/keycloak-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/keycloak-admin')>()),
  getKeycloakAdminClientForCurrentTenant: () => ({ getUser: directory.getUser })
}))

vi.mock('../governance/governance-db', () => ({
  listDueNotifications: vi.fn().mockResolvedValue([]),
  markNotificationSent: vi.fn().mockResolvedValue(undefined),
  markNotificationFailed: vi.fn().mockResolvedValue(undefined),
  listEndingOffices: vi.fn().mockResolvedValue([]),
  claimTermReminder: vi.fn().mockResolvedValue(true),
  markTermReminderSent: vi.fn().mockResolvedValue(undefined),
  markTermReminderFailed: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('node-cron', () => ({
  default: { schedule: vi.fn() }
}))

import { KcInvalidIdError } from '$lib/server/keycloak-admin'
import { runWithTenant, type TenantContext } from '$lib/server/tenant/context'
import { dueTermReminder, processDueNotifications, processTermReminders, type EmailSender } from './notification-scheduler'

const run = (sender: EmailSender, primaryHost: string | null = 'north.example') =>
  runWithTenant({ id: 'tid', slug: 'north', primaryHost } as unknown as TenantContext, () =>
    processDueNotifications(sender)
  )

describe('processDueNotifications', () => {
  beforeEach(() => {
    // Mock call history is shared across tests in this file (no global
    // clearMocks/resetMocks config); clear it per test so assertions on call
    // counts/order do not depend on execution order of earlier tests.
    vi.clearAllMocks()
    directory.getUser.mockReset().mockResolvedValue({ email: 'person@mail.example', enabled: true })
  })

  const due = (id: string) =>
    [
      { id, type: 'term_reminder', role_assignment_id: 'ra1',
        recipient_keycloak_id: 'u1', scheduled_for: new Date(),
        sent_at: null, failed_at: null, failure_reason: null }
    ] as any

  it('leaves the notification due when the customer has no host, and links to no other one', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listDueNotifications, markNotificationSent, markNotificationFailed } = await import(
      '../governance/governance-db'
    )
    vi.mocked(listDueNotifications).mockResolvedValueOnce(due('n8'))
    const sendEmail = vi.fn()

    await run({ sendEmail }, null)

    expect(sendEmail).not.toHaveBeenCalled()
    expect(markNotificationSent).not.toHaveBeenCalled()
    expect(markNotificationFailed).not.toHaveBeenCalled()
    expect(String(consoleErrorSpy.mock.calls[0]?.[0])).toContain('n8')

    consoleErrorSpy.mockRestore()
  })

  it('gives up on a stored id that cannot be an account id instead of retrying it for ever', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listDueNotifications, markNotificationFailed } = await import('../governance/governance-db')
    vi.mocked(listDueNotifications).mockResolvedValueOnce(due('n9'))
    directory.getUser.mockRejectedValue(new KcInvalidIdError())

    await run({ sendEmail: vi.fn() })

    expect(markNotificationFailed).toHaveBeenCalledWith('n9', 'the account no longer exists')

    consoleErrorSpy.mockRestore()
  })

  it('does nothing when no notifications are due', async () => {
    const { listDueNotifications } = await import('../governance/governance-db')
    await run({ sendEmail: vi.fn() })
    expect(listDueNotifications).toHaveBeenCalledOnce()
  })

  it('marks notification sent after successful email', async () => {
    const { listDueNotifications, markNotificationSent } = await import('../governance/governance-db')
    vi.mocked(listDueNotifications).mockResolvedValueOnce([
      { id: 'n1', type: 'term_reminder', role_assignment_id: 'ra1',
        recipient_keycloak_id: 'u1', scheduled_for: new Date(),
        sent_at: null, failed_at: null, failure_reason: null }
    ] as any)

    await run({ sendEmail: vi.fn().mockResolvedValue(undefined) })

    expect(markNotificationSent).toHaveBeenCalledWith('n1')
  })

  it('marks notification failed when email throws', async () => {
    const { listDueNotifications, markNotificationFailed } = await import('../governance/governance-db')
    vi.mocked(listDueNotifications).mockResolvedValueOnce([
      { id: 'n2', type: 'grace_expiry', role_assignment_id: 'ra1',
        recipient_keycloak_id: 'u1', scheduled_for: new Date(),
        sent_at: null, failed_at: null, failure_reason: null }
    ] as any)

    await run({
      sendEmail: vi.fn().mockRejectedValue(new Error('SMTP error'))
    })

    expect(markNotificationFailed).toHaveBeenCalledWith('n2', 'SMTP error')
  })

  it.each([
    ['the server cannot be reached', { code: 'ECONNECTION' }],
    ['the connection times out', { code: 'ETIMEDOUT' }],
    ['the server asks to try later', { code: 'EENVELOPE', responseCode: 451 }]
  ])('leaves a reminder due when %s, so the next run tries again', async (_case, fault) => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listDueNotifications, markNotificationSent, markNotificationFailed } = await import(
      '../governance/governance-db'
    )
    vi.mocked(listDueNotifications).mockResolvedValueOnce(due('n10'))
    const sendEmail = vi.fn().mockRejectedValue(Object.assign(new Error('person@mail.example later'), fault))

    await run({ sendEmail })

    expect(markNotificationFailed).not.toHaveBeenCalled()
    expect(markNotificationSent).not.toHaveBeenCalled()
    const logged = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logged).toContain('stays due')
    expect(logged).not.toContain('person@mail.example')

    consoleErrorSpy.mockRestore()
  })

  it.each([
    ['the server refuses the mail for good', { code: 'EENVELOPE', responseCode: 550 }, 0],
    ['a short fault has gone on for more than a month', { code: 'ECONNECTION' }, 32]
  ])('gives up when %s', async (_case, fault, daysOverdue) => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listDueNotifications, markNotificationFailed } = await import('../governance/governance-db')
    const [row] = due('n11')
    vi.mocked(listDueNotifications).mockResolvedValueOnce([
      { ...row, scheduled_for: new Date(Date.now() - daysOverdue * 86_400_000) }
    ])

    await run({ sendEmail: vi.fn().mockRejectedValue(Object.assign(new Error('no'), fault)) })

    expect(markNotificationFailed).toHaveBeenCalledWith('n11', 'no')

    consoleErrorSpy.mockRestore()
  })

  it('logs a send failure naming type, id and role_assignment_id, and still marks it failed', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listDueNotifications, markNotificationFailed } = await import('../governance/governance-db')
    vi.mocked(listDueNotifications).mockResolvedValueOnce([
      { id: 'n3', type: 'grace_start', role_assignment_id: 'ra2',
        recipient_keycloak_id: 'u2', scheduled_for: new Date(),
        sent_at: null, failed_at: null, failure_reason: null }
    ] as any)

    await run({
      sendEmail: vi.fn().mockRejectedValue(new Error('SMTP down'))
    })

    expect(consoleErrorSpy).toHaveBeenCalledOnce()
    const [message] = consoleErrorSpy.mock.calls[0]
    expect(String(message)).toContain('grace_start')
    expect(String(message)).toContain('n3')
    expect(String(message)).toContain('ra2')
    expect(String(message)).toContain('SMTP down')
    expect(String(message)).not.toContain('u2')
    expect(markNotificationFailed).toHaveBeenCalledWith('n3', 'SMTP down')

    consoleErrorSpy.mockRestore()
  })

  it('keeps processing remaining notifications when markNotificationFailed rejects for an earlier one, and resolves', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listDueNotifications, markNotificationFailed } = await import('../governance/governance-db')
    vi.mocked(listDueNotifications).mockResolvedValueOnce([
      { id: 'n4', type: 'term_reminder', role_assignment_id: 'ra3',
        recipient_keycloak_id: 'u3', scheduled_for: new Date(),
        sent_at: null, failed_at: null, failure_reason: null },
      { id: 'n5', type: 'term_reminder', role_assignment_id: 'ra4',
        recipient_keycloak_id: 'u4', scheduled_for: new Date(),
        sent_at: null, failed_at: null, failure_reason: null }
    ] as any)

    vi.mocked(markNotificationFailed)
      .mockRejectedValueOnce(new Error('DB write failed'))
      .mockResolvedValueOnce(undefined)

    const sendEmail = vi.fn()
      .mockRejectedValueOnce(new Error('SMTP error 1'))
      .mockRejectedValueOnce(new Error('SMTP error 2'))

    await expect(run({ sendEmail })).resolves.toBeUndefined()

    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(markNotificationFailed).toHaveBeenNthCalledWith(1, 'n4', 'SMTP error 1')
    expect(markNotificationFailed).toHaveBeenNthCalledWith(2, 'n5', 'SMTP error 2')

    // one console.error per send failure (n4, n5) plus one for the persist
    // failure when markNotificationFailed itself rejected for n4.
    expect(consoleErrorSpy).toHaveBeenCalledTimes(3)
    const messages = consoleErrorSpy.mock.calls.map(([msg]) => String(msg))
    expect(messages.some((m) => m.includes('n4') && m.includes('DB write failed'))).toBe(true)
    expect(messages.some((m) => m.includes('n5') && m.includes('SMTP error 2'))).toBe(true)
    expect(messages.every((m) => !m.includes('u3') && !m.includes('u4'))).toBe(true)

    // The persist-failure log line must name the notification the same way
    // the send-failure log line does (type + role_assignment_id), not just
    // its id — otherwise an operator scanning logs can't tell what expired.
    const persistFailureMessage = messages.find((m) => m.includes('n4') && m.includes('DB write failed'))
    expect(persistFailureMessage).toContain('term_reminder')
    expect(persistFailureMessage).toContain('ra3')

    consoleErrorSpy.mockRestore()
  })

  it('does not mark failed and logs distinct wording when markNotificationSent rejects after a successful send, then continues', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listDueNotifications, markNotificationSent, markNotificationFailed } = await import(
      '../governance/governance-db'
    )
    vi.mocked(listDueNotifications).mockResolvedValueOnce([
      { id: 'n6', type: 'term_reminder', role_assignment_id: 'ra5',
        recipient_keycloak_id: 'u5', scheduled_for: new Date(),
        sent_at: null, failed_at: null, failure_reason: null },
      { id: 'n7', type: 'grace_start', role_assignment_id: 'ra6',
        recipient_keycloak_id: 'u6', scheduled_for: new Date(),
        sent_at: null, failed_at: null, failure_reason: null }
    ] as any)

    vi.mocked(markNotificationSent)
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce(undefined)

    const sendEmail = vi.fn().mockResolvedValue(undefined)

    await expect(run({ sendEmail })).resolves.toBeUndefined()

    // Both emails were delivered — the second notification must still be
    // processed even though recording the first one's sent_at failed.
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(markNotificationSent).toHaveBeenNthCalledWith(1, 'n6')
    expect(markNotificationSent).toHaveBeenNthCalledWith(2, 'n7')

    // The email WAS delivered, so this must never be marked permanently failed —
    // at-least-once delivery (retryable) is the safer failure mode here.
    expect(markNotificationFailed).not.toHaveBeenCalled()

    expect(consoleErrorSpy).toHaveBeenCalledOnce()
    const [message] = consoleErrorSpy.mock.calls[0]
    expect(String(message)).toContain('term_reminder')
    expect(String(message)).toContain('n6')
    expect(String(message)).toContain('ra5')
    expect(String(message)).toContain('connection reset')
    expect(String(message)).toContain('sent, but could not record sent_at')
    expect(String(message)).toContain('it may be sent again on the next tick')
    expect(String(message)).not.toContain('u5')
    expect(String(message)).not.toContain('u6')

    consoleErrorSpy.mockRestore()
  })
})

describe('dueTermReminder', () => {
  it.each([
    ['more than 30 days left', '2027-03-31', '2027-02-28', null],
    ['30 days left', '2027-03-31', '2027-03-01', 'days_30'],
    ['14 days left', '2027-03-31', '2027-03-17', 'days_14'],
    ['7 days left', '2027-03-31', '2027-03-24', 'days_7'],
    ['the end day', '2027-03-31', '2027-03-31', 'end_day'],
    ['7 days over the end of a February', '2027-03-01', '2027-02-22', 'days_7'],
    ['one day left in a leap year', '2028-03-01', '2028-02-29', 'days_7'],
    ['14 days across the change to summer time', '2027-04-10', '2027-03-27', 'days_14'],
    ['a new year in between', '2028-01-14', '2027-12-15', 'days_30']
  ])('%s', (_case, endsOn, today, kind) => {
    expect(dueTermReminder(endsOn, today)).toBe(kind)
  })

  it.each([
    ['a missed 14-day run sends that kind alone, not the 30-day one as well', '2027-03-20', 'days_14'],
    ['a missed end day is caught up for six days', '2027-04-06', 'end_day'],
    ['after that nothing is sent', '2027-04-07', null]
  ])('%s', (_case, today, kind) => {
    expect(dueTermReminder('2027-03-31', today)).toBe(kind)
  })
})

describe('processTermReminders', () => {
  const office = { tenureId: 't1', holderId: 'u1', office: 'Kasse', body: 'Finanzreferat', endsOn: '2027-03-31' }
  const key = { tenureId: 't1', kind: 'days_14', recipientId: 'u1', endsOn: '2027-03-31' }
  /** 17 March 2027 in Berlin: 14 days before the end */
  const now = new Date('2027-03-17T06:00:00Z')

  const db = () => import('../governance/governance-db')
  const remind = (sender: EmailSender, at = now, primaryHost: string | null = 'north.example') =>
    runWithTenant({ id: 'tid', slug: 'north', primaryHost } as unknown as TenantContext, () =>
      processTermReminders(sender, at)
    )

  beforeEach(async () => {
    vi.clearAllMocks()
    directory.getUser.mockReset().mockResolvedValue({ email: 'person@mail.example', enabled: true })
    const { listEndingOffices, claimTermReminder } = await db()
    vi.mocked(listEndingOffices).mockResolvedValue([office])
    vi.mocked(claimTermReminder).mockResolvedValue(true)
  })

  it('mails the holder one reminder that names office, body and end date, German first, and records it', async () => {
    const { claimTermReminder, markTermReminderSent } = await db()
    const sendEmail = vi.fn().mockResolvedValue(undefined)

    await remind({ sendEmail })

    expect(directory.getUser).toHaveBeenCalledWith('u1')
    expect(sendEmail).toHaveBeenCalledTimes(1)
    const [to, subject, body] = sendEmail.mock.calls[0] as [string, string, string]
    expect(to).toBe('person@mail.example')
    expect(subject).toBe('Gremion: Amtszeit endet bald / Term of office ends soon')
    for (const part of ['Kasse', 'Finanzreferat', '31. März 2027', '31 March 2027', 'https://north.example/members']) {
      expect(body).toContain(part)
    }
    expect(body.indexOf('31. März 2027')).toBeLessThan(body.indexOf('31 March 2027'))
    expect(claimTermReminder).toHaveBeenCalledWith(key)
    expect(markTermReminderSent).toHaveBeenCalledWith(key)
  })

  it('takes today from the Berlin calendar and reads the offices from six days back to 30 days ahead', async () => {
    const { listEndingOffices } = await db()
    vi.mocked(listEndingOffices).mockResolvedValue([])

    // 22:30 UTC is already the next day in Berlin in summer
    await remind({ sendEmail: vi.fn() }, new Date('2027-06-30T22:30:00Z'))
    await remind({ sendEmail: vi.fn() }, new Date('2027-01-31T22:59:00Z'))

    expect(vi.mocked(listEndingOffices).mock.calls).toEqual([
      [{ from: '2027-06-25', today: '2027-07-01', to: '2027-07-31' }],
      [{ from: '2027-01-25', today: '2027-01-31', to: '2027-03-02' }]
    ])
  })

  it('sends nothing when the record refuses the attempt (already sent, or given up)', async () => {
    const { claimTermReminder, markTermReminderSent } = await db()
    vi.mocked(claimTermReminder).mockResolvedValue(false)
    const sendEmail = vi.fn()

    await remind({ sendEmail })

    expect(sendEmail).not.toHaveBeenCalled()
    expect(markTermReminderSent).not.toHaveBeenCalled()
  })

  it.each([
    ['ECONNECTION', { code: 'ECONNECTION' }],
    ['smtp_451', { code: 'EENVELOPE', responseCode: 451 }],
    ['Error', {}]
  ])('records a mail fault as %s, without the message or the address', async (errorClass, fault) => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { markTermReminderFailed, markTermReminderSent } = await db()

    await remind({ sendEmail: vi.fn().mockRejectedValue(Object.assign(new Error('person@mail.example refused'), fault)) })

    expect(markTermReminderFailed).toHaveBeenCalledWith(key, errorClass)
    expect(markTermReminderSent).not.toHaveBeenCalled()
    const logged = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logged).toContain('t1')
    expect(logged).not.toMatch(/person@mail\.example|Kasse|Finanzreferat|u1\b/)

    consoleErrorSpy.mockRestore()
  })

  it('counts no attempt while the directory cannot be read, and does not call a reminder due that may have gone out already', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { claimTermReminder } = await db()
    directory.getUser.mockRejectedValue(new TypeError('fetch failed'))
    const sendEmail = vi.fn()

    await remind({ sendEmail })

    expect(sendEmail).not.toHaveBeenCalled()
    expect(claimTermReminder).not.toHaveBeenCalled()
    expect(String(consoleErrorSpy.mock.calls[0]?.[0])).toContain('TypeError')
    expect(String(consoleErrorSpy.mock.calls[0]?.[0])).not.toContain('stays due')

    consoleErrorSpy.mockRestore()
  })

  it('records why an account cannot be mailed and sends nothing', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { markTermReminderFailed } = await db()
    directory.getUser.mockResolvedValue({ email: 'person@mail.example', enabled: false })
    const sendEmail = vi.fn()

    await remind({ sendEmail })

    expect(sendEmail).not.toHaveBeenCalled()
    expect(markTermReminderFailed).toHaveBeenCalledWith(key, 'the account is disabled')

    consoleErrorSpy.mockRestore()
  })

  it('goes on to the next office when the attempt on one cannot be counted', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listEndingOffices, claimTermReminder, markTermReminderSent } = await db()
    vi.mocked(listEndingOffices).mockResolvedValue([office, { ...office, tenureId: 't2' }])
    vi.mocked(claimTermReminder).mockRejectedValueOnce(Object.assign(new Error('lost at person@mail.example'), { code: '08006' }))
    const sendEmail = vi.fn().mockResolvedValue(undefined)

    await remind({ sendEmail })

    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(markTermReminderSent).toHaveBeenCalledWith({ ...key, tenureId: 't2' })
    const logged = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n')
    expect(logged).toContain('t1')
    expect(logged).toContain('08006')
    expect(logged).not.toMatch(/person@mail\.example|Kasse|Finanzreferat|u1\b/)

    consoleErrorSpy.mockRestore()
  })

  it('goes on to the next office when a failed send cannot be recorded', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listEndingOffices, markTermReminderFailed, markTermReminderSent } = await db()
    vi.mocked(listEndingOffices).mockResolvedValue([office, { ...office, tenureId: 't2' }])
    vi.mocked(markTermReminderFailed).mockRejectedValueOnce(new Error('connection reset'))
    const sendEmail = vi.fn().mockResolvedValue(undefined).mockRejectedValueOnce(new Error('down'))

    await remind({ sendEmail })

    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(markTermReminderSent).toHaveBeenCalledWith({ ...key, tenureId: 't2' })

    consoleErrorSpy.mockRestore()
  })

  it('goes on to the next office when a sent mail cannot be recorded', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { listEndingOffices, markTermReminderSent, markTermReminderFailed } = await db()
    vi.mocked(listEndingOffices).mockResolvedValue([office, { ...office, tenureId: 't2' }])
    vi.mocked(markTermReminderSent).mockRejectedValueOnce(new Error('connection reset'))
    const sendEmail = vi.fn().mockResolvedValue(undefined)

    await remind({ sendEmail })

    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(markTermReminderFailed).not.toHaveBeenCalled()
    expect(String(consoleErrorSpy.mock.calls[0]?.[0])).toContain('t1')

    consoleErrorSpy.mockRestore()
  })

  it('sends nothing while the customer has no host to link to', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { claimTermReminder } = await db()
    const sendEmail = vi.fn()

    await remind({ sendEmail }, now, null)

    expect(sendEmail).not.toHaveBeenCalled()
    expect(claimTermReminder).not.toHaveBeenCalled()

    consoleErrorSpy.mockRestore()
  })
})
