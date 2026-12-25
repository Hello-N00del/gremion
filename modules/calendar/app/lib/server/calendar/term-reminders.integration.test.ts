// The reminder mails of a customer whose roster is in the kernel model (roster.source = kernel), on a real database: offices are
// made through the roster port, the daily job reads them from idt.tenure and records each attempt in term_reminder_sent.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The customer's directory: each account has the address the port world gives it.
vi.mock('$lib/server/keycloak-admin', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/server/keycloak-admin')>()),
  getKeycloakAdminClientForCurrentTenant: () => ({ getUser: async (id: string) => ({ email: `${id.slice(0, 8)}@example.org`, enabled: true }) })
}))

import { getDb } from '../db'
import { createKernelErasureHook } from '../erasure/kernel-hook'
import { archiveAssignment, createAssignment, createRole, replaceAssignment, scheduleNotifications, TERM_REMINDER_MAX_TRIES } from '../governance/governance-db'
import { kernelWrite, systemWriter } from '../roster/system-writer'
import { startPortWorld, type PortWorld } from '../roster/testing/port-world'
import { requireTenant, runWithTenant } from '../tenant/context'
import { processTermReminders, type EmailSender } from './notification-scheduler'

const DAY = 86_400_000
/** noon UTC of today: the same calendar day in UTC and in Berlin */
const NOON = new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`)
const inDays = (days: number) => new Date(NOON.getTime() + days * DAY)
const isoDay = (days: number) => inDays(days).toISOString().slice(0, 10)
const written = (days: number, locale: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(inDays(days))

let w: PortWorld
beforeEach(async () => {
  w = await startPortWorld()
}, 120_000)
afterEach(async () => {
  await w.close()
  vi.restoreAllMocks()
})
afterAll(async () => {
  await getDb()`DELETE FROM rollout_flag`
})

/** A held office "Kasse" of the unit "U" whose term ends in `endsIn` days. */
async function heldOffice(endsIn: number) {
  const unit = await w.unit()
  const admin = w.account()
  const role = await w.as(admin, () => createRole({ orgUnitId: unit.appUnitId, name: 'Kasse', electionMethod: 'manual', isElected: false, gracePeriodDays: 14 }))
  const holder = w.account()
  const assignment = await w.as(admin, () =>
    createAssignment({ roleId: role.id, userKeycloakId: holder, startDate: inDays(-30), endDate: inDays(endsIn), assignedByKeycloakId: admin, heliosElectionId: null })
  )
  return { admin, role, holder, assignment, address: `${holder.slice(0, 8)}@example.org` }
}

/** What the "Amt zuweisen" dialog does with a typed start date: `successor` takes the office over from the holder from `fromDay` on. */
function handOver(o: Awaited<ReturnType<typeof heldOffice>>, fromDay: number, successor = w.account()) {
  return w.as(o.admin, () =>
    replaceAssignment(o.assignment, {
      roleId: o.role.id, userKeycloakId: successor, startDate: inDays(fromDay), endDate: inDays(fromDay + 365), assignedByKeycloakId: o.admin, heliosElectionId: null
    })
  )
}

const run = (sendEmail: EmailSender['sendEmail']) =>
  runWithTenant({ ...requireTenant(), primaryHost: 'tenant.example.org' }, () => processTermReminders({ sendEmail }, NOON))

const mailer = () => vi.fn<EmailSender['sendEmail']>().mockResolvedValue(undefined)

const recorded = (tenureId: string) => getDb()<{ kind: string; ends_on: string; sent: boolean; tries: number; last_error: string | null }[]>`
  SELECT kind, ends_on::text AS ends_on, sent_at IS NOT NULL AS sent, tries, last_error
    FROM term_reminder_sent WHERE tenure_id = ${tenureId} ORDER BY ends_on, kind`

describe('term reminders in kernel mode', () => {
  it('the holder gets one mail that names office, unit and end date, and a second run the same day sends nothing', async () => {
    const o = await heldOffice(10)
    // the assignment route also asks for the queue: in kernel mode nothing is queued, so nothing is sent twice
    await scheduleNotifications(o.assignment, [o.holder, o.holder])
    const send = mailer()

    await run(send)
    await run(send)

    expect(send.mock.calls.map((c) => c[0])).toEqual([o.address])
    const body = send.mock.calls[0]![2]
    expect(body).toContain('Amt: Kasse\nGremium: U\n')
    expect(body).toContain(written(10, 'de-DE'))
    expect(body).toContain(written(10, 'en-GB'))
    expect(await recorded(o.assignment.id)).toEqual([{ kind: 'days_14', ends_on: isoDay(10), sent: true, tries: 1, last_error: null }])
  })

  it('a changed end date gives a new reminder for the new date', async () => {
    const o = await heldOffice(10)
    const send = mailer()
    await run(send)

    await kernelWrite((tx) => tx`UPDATE idt.tenure SET planned_end_on = ${isoDay(5)}::date WHERE tenure_id = ${o.assignment.id}`)
    await run(send)
    await run(send)

    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1]![2]).toContain(written(5, 'de-DE'))
    expect((await recorded(o.assignment.id)).map((r) => [r.kind, r.ends_on])).toEqual([['days_7', isoDay(5)], ['days_14', isoDay(10)]])
  })

  it('a mail server fault is tried again on the next run, and the record then holds the send', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const o = await heldOffice(10)

    await run(vi.fn().mockRejectedValue(Object.assign(new Error('down'), { code: 'ECONNECTION' })))
    expect(await recorded(o.assignment.id)).toMatchObject([{ sent: false, tries: 1, last_error: 'ECONNECTION' }])

    const send = mailer()
    await run(send)
    await run(send)
    expect(send).toHaveBeenCalledTimes(1)
    expect(await recorded(o.assignment.id)).toMatchObject([{ sent: true, tries: 2, last_error: null }])
  })

  it('gives up after the last try', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const o = await heldOffice(10)
    const send = vi.fn<EmailSender['sendEmail']>().mockRejectedValue(new Error('down'))

    for (let i = 0; i < TERM_REMINDER_MAX_TRIES + 2; i++) await run(send)

    expect(send).toHaveBeenCalledTimes(TERM_REMINDER_MAX_TRIES)
    expect(await recorded(o.assignment.id)).toMatchObject([{ sent: false, tries: TERM_REMINDER_MAX_TRIES, last_error: 'Error' }])
  })

  it('an erased person loses the record of their reminders and gets no further mail', async () => {
    const o = await heldOffice(10)
    const send = mailer()
    await run(send)

    await createKernelErasureHook().erase({ tenantId: requireTenant().id, subjectId: o.holder, db: getDb() })

    expect(await recorded(o.assignment.id)).toEqual([])
    await run(send)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('only a term that runs out is reminded: an office ended by an act on a date gets no mail', async () => {
    const ended = async (reason: 'removed' | 'resigned' | 'succeeded' | 'data_correction' | 'term_end') => {
      const o = await heldOffice(10)
      await kernelWrite((tx) => systemWriter(tx).endTenure(o.assignment.id, { on: isoDay(-1), reason }))
      return o
    }
    for (const reason of ['removed', 'resigned', 'succeeded', 'data_correction'] as const) await ended(reason)
    const ranOut = await ended('term_end')
    const send = mailer()

    await run(send)

    expect(send.mock.calls.map((c) => c[0])).toEqual([ranOut.address])
  })

  it('a successor entered in advance for the day after the planned end: the holder, in office until then, is still reminded', async () => {
    const o = await heldOffice(10)
    await handOver(o, 11)
    const send = mailer()

    await run(send)

    expect(send.mock.calls.map((c) => c[0])).toEqual([o.address])
    expect(send.mock.calls[0]![2]).toContain(written(10, 'de-DE'))
    expect(await recorded(o.assignment.id)).toMatchObject([{ kind: 'days_14', ends_on: isoDay(10), sent: true }])
  })

  it('a successor who takes over within the grace days gives no second mail: the reminder keeps the planned end date', async () => {
    const o = await heldOffice(0)
    const send = mailer()
    await run(send)

    await handOver(o, 5)
    await run(send)

    expect(send).toHaveBeenCalledTimes(1)
    expect((await recorded(o.assignment.id)).map((r) => [r.kind, r.ends_on])).toEqual([['end_day', isoDay(0)]])
  })

  it('a successor who takes over after the grace days: the end recorded at the end of the grace days gives no further mail', async () => {
    const o = await heldOffice(5)
    const send = mailer()
    await run(send)

    await handOver(o, 40)
    await run(send)

    expect(send).toHaveBeenCalledTimes(1)
    expect((await recorded(o.assignment.id)).map((r) => [r.kind, r.ends_on])).toEqual([['days_7', isoDay(5)]])
  })

  it('a holder renewed in advance gets no mail: the office does not end for them', async () => {
    const o = await heldOffice(10)
    await handOver(o, 11, o.holder)
    const send = mailer()

    await run(send)

    expect(send).not.toHaveBeenCalled()
  })

  it('an office that ends later than 30 days, or that was ended at once, gets no mail', async () => {
    await heldOffice(31)
    const o = await heldOffice(10)
    await w.as(o.admin, () => archiveAssignment(o.assignment, 'removed'))
    const send = mailer()

    await run(send)

    expect(send).not.toHaveBeenCalled()
  })
})
